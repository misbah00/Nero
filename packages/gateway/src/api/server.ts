import http from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { AttachmentInput, Mode, NeroEngine, SourceInfo } from '@nero/core';
import type { Logger } from '@nero/core';

export interface ApiServerOptions {
  engine: NeroEngine;
  logger: Logger;
}

const MAX_BODY = 2 * 1024 * 1024;

function json(res: ServerResponse, status: number, body: unknown): void {
  const payload = `${JSON.stringify(body, null, 2)}\n`;
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
  });
  res.end(payload);
}

function error(res: ServerResponse, status: number, message: string): void {
  json(res, status, { error: message });
}

async function readBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > MAX_BODY) throw new Error('Request body too large.');
    chunks.push(buffer);
  }
  if (chunks.length === 0) return {};
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    throw new Error('Invalid JSON body.');
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function stringField(body: Record<string, unknown>, key: string): string | undefined {
  const value = body[key];
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function modeField(body: Record<string, unknown>): Mode | undefined {
  const value = body.mode;
  return value === 'build' || value === 'plan' ? value : undefined;
}

/** Local file paths (or {path,name} objects) attached to a chat turn. */
function attachmentsField(body: Record<string, unknown>): AttachmentInput[] {
  const value = body.attachments;
  if (!Array.isArray(value)) return [];
  const parsed: AttachmentInput[] = [];
  for (const entry of value) {
    if (typeof entry === 'string' && entry.trim()) {
      parsed.push({ path: entry.trim() });
    } else if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
      const record = entry as Record<string, unknown>;
      const filePath = typeof record.path === 'string' ? record.path.trim() : '';
      if (!filePath) continue;
      parsed.push({
        path: filePath,
        name: typeof record.name === 'string' && record.name.trim() ? record.name.trim() : undefined,
      });
    }
    if (parsed.length >= 8) break;
  }
  return parsed;
}

export class ApiServer {
  private server?: Server;
  private readonly logger: Logger;
  private readonly token?: string;

  constructor(private readonly options: ApiServerOptions) {
    this.logger = options.logger.child('api');
    this.token = options.engine.config.gateway.api.token;
  }

  get baseUrl(): string {
    const { host, port } = this.options.engine.config.gateway.api;
    return `http://${host === '0.0.0.0' ? '127.0.0.1' : host}:${port}`;
  }

  private authorised(req: IncomingMessage): boolean {
    if (!this.token) return true;
    const header = req.headers.authorization ?? '';
    const candidate = header.startsWith('Bearer ') ? header.slice(7) : '';
    const expected = Buffer.from(this.token);
    const actual = Buffer.from(candidate);
    return expected.length === actual.length && timingSafeEqual(expected, actual);
  }

  async start(): Promise<void> {
    if (this.server) return;
    const { host, port } = this.options.engine.config.gateway.api;
    this.server = http.createServer((req, res) => {
      void this.handle(req, res).catch((caught: unknown) => {
        const message = caught instanceof Error ? caught.message : String(caught);
        this.logger.error('Unhandled API error', { message });
        if (!res.headersSent) error(res, 500, message);
        else res.end();
      });
    });
    await new Promise<void>((resolve, reject) => {
      const server = this.server as Server;
      server.once('error', reject);
      server.listen(port, host, () => {
        server.off('error', reject);
        this.logger.info(`HTTP API listening on ${this.baseUrl}`);
        resolve();
      });
    });
  }

