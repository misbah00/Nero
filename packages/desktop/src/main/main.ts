import path from 'node:path';
import fs from 'node:fs';
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  Notification,
  shell,
  type IpcMainInvokeEvent,
  type OpenDialogOptions,
} from 'electron';
import {
  NeroEngine,
  newId,
  truncate,
  type ApprovalDecision,
  type ApprovalRequest,
  type ApprovalScope,
  type BrowserSettings,
  type GeneralSettingsPatch,
  type Mode,
  type ProviderSettings,
  type Schedule,
  type ScheduleNotifier,
  type SearchSettings,
  type VisionSettings,
} from '@nero/core';
import { IPC } from '../shared/ipc';
import type {
  ApprovalEnvelope,
  ChatEventEnvelope,
  ChatStartRequest,
  CreateScheduleRequest,
  CreateSkillRequest,
  SkillImportRequest,
} from '../shared/ipc';

const isDev = Boolean(process.env.NERO_DEV_SERVER) || !app.isPackaged;

/**
 * Profile requested by the launcher: `--profile=<name>` on the command line,
 * then `NERO_PROFILE`, then the legacy `NERO_OFFENSIVE` switch. The flag exists
 * because a Windows shortcut cannot set environment variables, so the per
 * profile `.lnk` files pass the profile as an argument instead. Mirrors the
 * precedence in `loadConfig` so the window and the engine agree on which
 * profile is starting.
 */
function launchProfile(): 'dev' | 'offensive' | 'defensive' {
  const flag = process.argv.find((arg) => arg.startsWith('--profile='));
  const fromFlag = flag?.slice('--profile='.length);
  if (fromFlag === 'dev' || fromFlag === 'offensive' || fromFlag === 'defensive') return fromFlag;
  const raw = process.env.NERO_PROFILE;
  if (raw === 'dev' || raw === 'offensive' || raw === 'defensive') return raw;
  const legacy = process.env.NERO_OFFENSIVE;
  if (legacy !== undefined) {
    return ['1', 'true', 'yes', 'on'].includes(legacy.toLowerCase()) ? 'offensive' : 'dev';
  }
  return 'dev';
}

/**
 * Each profile gets its own Chromium user-data directory. Electron keys the
 * single-instance lock on `userData`, so sharing one directory meant launching
 * the dev window while an offensive window was open just focused the existing
 * window instead of opening a second one. Separate directories also keep
 * per-profile localStorage (theme) and caches apart.
 */
function configureUserData(): void {
  const profile = launchProfile();
  const base = app.getPath('userData');
  const target = path.join(base, 'profiles', profile);
  // setPath throws when the directory does not exist yet.
  fs.mkdirSync(target, { recursive: true });
  app.setPath('userData', target);
}

/**
 * Window/taskbar icon. electron-builder bakes the icon into packaged builds, so
 * this only matters when running from the repo, where build/icon.png sits one
 * level above the bundled main process. A per-profile `icon-<profile>.png`
 * wins when present.
 */
function windowIcon(): string | undefined {
  const buildDir = path.join(__dirname, '..', 'build');
  const perProfile = path.join(buildDir, `icon-${launchProfile()}.png`);
  if (fs.existsSync(perProfile)) return perProfile;
  const candidate = path.join(buildDir, 'icon.png');
  return fs.existsSync(candidate) ? candidate : undefined;
}

/**
 * On Linux the compositor picks the taskbar icon from the `.desktop` file whose
 * name matches the window's app_id. Every profile used to report the same
 * `nero-desktop` id, which matches no installed entry, so all three windows
 * fell back to whichever icon the shell guessed. Pointing the app at the
 * profile's own entry (`nero-dev.desktop`, `nero-offensive.desktop`, …) makes
 * each window show its own icon. Must run before `ready`.
 */
function configureDesktopName(): void {
  if (process.platform !== 'linux') return;
  app.setDesktopName(`nero-${launchProfile()}.desktop`);
}

let engine: NeroEngine;
let mainWindow: BrowserWindow | null = null;
let quitting = false;

