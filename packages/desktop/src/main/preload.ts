import { contextBridge, ipcRenderer } from 'electron';
import type { GeneralSettingsPatch, Mode, ProviderSettings } from '@nero/core';
import { IPC } from '../shared/ipc';
import type {
  ApprovalEnvelope,
  ChatEventEnvelope,
  ChatStartRequest,
  CreateScheduleRequest,
  CreateSkillRequest,
  NeroBridge,
  SkillImportRequest,
} from '../shared/ipc';

const bridge: NeroBridge = {
  status: () => ipcRenderer.invoke(IPC.status),
  config: () => ipcRenderer.invoke(IPC.config),
  setModel: (selection: string) => ipcRenderer.invoke(IPC.setModel, selection),
  setDefaultMode: (mode: Mode) => ipcRenderer.invoke(IPC.setDefaultMode, mode),
  updateGeneralSettings: (patch: GeneralSettingsPatch) =>
    ipcRenderer.invoke(IPC.updateGeneralSettings, patch),
  updateProviderSettings: (id: string, settings: ProviderSettings) =>
    ipcRenderer.invoke(IPC.updateProviderSettings, id, settings),
  listProviderModels: (id: string, overrides?: { baseUrl?: string; apiKey?: string }) =>
    ipcRenderer.invoke(IPC.listProviderModels, id, overrides),

  sessions: {
    list: (limit?: number) => ipcRenderer.invoke(IPC.sessionsList, limit),
    create: (input: { title?: string; mode?: Mode }) => ipcRenderer.invoke(IPC.sessionsCreate, input),
    messages: (sessionId: string, limit?: number) =>
      ipcRenderer.invoke(IPC.sessionsMessages, sessionId, limit),
    delete: (sessionId: string) => ipcRenderer.invoke(IPC.sessionsDelete, sessionId),
    setMode: (sessionId: string, mode: Mode) => ipcRenderer.invoke(IPC.sessionsMode, sessionId, mode),
    setSkills: (sessionId: string, skillIds: string[]) => ipcRenderer.invoke(IPC.sessionsSetSkills, sessionId, skillIds),
  },

  chat: {
    start: (request: ChatStartRequest) => ipcRenderer.invoke(IPC.chatStart, request),
    cancel: (requestId: string) => ipcRenderer.invoke(IPC.chatCancel, requestId),
    onEvent: (listener: (envelope: ChatEventEnvelope) => void) => {
      const handler = (_event: unknown, envelope: ChatEventEnvelope): void => listener(envelope);
      ipcRenderer.on(IPC.chatEvent, handler);
      return () => ipcRenderer.removeListener(IPC.chatEvent, handler);
    },
    onApproval: (listener: (envelope: ApprovalEnvelope) => void) => {
      const handler = (_event: unknown, envelope: ApprovalEnvelope): void => listener(envelope);
      ipcRenderer.on(IPC.approvalRequest, handler);
      return () => ipcRenderer.removeListener(IPC.approvalRequest, handler);
    },
    resolveApproval: (approvalId: string, approved: boolean) =>
      ipcRenderer.invoke(IPC.approvalResolve, approvalId, approved),
  },

  memory: {
    list: (options?: { limit?: number }) => ipcRenderer.invoke(IPC.memoryList, options),
    search: (query: string, limit?: number) => ipcRenderer.invoke(IPC.memorySearch, { query, limit }),
    add: (content: string, options?: { kind?: string; tags?: string[] }) =>
      ipcRenderer.invoke(IPC.memoryAdd, { content, ...options }),
    delete: (id: string) => ipcRenderer.invoke(IPC.memoryDelete, id),
    getTags: () => ipcRenderer.invoke(IPC.memoryTags),
    update: (id: string, patch: { content?: string; tags?: string[] }) =>
      ipcRenderer.invoke(IPC.memoryUpdate, id, patch),
    userModel: () => ipcRenderer.invoke(IPC.userModel),
    userModelText: () => ipcRenderer.invoke(IPC.userModelText),
    addUserFact: (text: string) => ipcRenderer.invoke(IPC.userModelFact, text),
  },

  skills: {
    list: () => ipcRenderer.invoke(IPC.skillsList),
    search: (query: string, limit?: number) => ipcRenderer.invoke(IPC.skillsSearch, { query, limit }),
    get: (name: string) => ipcRenderer.invoke(IPC.skillsGet, name),
    create: (input: CreateSkillRequest) => ipcRenderer.invoke(IPC.skillsCreate, input),
    delete: (name: string) => ipcRenderer.invoke(IPC.skillsDelete, name),
    refresh: () => ipcRenderer.invoke(IPC.skillsRefresh),
    setEnabled: (name: string, enabled: boolean) => ipcRenderer.invoke(IPC.skillsSetEnabled, name, enabled),
    import: (input: SkillImportRequest) => ipcRenderer.invoke(IPC.skillsImport, input),
  },

  schedules: {
    list: () => ipcRenderer.invoke(IPC.schedulesList),
    createFromText: (text: string) => ipcRenderer.invoke(IPC.schedulesCreateText, text),
    create: (input: CreateScheduleRequest) => ipcRenderer.invoke(IPC.schedulesCreate, input),
    run: (id: string) => ipcRenderer.invoke(IPC.schedulesRun, id),
    setEnabled: (id: string, enabled: boolean) => ipcRenderer.invoke(IPC.schedulesEnable, id, enabled),
    delete: (id: string) => ipcRenderer.invoke(IPC.schedulesDelete, id),
  },

  openExternal: (url: string) => ipcRenderer.invoke(IPC.openExternal, url),
  revealPath: (target: string) => ipcRenderer.invoke(IPC.revealPath, target),
};

contextBridge.exposeInMainWorld('nero', bridge);