  async stop(): Promise<void> {
    if (!this.server) return;
    const server = this.server;
    this.server = undefined;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const method = req.method ?? 'GET';
    const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
    const segments = url.pathname.split('/').filter(Boolean);
    if (segments[0] === 'v1') segments.shift();
    const route = `/${segments.join('/')}`;

    if (method === 'OPTIONS') {
      json(res, 204, {});
      return;
    }
    if (route === '/health' || route === '/') {
      json(res, 200, {
        ok: true,
        name: 'nero',
        version: this.options.engine.getStatus().version,
        api: this.baseUrl,
      });
      return;
    }
    if (!this.authorised(req)) {
      error(res, 401, 'Unauthorized. Send Authorization: Bearer <NERO_API_TOKEN>.');
      return;
    }

    const engine = this.options.engine;
    try {
      if (method === 'GET' && route === '/status') {
        json(res, 200, engine.getStatus());
        return;
      }
      if (method === 'GET' && route === '/config') {
        json(res, 200, engine.getRedactedConfig());
        return;
      }
      if (method === 'GET' && route === '/providers') {
        json(res, 200, { current: engine.currentModel, providers: engine.listProviders() });
        return;
      }

      if (method === 'GET' && route === '/sessions') {
        json(res, 200, {
          sessions: engine.listSessions({
            limit: Number.parseInt(url.searchParams.get('limit') ?? '50', 10) || 50,
            workspace: url.searchParams.get('workspace') ?? undefined,
          }),
        });
        return;
      }
      if (method === 'POST' && route === '/sessions') {
        const body = asRecord(await readBody(req));
        const session = engine.createSession({
          title: stringField(body, 'title'),
          mode: modeField(body),
          workspace: stringField(body, 'workspace'),
        });
        json(res, 201, { session });
        return;
      }

      const sessionMatch = route.match(/^\/sessions\/([^/]+)(\/messages)?$/);
      if (sessionMatch) {
        const id = decodeURIComponent(sessionMatch[1] as string);
        if (method === 'GET' && sessionMatch[2]) {
          const session = engine.getSession(id);
          if (!session) {
            error(res, 404, `Session not found: ${id}`);
            return;
          }
          json(res, 200, {
            session,
            messages: engine.getMessages(id, Number.parseInt(url.searchParams.get('limit') ?? '200', 10) || 200),
          });
          return;
        }
        if (method === 'GET') {
          const session = engine.getSession(id);
          if (!session) {
            error(res, 404, `Session not found: ${id}`);
            return;
          }
          json(res, 200, { session });
          return;
        }
        if (method === 'DELETE') {
          if (!engine.getSession(id)) {
            error(res, 404, `Session not found: ${id}`);
            return;
          }
          engine.deleteSession(id);
          json(res, 200, { deleted: id });
          return;
        }
      }

      if (method === 'POST' && route === '/chat') {
        await this.handleChat(req, res);
        return;
      }

      if (method === 'GET' && route === '/memories') {
        json(res, 200, {
          memories: engine.listMemories({
            limit: Number.parseInt(url.searchParams.get('limit') ?? '50', 10) || 50,
            kind: (url.searchParams.get('kind') as never) ?? undefined,
          }),
        });
        return;
      }
      if (method === 'GET' && route === '/memories/search') {
        const query = url.searchParams.get('q') ?? '';
        if (!query) {
          error(res, 400, 'Missing q parameter.');
          return;
        }
        json(res, 200, { memories: await engine.searchMemory(query, Number.parseInt(url.searchParams.get('limit') ?? '10', 10) || 10) });
        return;
      }
      if (method === 'POST' && route === '/memories') {
        const body = asRecord(await readBody(req));
        const content = stringField(body, 'content');
        if (!content) {
          error(res, 400, 'Missing content.');
          return;
        }
        const entry = await engine.remember(content, {
          kind: typeof body.kind === 'string' ? (body.kind as never) : undefined,
          tags: Array.isArray(body.tags) ? body.tags.map(String) : undefined,
          sourceSession: stringField(body, 'sourceSession'),
        });
        json(res, 201, { memory: entry });
        return;
      }
      const memoryMatch = route.match(/^\/memories\/([^/]+)$/);
      if (method === 'DELETE' && memoryMatch) {
        const id = decodeURIComponent(memoryMatch[1] as string);
        json(res, 200, { deleted: engine.deleteMemory(id) });
        return;
      }
      if (method === 'GET' && route === '/user-model') {
        json(res, 200, { userModel: engine.getUserModel(), rendered: engine.userModel.renderForPrompt() });
        return;
      }
      if (method === 'POST' && route === '/user-model/facts') {
        const body = asRecord(await readBody(req));
        const text = stringField(body, 'text');
        if (!text) {
          error(res, 400, 'Missing text.');
          return;
        }
        json(res, 200, { userModel: engine.rememberUserFact(text) });
        return;
      }

      if (method === 'GET' && route === '/skills') {
        json(res, 200, { skills: engine.listSkills() });
        return;
      }
      if (method === 'GET' && route === '/skills/search') {
        const query = url.searchParams.get('q') ?? '';
        if (!query) {
          error(res, 400, 'Missing q parameter.');
          return;
        }
        json(res, 200, { skills: await engine.searchSkills(query, Number.parseInt(url.searchParams.get('limit') ?? '8', 10) || 8) });
        return;
      }
      if (method === 'POST' && route === '/skills') {
        const body = asRecord(await readBody(req));
        const name = stringField(body, 'name');
        const description = stringField(body, 'description');
        const content = stringField(body, 'content');
        if (!name || !description || !content) {
          error(res, 400, 'name, description and content are required.');
          return;
        }
        const skill = await engine.createSkill({
          name,
          description,
          content,
          tags: Array.isArray(body.tags) ? body.tags.map(String) : undefined,
          source: body.source === 'auto' ? 'auto' : 'manual',
        });
        json(res, 201, { skill });
        return;
      }
      if (method === 'POST' && route === '/skills/refresh') {
        json(res, 200, await engine.refreshSkills());
        return;
      }
      const skillMatch = route.match(/^\/skills\/([^/]+)$/);
      if (skillMatch) {
        const name = decodeURIComponent(skillMatch[1] as string);
        if (method === 'GET') {
          const skill = engine.getSkill(name);
          if (!skill) {
            error(res, 404, `Skill not found: ${name}`);
            return;
          }
          json(res, 200, { skill });
          return;
        }
        if (method === 'DELETE') {
          json(res, 200, { deleted: await engine.deleteSkill(name) });
          return;
        }
      }

      if (method === 'GET' && route === '/schedules') {
        json(res, 200, { schedules: engine.listSchedules() });
        return;
      }
      if (method === 'POST' && route === '/schedules') {
        const body = asRecord(await readBody(req));
        if (typeof body.text === 'string' && body.text.trim()) {
          const { schedule, parsed } = await engine.createScheduleFromText(body.text, {
            source: { channel: 'webhook' },
            timezone: stringField(body, 'timezone'),
            workspace: stringField(body, 'workspace'),
          });
          json(res, 201, { schedule, parsed });
          return;
        }
        const name = stringField(body, 'name');
        const cron = stringField(body, 'cron');
        const prompt = stringField(body, 'prompt');
        if (!name || !cron || !prompt) {
          error(res, 400, 'Provide either { text } or { name, cron, prompt }.');
          return;
        }
        const schedule = await engine.createSchedule({
          name,
          cron,
          prompt,
          timezone: stringField(body, 'timezone'),
          channel: stringField(body, 'channel') ?? 'log',
          target: stringField(body, 'target'),
          workspace: stringField(body, 'workspace'),
          mode: modeField(body),
        });
        json(res, 201, { schedule });
        return;
      }
      const scheduleMatch = route.match(/^\/schedules\/([^/]+)(?:\/(run|enable|disable))?$/);
      if (scheduleMatch) {
        const id = decodeURIComponent(scheduleMatch[1] as string);
        const schedule = engine.getSchedule(id);
        if (!schedule) {
          error(res, 404, `Schedule not found: ${id}`);
          return;
        }
        if (method === 'GET' && !scheduleMatch[2]) {
          json(res, 200, { schedule });
          return;
        }
        if (method === 'DELETE' && !scheduleMatch[2]) {
          engine.deleteSchedule(id);
          json(res, 200, { deleted: id });
          return;
        }
        if (method === 'POST' && scheduleMatch[2] === 'run') {
          const text = await engine.runScheduleNow(id);
          json(res, 200, { schedule: engine.getSchedule(id), text });
          return;
        }
        if (method === 'POST' && scheduleMatch[2] === 'enable') {
          json(res, 200, { schedule: engine.setScheduleEnabled(id, true) });
          return;
        }
        if (method === 'POST' && scheduleMatch[2] === 'disable') {
          json(res, 200, { schedule: engine.setScheduleEnabled(id, false) });
          return;
        }
      }

      error(res, 404, `No route for ${method} ${url.pathname}`);
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : String(caught);
      this.logger.warn('API request failed', { method, route: url.pathname, error: message });
      error(res, 400, message);
    }
  }