const controllers = new Map<string, AbortController>();
const pendingApprovals = new Map<
  string,
  {
    requestId: string;
    resolve: (decision: boolean | ApprovalDecision) => void;
    timer: NodeJS.Timeout;
  }
>();

class DesktopNotifier implements ScheduleNotifier {
  async send(schedule: Schedule, text: string): Promise<void> {
    if (!Notification.isSupported()) return;
    const notification = new Notification({
      title: `Nero · ${schedule.name}`,
      body: truncate(text.replace(/[#*_`>]/g, '').replace(/\s+/g, ' ').trim(), 320),
      silent: false,
    });
    notification.on('click', () => {
      if (mainWindow) {
        if (mainWindow.isMinimized()) mainWindow.restore();
        mainWindow.focus();
      }
    });
    notification.show();
  }
}

/** Show a native notification when a background chat run finishes. */
export function notifyRunFinished(input: {
  sessionId?: string;
  sessionTitle?: string;
  content: string;
  isError: boolean;
}): void {
  if (!Notification.isSupported()) return;
  const sessionTitle = input.sessionTitle?.trim() || 'conversation';
  const clean = truncate(input.content.replace(/[#*_`>]/g, '').replace(/\s+/g, ' ').trim(), 180);
  const body = input.isError ? `⚠️ ${clean || 'The run failed.'}` : clean || 'The run finished.';
  const notification = new Notification({
    title: input.isError ? `Nero · run failed (${sessionTitle})` : `Nero · run finished (${sessionTitle})`,
    body,
    silent: false,
  });
  notification.on('click', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });
  notification.show();
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1320,
    height: 880,
    minWidth: 960,
    minHeight: 640,
    backgroundColor: '#0d0e11',
    title: 'Nero',
    icon: windowIcon(),
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: true,
      // The renderer needs the profile before its first paint so the accent
      // colour does not flash amber on a dev window.
      additionalArguments: [`--nero-profile=${engine?.config.profile ?? 'dev'}`],
    },
  });

  const showFallback = setTimeout(() => {
    if (mainWindow && !mainWindow.isVisible()) mainWindow.show();
  }, 4000);
  mainWindow.once('ready-to-show', () => {
    clearTimeout(showFallback);
    mainWindow?.show();
  });
  mainWindow.webContents.on('did-fail-load', (_event, code, description, url) => {
    process.stderr.write(`Renderer failed to load ${url}: ${description} (${code})\n`);
  });
  if (process.env.NERO_DESKTOP_CAPTURE) {
    mainWindow.webContents.once('did-finish-load', () => {
      setTimeout(() => {
        void (async () => {
          try {
            const target = process.env.NERO_DESKTOP_CAPTURE as string;
            const text = (await mainWindow?.webContents.executeJavaScript(
              'document.body.innerText',
            )) as string | undefined;
            process.stdout.write(`BODY>>>\n${text ?? ''}\n<<<BODY\n`);
            const image = await mainWindow?.webContents.capturePage();
            if (image) fs.writeFileSync(target, image.toPNG());
            process.stdout.write(`CAPTURED ${target}\n`);
          } catch (error) {
            process.stderr.write(`CAPTURE FAILED ${error instanceof Error ? error.message : String(error)}\n`);
          } finally {
            app.exit(0);
          }
        })();
      }, 2500);
    });
  }
  mainWindow.on('closed', () => {
    clearTimeout(showFallback);
    mainWindow = null;
    denyAllApprovals();
  });

  const devServer = process.env.NERO_DEV_SERVER;
  if (devServer) {
    void mainWindow.loadURL(devServer);
    if (process.env.NERO_DESKTOP_DEVTOOLS === '1') mainWindow.webContents.openDevTools({ mode: 'detach' });
  } else {
    void mainWindow.loadFile(path.join(__dirname, '..', 'dist', 'index.html'));
  }

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  mainWindow.webContents.on('will-navigate', (event, url) => {
    const devUrl = process.env.NERO_DEV_SERVER;
    if (devUrl && url.startsWith(devUrl)) return;
    event.preventDefault();
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
  });
}

function denyAllApprovals(): void {
  for (const [id, entry] of pendingApprovals) {
    clearTimeout(entry.timer);
    pendingApprovals.delete(id);
    entry.resolve(false);
  }
}

function ensureEngine(): NeroEngine {
  if (!engine) throw new Error('Nero engine is not ready.');
  return engine;
}

function modeOf(value: unknown): Mode | undefined {
  return value === 'build' || value === 'plan' ? value : undefined;
}

function registerIpc(): void {
  ipcMain.handle(IPC.status, () => ensureEngine().getStatus());
  ipcMain.handle(IPC.config, () => ensureEngine().getRedactedConfig());

  ipcMain.handle(IPC.setModel, async (_event, selection: string) => {
    const selected = await ensureEngine().setDefaultModel(selection);
    return selected;
  });
  ipcMain.handle(IPC.setDefaultMode, (_event, mode: Mode) => {
    const selected = modeOf(mode);
    if (!selected) throw new Error('Invalid mode.');
    ensureEngine().setDefaultMode(selected);
    return selected;
  });

  ipcMain.handle(IPC.updateGeneralSettings, (_event, patch: GeneralSettingsPatch) => {
    ensureEngine().updateGeneralSettings(patch);
  });
  ipcMain.handle(IPC.updateProviderSettings, (_event, id: string, settings: ProviderSettings) => {
    ensureEngine().updateProviderSettings(id, settings);
  });
  ipcMain.handle(IPC.updateBrowserSettings, (_event, patch: Partial<BrowserSettings>) =>
    ensureEngine().updateBrowserSettings(patch),
  );
  ipcMain.handle(IPC.updateVisionSettings, (_event, patch: Partial<VisionSettings>) =>
    ensureEngine().updateVisionSettings(patch),
  );
  ipcMain.handle(IPC.updateSearchSettings, (_event, patch: Partial<SearchSettings>) =>
    ensureEngine().updateSearchSettings(patch),
  );
  ipcMain.handle(IPC.checkBrowser, () => ensureEngine().checkBrowser());
  ipcMain.handle(IPC.attachmentsPick, async () => {
    const options: OpenDialogOptions = {
      title: 'Attach files',
      properties: ['openFile', 'multiSelections'],
      filters: [
        { name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif'] },
        { name: 'PDF', extensions: ['pdf'] },
        { name: 'Word', extensions: ['docx'] },
        { name: 'Excel', extensions: ['xlsx'] },
        {
          name: 'Text and code',
          extensions: [
            'txt', 'md', 'markdown', 'json', 'jsonc', 'yaml', 'yml', 'toml', 'csv',
            'ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'py', 'go', 'rs', 'java', 'kt',
            'c', 'h', 'cpp', 'hpp', 'cs', 'rb', 'php', 'swift', 'sh', 'bash', 'zsh',
            'sql', 'html', 'css', 'scss', 'xml', 'env', 'ini', 'conf', 'log',
          ],
        },
        { name: 'All files', extensions: ['*'] },
      ],
    };
    const result = mainWindow
      ? await dialog.showOpenDialog(mainWindow, options)
      : await dialog.showOpenDialog(options);
    if (result.canceled) return [];
    const imageExtensions = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif']);
    return result.filePaths.map((file) => {
      const extension = path.extname(file).toLowerCase();
      const stat = fs.statSync(file);
      return {
        path: file,
        name: path.basename(file),
        size: stat.size,
        kind: imageExtensions.has(extension)
          ? 'image'
          : extension === '.pdf'
            ? 'pdf'
            : extension === '.docx'
              ? 'docx'
              : extension === '.xlsx'
                ? 'xlsx'
                : 'text',
      };
    });
  });
  ipcMain.handle(
    IPC.listProviderModels,
    (_event, id: string, overrides?: { baseUrl?: string; apiKey?: string }) => {
      return ensureEngine().listProviderModels(id, overrides);
    },
  );
  ipcMain.handle(IPC.mcpReload, () => ensureEngine().reloadMcp());
  ipcMain.handle(IPC.mcpResources, (_event, server?: string) => ({
    resources: ensureEngine().listMcpResources(server),
    templates: ensureEngine().listMcpResourceTemplates(server),
  }));
  ipcMain.handle(IPC.mcpPrompts, (_event, server?: string) => ensureEngine().listMcpPrompts(server));
  ipcMain.handle(IPC.mcpReadResource, (_event, server: string, uri: string) =>
    ensureEngine().readMcpResource(server, uri),
  );
  ipcMain.handle(
    IPC.mcpGetPrompt,
    (_event, server: string, name: string, args?: Record<string, string>) =>
      ensureEngine().getMcpPrompt(server, name, args),
  );
  ipcMain.handle(IPC.mcpLogin, async (_event, server: string) => {
    const login = ensureEngine().createMcpLogin(server, { interactive: true });
    try {
      const result = await login.begin();
      if (result.status === 'REDIRECT') {
        if (!result.authorizationUrl) throw new Error('The authorization server did not return a URL.');
        await shell.openExternal(result.authorizationUrl);
        await login.waitForCallback(300_000);
      }
      return await ensureEngine().reloadMcp();
    } finally {
      await login.close();
    }
  });
  ipcMain.handle(IPC.mcpLogout, async (_event, server: string) => {
    const engine = ensureEngine();
    const cleared = engine.clearMcpAuth(server);
    await engine.reloadMcp();
    return cleared;
  });

  ipcMain.handle(IPC.sessionsList, (_event, limit?: number) =>
    ensureEngine().listSessions({ limit: typeof limit === 'number' ? limit : 50 }),
  );
  ipcMain.handle(IPC.sessionsCreate, (_event, input?: { title?: string; mode?: Mode }) => {
    const current = ensureEngine();
    return current.createSession({
      title: input?.title,
      mode: modeOf(input?.mode) ?? current.config.mode,
      workspace: current.paths.workspace,
    });
  });
  ipcMain.handle(IPC.sessionsMessages, (_event, sessionId: string, limit?: number) => {
    const current = ensureEngine();
    const session = current.getSession(sessionId);
    if (!session) throw new Error(`Session not found: ${sessionId}`);
    return {
      session,
      messages: current.getMessages(sessionId, typeof limit === 'number' ? limit : 400),
    };
  });
  ipcMain.handle(IPC.sessionsDelete, (_event, sessionId: string) => {
    ensureEngine().deleteSession(sessionId);
    return true;
  });
  ipcMain.handle(IPC.sessionsMode, (_event, sessionId: string, mode: Mode) => {
    const selected = modeOf(mode);
    if (!selected) throw new Error('Invalid mode.');
    ensureEngine().setSessionMode(sessionId, selected);
  });
  ipcMain.handle(IPC.sessionsSetSkills, (_event, sessionId: string, skillIds: string[]) => {
    ensureEngine().setSessionSkills(sessionId, skillIds);
  });
  ipcMain.handle(IPC.sessionsSearch, (_event, query: string, limit?: number) =>
    ensureEngine().searchSessions(query, { limit }),
  );
  ipcMain.handle(IPC.sessionsLastRun, (_event, sessionId: string) =>
    ensureEngine().getLastRun(sessionId),
  );
  ipcMain.handle(IPC.sessionsUndo, (_event, sessionId: string) => ensureEngine().undoLastRun(sessionId));

  ipcMain.handle(IPC.approvalRulesList, (_event, sessionId?: string, workspace?: string) =>
    ensureEngine().listApprovalRules(sessionId, workspace),
  );
  ipcMain.handle(
    IPC.approvalRulesClear,
    (_event, input: { id?: string; scope?: 'session' | 'project'; subject?: string }) =>
      ensureEngine().clearApprovalRules(input),
  );

  ipcMain.handle(IPC.chatStart, (event: IpcMainInvokeEvent, request: ChatStartRequest) => {
    const current = ensureEngine();
    const sender = event.sender;
    const controller = new AbortController();
    controllers.set(request.requestId, controller);

    const approve = (approval: ApprovalRequest): Promise<boolean | ApprovalDecision> =>
      new Promise<boolean | ApprovalDecision>((resolve) => {
        if (sender.isDestroyed() || controller.signal.aborted) {
          resolve(false);
          return;
        }
        const approvalId = newId();
        const timer = setTimeout(() => {
          const entry = pendingApprovals.get(approvalId);
          if (!entry) return;
          pendingApprovals.delete(approvalId);
          entry.resolve(false);
        }, 5 * 60_000);
        pendingApprovals.set(approvalId, { requestId: request.requestId, resolve, timer });
        const envelope: ApprovalEnvelope = {
          approvalId,
          request: approval,
        };
        sender.send(IPC.approvalRequest, envelope);
      });

    void (async () => {
      try {
        for await (const agentEvent of current.chat(request.prompt, {
          sessionId: request.sessionId,
          title: request.title,
          mode: modeOf(request.mode),
          model: request.model,
          source: { channel: 'desktop', userId: 'desktop', userName: process.env.USER },
          signal: controller.signal,
          approve,
          attachments: request.attachments,
        })) {
          if (sender.isDestroyed()) {
            controller.abort();
            break;
          }
          const envelope: ChatEventEnvelope = { requestId: request.requestId, event: agentEvent };
          sender.send(IPC.chatEvent, envelope);
        }
      } catch (error) {
        if (!sender.isDestroyed()) {
          const envelope: ChatEventEnvelope = {
            requestId: request.requestId,
            event: {
              type: 'error',
              message: error instanceof Error ? error.message : String(error),
            },
          };
          sender.send(IPC.chatEvent, envelope);
        }
      } finally {
        controllers.delete(request.requestId);
      }
    })();

    return undefined;
  });

  ipcMain.handle(IPC.chatCancel, (_event, requestId: string) => {
    controllers.get(requestId)?.abort();
    controllers.delete(requestId);
    for (const [id, entry] of pendingApprovals) {
      if (entry.requestId !== requestId) continue;
      clearTimeout(entry.timer);
      pendingApprovals.delete(id);
      entry.resolve(false);
    }
  });

  ipcMain.handle(IPC.chatNotifyDone, (_event, input: { sessionId?: string; sessionTitle?: string; content: string; isError: boolean }) => {
    // Only notify when the app is not focused — the user is on another app
    // or the window is minimized. When focused, the transcript updates live
    // anyway, so a popup would just be noise.
    if (mainWindow?.isFocused()) return;
    notifyRunFinished(input);
  });

  ipcMain.handle(
    IPC.approvalResolve,
    (_event, approvalId: string, approved: boolean, scope?: ApprovalScope) => {
      const entry = pendingApprovals.get(approvalId);
      if (!entry) return false;
      clearTimeout(entry.timer);
      pendingApprovals.delete(approvalId);
      if (approved && scope && scope !== 'once') {
        entry.resolve({ approved: true, scope });
      } else {
        entry.resolve(Boolean(approved));
      }
      return true;
    },
  );

  ipcMain.handle(IPC.memoryList, (_event, options?: { limit?: number; kind?: string }) =>
    ensureEngine().listMemories({
      limit: options?.limit,
      kind: options?.kind as never,
    }),
  );
  ipcMain.handle(IPC.memorySearch, async (_event, input: { query: string; limit?: number }) =>
    ensureEngine().searchMemory(input.query, input.limit ?? 10),
  );
  ipcMain.handle(
    IPC.memoryAdd,
    async (_event, input: { content: string; kind?: string; tags?: string[] }) =>
      ensureEngine().remember(input.content, {
        kind: input.kind as never,
        tags: input.tags,
      }),
  );
  ipcMain.handle(IPC.memoryDelete, (_event, id: string) => ensureEngine().deleteMemory(id));
  ipcMain.handle(IPC.memoryTags, () => ensureEngine().getMemoryTags());
  ipcMain.handle(IPC.memoryUpdate, (_event, id: string, patch: { content?: string; tags?: string[] }) =>
    ensureEngine().updateMemory(id, patch),
  );
  ipcMain.handle(IPC.userModel, () => ensureEngine().getUserModel());
  ipcMain.handle(IPC.userModelText, () => ensureEngine().userModel.renderForPrompt());
  ipcMain.handle(IPC.userModelFact, (_event, text: string) => ensureEngine().rememberUserFact(text));

  ipcMain.handle(IPC.skillsList, () => ensureEngine().listSkills());
  ipcMain.handle(IPC.skillsSearch, async (_event, input: { query: string; limit?: number }) =>
    ensureEngine().searchSkills(input.query, input.limit ?? 10),
  );
  ipcMain.handle(IPC.skillsGet, (_event, name: string) => ensureEngine().getSkillAny(name));
  ipcMain.handle(IPC.skillsCreate, async (_event, input: CreateSkillRequest) =>
    ensureEngine().createSkill({ ...input, source: 'manual' }),
  );
  ipcMain.handle(IPC.skillsDelete, (_event, name: string) => ensureEngine().deleteSkill(name));
  ipcMain.handle(IPC.skillsRefresh, () => ensureEngine().refreshSkills());
  ipcMain.handle(IPC.skillsSetEnabled, (_event, name: string, enabled: boolean) =>
    ensureEngine().setSkillEnabled(name, Boolean(enabled)),
  );
  ipcMain.handle(IPC.skillsImport, async (_event, input: SkillImportRequest) =>
    ensureEngine().importSkills(input),
  );

  ipcMain.handle(IPC.schedulesList, () => ensureEngine().listSchedules());
  ipcMain.handle(IPC.schedulesCreateText, async (_event, text: string) => {
    const { schedule, parsed } = await ensureEngine().createScheduleFromText(text, {
      source: { channel: 'desktop' },
    });
    return { schedule, explanation: parsed.explanation };
  });
  ipcMain.handle(IPC.schedulesCreate, async (_event, input: CreateScheduleRequest) =>
    ensureEngine().createSchedule({
      ...input,
      mode: modeOf(input.mode),
      channel: input.channel ?? 'desktop',
    }),
  );
  ipcMain.handle(IPC.schedulesRun, (_event, id: string) => ensureEngine().runScheduleNow(id));
  ipcMain.handle(IPC.schedulesEnable, (_event, id: string, enabled: boolean) =>
    ensureEngine().setScheduleEnabled(id, Boolean(enabled)),
  );
  ipcMain.handle(IPC.schedulesDelete, (_event, id: string) => ensureEngine().deleteSchedule(id));

  ipcMain.handle(IPC.openExternal, async (_event, url: string) => {
    if (!/^https?:\/\//i.test(url)) throw new Error('Only http(s) links can be opened.');
    await shell.openExternal(url);
  });
  ipcMain.handle(IPC.revealPath, (_event, target: string) => {
    shell.showItemInFolder(target);
  });
}

async function bootstrap(): Promise<void> {
  Menu.setApplicationMenu(null);
  // The engine reads the profile from the environment, so a `--profile=` flag
  // has to be folded in here or the window and the engine would disagree.
  const current = await NeroEngine.create({
    loggerStderr: isDev,
    env: { ...process.env, NERO_PROFILE: launchProfile() },
  });
  engine = current;

  if (current.config.scheduler.enabled) {
    current.startScheduler(new DesktopNotifier());
  }

  registerIpc();
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
}

async function shutdown(): Promise<void> {
  denyAllApprovals();
  for (const controller of controllers.values()) controller.abort();
  controllers.clear();
  try {
    engine?.stopScheduler();
    await engine?.dispose();
  } catch {
    // best effort
  }
}

// Must run before the single-instance lock: Electron keys that lock on the
// userData directory, so this is what lets one window per profile coexist.
configureUserData();
// Must run before `ready`: the app_id is fixed when the first window maps.
configureDesktopName();

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
    app.focus({ steal: true });
  });

  app.on('before-quit', (event) => {
    if (quitting) return;
    event.preventDefault();
    quitting = true;
    void shutdown().finally(() => app.exit(0));
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });

  app
    .whenReady()
    .then(async () => {
      app.setAppUserModelId('dev.nero.app');
      try {
        await bootstrap();
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        dialog.showErrorBox('Nero could not start', message);
        app.exit(1);
      }
    })
    .catch((error: unknown) => {
      dialog.showErrorBox('Nero could not start', error instanceof Error ? error.message : String(error));
      app.exit(1);
    });
}