  private async handleChat(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const body = asRecord(await readBody(req));
    const message = stringField(body, 'message') ?? stringField(body, 'prompt') ?? '';
    const attachments = attachmentsField(body);
    if (!message && attachments.length === 0) {
      error(res, 400, 'Missing message.');
      return;
    }

    const engine = this.options.engine;
    const sessionId = stringField(body, 'sessionId');
    const mode = modeField(body);
    const model = stringField(body, 'model');
    const source: SourceInfo = { channel: 'webhook', target: 'http-api' };
    const accept = req.headers.accept ?? '';
    const stream = body.stream === true || accept.includes('text/event-stream');
    const controller = new AbortController();
    req.on('close', () => {
      if (!res.writableEnded) controller.abort();
    });

    const iterator = engine.chat(message, {
      sessionId,
      mode,
      model,
      source,
      signal: controller.signal,
      approve: async () => false,
      attachments,
    });

    if (!stream) {
      let text = '';
      let textAtTool = '';
      let session = sessionId ?? '';
      let usage: { promptTokens: number; completionTokens: number; totalTokens: number; steps: number } | undefined;
      let failure: string | undefined;
      const toolNames: string[] = [];
      for await (const event of iterator) {
        if (event.type === 'session') session = event.sessionId;
        if (event.type === 'text-delta') text += event.text;
        if (event.type === 'tool-start') {
          textAtTool = text;
          toolNames.push(event.name);
        }
        if (event.type === 'stream-reset') text = textAtTool;
        if (event.type === 'done') {
          session = event.sessionId;
          text = event.content || text;
          usage = event.usage;
        }
        if (event.type === 'error') failure = event.message;
      }
      if (failure) {
        json(res, 422, { error: failure, sessionId: session, text, tools: toolNames });
        return;
      }
      json(res, 200, { sessionId: session, text, usage, tools: toolNames });
      return;
    }

    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'Access-Control-Allow-Origin': '*',
      'X-Accel-Buffering': 'no',
    });
    res.write(': connected\n\n');
    const heartbeat = setInterval(() => {
      if (!res.writableEnded) res.write(': ping\n\n');
    }, 15_000);
    heartbeat.unref?.();

    try {
      for await (const event of iterator) {
        res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
      }
      res.write('event: end\ndata: {}\n\n');
    } catch (caught) {
      const payload = { type: 'error', message: caught instanceof Error ? caught.message : String(caught) };
      res.write(`event: error\ndata: ${JSON.stringify(payload)}\n\n`);
    } finally {
      clearInterval(heartbeat);
      res.end();
    }
  }
}
