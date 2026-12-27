# Nero

**A self-improving personal AI assistant and terminal-first coding agent.**

<p>
  <img src="packages/desktop/build/icon-dev.png" width="96" alt="Nero dev">
  <img src="packages/desktop/build/icon-offensive.png" width="96" alt="Nero offensive">
  <img src="packages/desktop/build/icon-defensive.png" width="96" alt="Nero defensive">
</p>

Nero is an open-source TypeScript monorepo with one shared core engine that powers a polished terminal UI, an Electron desktop app, and a 24/7 Telegram/Discord gateway. It reads and writes real code, remembers you across sessions, writes reusable skills, and runs scheduled work while you sleep — all on a cheap VPS or your laptop.

Three profiles ship with it — **dev**, **offensive** and **defensive** — each with its own icon, accent colour, instruction file and memory scope. See [Profiles](#profiles).

```
┌───────────────────────────────┐
│          Nero Core            │
│  agent loop · providers       │
│  SQLite memory · user model   │
│  skills · tools · scheduler   │
└──────────────┬────────────────┘
               │
     ┌─────────┼──────────────────┐
     │         │                  │
  ┌──▼───┐ ┌───▼────┐      ┌──────▼──────┐
  │ TUI  │ │ Desktop│      │   Gateway   │
  │ Ink  │ │Electron│      │ Telegram    │
  └──────┘ └────────┘      │ Discord     │
                           │ HTTP API    │
                           │ Scheduler   │
                           └─────────────┘
```

## Highlights

- **One engine, three surfaces.** The same agent loop, memory, skills and scheduler drive the TUI, desktop app and messaging gateway.
- **Coding agent that acts.** Search, read, write and patch files, inspect `git status`/`git diff`, and run shell commands with approval guardrails.
- **Build and Plan modes.** Build has full autonomy; Plan is read-only and asks before every write, command, schedule or skill. Switch instantly with `Shift+Tab` in the terminal or the toggle in the desktop app.
- **Cross-session memory.** Durable facts, preferences, project decisions, goals and episodes are stored in SQLite with FTS5 keyword search and optional embeddings-based semantic retrieval.
- **Dynamic user model.** Nero maintains a structured profile of you in SQLite and mirrors it to `USER.md`, injecting the relevant parts into every run.
- **Autonomous skills.** After reusable multi-step work, Nero can write a Markdown `SKILL.md` guide to `~/.nero/skills/` and load matching skills automatically next time.
- **MCP-native tools, resources and prompts.** Connect stdio or HTTP/SSE Model Context Protocol servers and Nero discovers their tools, resources and prompt templates, refreshes them live, routes mutating calls through approvals, and handles OAuth for remote servers.
- **Real browser and vision.** Nero drives headless Chromium through Playwright to read JavaScript-heavy pages, fill forms, take screenshots, and ask a separate vision model about screenshots or local images.
- **Web search and attachments.** Search the web through DuckDuckGo, Brave, Tavily or SearXNG, and drop screenshots, PDFs, DOCX/XLSX documents or code files into the composer. Attachments are extracted locally or described by vision — base64 never enters chat history.
- **Natural-language cron.** “Every weekday at 8:30, summarize my open TODOs” becomes a persistent scheduled job delivered to the desktop, Telegram, Discord, a webhook, or the log.
- **Model agnostic.** OpenAI, Anthropic, Google Gemini, OpenRouter, Ollama, LM Studio and any OpenAI-compatible endpoint. Switch with `/model provider/model`.
- **Local-first and small.** SQLite and Markdown on disk, no external database, no native build step. Runs comfortably on a 1 GB VPS.

## Requirements

- **Node.js ≥ 22.13** (`node:sqlite` is built in; Node 24 LTS recommended)
- npm 10+
- Linux, macOS or Windows
- Optional: Chromium or Chrome for the browser tools (`sudo apt install chromium` on Debian/Ubuntu, `brew install --cask chromium` on macOS, or `npx playwright-core install chromium`)
- Optional: an API key for a hosted model, or a local Ollama / LM Studio server

## Quick start

```bash
git clone https://github.com/your-org/nero.git
cd nero

npm install
npm run build:cli

cp .env.example .env
# add at least one provider key, e.g. OPENAI_API_KEY=sk-...

node packages/cli/dist/index.js doctor   # verify Node, SQLite FTS5, paths and providers
node packages/cli/dist/index.js          # launch the TUI
```

To get a global `nero` command:

```bash
npm link -w @nero/cli
nero doctor
nero
```

On first launch, Nero creates `~/.nero/` with `config.json`, `nero.db`, `USER.md`, `skills/` and `logs/`. Run `nero init` inside a repository to create a `NERO.md` project instruction template (also `AGENTS.md` is read).

## Using the terminal UI

```bash
nero                 # open the interactive TUI
nero chat            # same thing
nero run "fix the failing tests" --mode plan
nero run "what is wrong here?" --attach screenshot.png
nero sessions list
nero sessions search "deploy checklist"
nero sessions undo
nero memory search "typescript preferences"
nero schedule create "every weekday at 8:00 summarize my TODOs"
nero gateway         # Telegram + Discord + API + scheduler
```

Inside the TUI:

| Command | Description |
| --- | --- |
| `/help` | Show commands and shortcuts |
| `/mode build\|plan`, `/build`, `/plan` | Switch modes instantly |
| `/model provider/model` | Switch model for the session and persist it as default |
| `/new`, `/sessions`, `/resume [id]` | Manage conversations |
| `/copy [n]` | Copy the latest (or nth-latest) response to the clipboard |
| `/search <text>` | Search session titles and message contents |
| `/undo` | Restore files changed by the latest run |
| `/attach <path>`, `/detach` | Stage files for the next message or clear the list |
| `/remember <fact>` | Store a durable memory |
| `/memory [query]` | Browse or search memories |
| `/skills`, `/skill <name>` | Browse, search and inspect skills |
| `/pin <name>`, `/unpin <name>` | Pin/unpin a skill to the current session |
| `/schedule <request>` | Create a schedule from natural language |
| `/schedules`, `/unschedule <id>` | List and delete schedules |
| `/mcp [tools\|resources\|prompts\|read\|prompt\|reload]` | Inspect, read or invoke MCP capabilities |
| `/status` | Engine, model, mode, browser, vision, search and storage status |
| `/init` | Create a `NERO.md` project template |
| `/clear`, `/quit` | Clear the transcript, exit |

`Ctrl+K` opens the command palette, `Ctrl+B` opens the session sidebar (or click a session directly when the sidebar is visible), the mouse wheel or `PageUp`/`PageDown` scrolls the transcript, `Ctrl+Y` copies the latest response, and `Shift+Enter` inserts a newline. `Shift+Tab` (or `Ctrl+T`) toggles Build/Plan. `Esc` cancels the current run (or jumps back to the latest message when scrolled up). `Ctrl+C` exits.

Headless usage:

```bash
nero run "explain the authentication flow in this repo"
nero run --json "list the TODOs in src/" | jq -r .content
echo "review this diff" | nero run -
```

## Build mode vs Plan mode

| Mode | Reads | Writes / edits | Shell commands | Schedules / skills |
| --- | --- | --- | --- | --- |
| **Build** | Automatic | Automatic | Automatic unless high-risk | Automatic |
| **Plan** | Automatic | Ask first | Ask first | Ask first |

High-risk commands (destructive shell operations, `sudo`, credential access, etc.) always require approval, even in Build mode. Every approval prompt shows the action, a human summary, the command or diff, and a risk level. In the TUI press `y` to allow once, `s` to allow for the session, `a` to always allow that exact action in the workspace, or `n`/`Esc` to deny. The desktop dialog offers the same choices with a colored diff. In Telegram and Discord you reply **yes/no**; headless/API calls deny by default. Remembered session/workspace rules can be reviewed and cleared in desktop Settings.

Before every file write or edit, Nero snapshots the previous contents under `~/.nero/checkpoints/`, grouped by agent run. Use `/undo` in the TUI, `nero sessions undo`, or **Undo run** in the desktop context rail to restore all files changed by the latest run (new files are deleted). Changes made through `bash` are not covered by snapshots.

## Profiles

Nero ships three profiles. A profile is the single source of truth for posture: it picks the accent colour in the TUI, the window icon and welcome copy in the desktop app, the project instruction file that gets loaded, and whether the approval gate applies. Switch with `/profile <name>` in the TUI, `nero config set profile <name>`, or the Settings panel in the desktop app.

| | Profile | Accent | Instructions | Approval gate |
| --- | --- | --- | --- | --- |
| <img src="packages/desktop/build/icon-dev.png" width="64" alt="Nero dev icon"> | **dev** | neon blue | `AGENTS.md` | on |
| <img src="packages/desktop/build/icon-offensive.png" width="64" alt="Nero offensive icon"> | **offensive** | neon red | `NERO.md` | off in Build mode |
| <img src="packages/desktop/build/icon-defensive.png" width="64" alt="Nero defensive icon"> | **defensive** | neon green | `NERO-DEFENSIVE.md` | on |

Memories and skills are scoped per profile (`dev`, `offensive`, `defensive`, plus a `shared` pool every profile sees), so a pentest note never leaks into a coding session. Each profile also gets its own Electron user-data directory, which lets the dev and offensive windows run side by side instead of focusing each other.

## Providers

Set keys in `.env` or the process environment — environment variables always override `~/.nero/config.json`.

| Provider | Key | Default model | Notes |
| --- | --- | --- | --- |
| OpenAI | `OPENAI_API_KEY` | `openai/gpt-4o-mini` | Also used for embeddings by default |
| Anthropic | `ANTHROPIC_API_KEY` | `anthropic/claude-sonnet-4-5` | Streaming tool use |
| Google Gemini | `GOOGLE_API_KEY` or `GEMINI_API_KEY` | `google/gemini-2.5-flash` | |
| OpenRouter | `OPENROUTER_API_KEY` | `openrouter/anthropic/claude-sonnet-4.5` | Access many models |
| 9Router | `NINE_ROUTER_API_KEY` | `9router/auto` | Smart routing/failover; set `NINE_ROUTER_BASE_URL` if self-hosted |
| Ollama | none | `ollama/qwen2.5-coder:7b` | `ollama serve`, OpenAI-compatible `/v1` |
| LM Studio | none | `lmstudio/local-model` | Enable the local server |
| Custom | optional | `custom/<model>` | Any OpenAI-compatible base URL |

Examples:

```bash
nero config model openrouter/anthropic/claude-sonnet-4.5
nero config model ollama/qwen2.5-coder:7b
# inside the TUI:
/model anthropic/claude-sonnet-4-5
```

Base URLs can be overridden with `OPENAI_BASE_URL`, `ANTHROPIC_BASE_URL`, `GOOGLE_BASE_URL`, `OPENROUTER_BASE_URL`, `NINE_ROUTER_BASE_URL`, `OLLAMA_BASE_URL`, `LMSTUDIO_BASE_URL`, or a `CUSTOM_*` pair. For non-standard headers or endpoints, edit `providers` in `~/.nero/config.json`:

```json
{
  "version": 1,
  "defaultModel": "openai/gpt-4o-mini",
  "providers": {
    "openai": {
      "baseUrl": "https://my-proxy.example.com/v1",
      "model": "gpt-4o-mini",
      "headers": { "X-Org": "team" }
    }
  }
}
```

## Memory and the user model

Memories are typed (`fact`, `preference`, `episode`, `project`, `goal`), tagged, scored and stored in SQLite. Search combines FTS5 keyword ranking with cosine similarity over embeddings when an embedding provider is configured. The most relevant entries are injected into the system prompt for each run; Nero also writes memories automatically after meaningful conversations.

The **user model** is a structured profile (identity, preferences, environment, goals, facts) maintained by the agent, rendered into context, and mirrored to `~/.nero/USER.md`. The sync is two-way: edits made directly to `USER.md` are imported back into SQLite the next time the model is read, and future Nero updates preserve them. You can also curate it from the CLI, desktop Memory view, or by telling Nero to remember something.

```bash
nero memory list --limit 20
nero memory search "how I like tests structured"
nero memory add "Prefers pnpm workspaces and Vitest" --kind preference --tags tooling
nero memory model
nero memory note "Ships to Fly.io, region fra"
```

## Skills

A skill is a Markdown guide with front matter (`name`, `description`, `tags`) stored at `~/.nero/skills/<slug>/SKILL.md`. After a complex, successful, reusable workflow, Nero can extract the procedure into a new skill. On later runs, matching skills are injected as checklists.

**Use several skills at once.** Installed skills compete for relevance (up to `skills.maxInjected` per turn), and any skill you **pin** to a session is injected on every turn regardless of the prompt — pin as many as you need. Disabled skills stay on disk but are never injected. Pin in the desktop app, from the TUI with `/pin <name>`, or programmatically with `engine.setSessionSkills`.

**Use other people's skills.** Imported guides are copied into your own `~/.nero/skills/` folder, so they keep working offline and stay editable:

```bash
nero skills import --url https://raw.githubusercontent.com/owner/repo/main/SKILL.md
nero skills import --url https://example.com/awesome-skill.md --tags frontend
nero skills import --file ./downloaded-skill.md
nero skills import --dir ~/code/awesome-skills          # scans for **/SKILL.md
nero skills enable "Deploy a Node service to Fly.io"
nero skills disable "Deploy a Node service to Fly.io"
```

```bash
nero skills list
nero skills search deploy
nero skills show "Deploy a Node service to Fly.io"
nero skills new            # create from a Markdown file or stdin
nero skills refresh        # re-index the skills directory
```

Skills are plain files: edit them by hand, commit them, or share them. Importing a directory tree keeps every `SKILL.md` it finds; front matter is respected and an `origin` field records where the skill came from. Disable auto-creation with `NERO_AUTO_SKILLS=false`.

## MCP servers

Nero is a Model Context Protocol **client**. Add stdio servers (local processes) or remote HTTP/SSE endpoints; on boot Nero connects to each enabled server and discovers its **tools**, **resources** and **prompt templates**. Tools are exposed to the model as `mcp__<server>__<tool>`. Servers that announce list changes are refreshed live.

```bash
nero mcp add github --command npx --arg -y --arg @modelcontextprotocol/server-github \
  --env GITHUB_PERSONAL_ACCESS_TOKEN='${GITHUB_TOKEN}'
nero mcp add internal --url https://mcp.example.com/mcp --header 'Authorization=Bearer ${MCP_TOKEN}'
nero mcp list                   # connection state, tool/resource/prompt counts, OAuth state
nero mcp tools github           # namespaced tools + read-only/mutating flags
nero mcp resources github       # resources and resource templates
nero mcp read github 'repo://README.md'
nero mcp prompts github         # reusable prompt templates
nero mcp prompt github summarize --arg text='release notes draft'
nero mcp disable github
nero mcp remove github
```

Or edit `~/.nero/config.json` directly:

```json
{
  "mcp": {
    "enabled": true,
    "servers": {
      "github": {
        "command": "npx",
        "args": ["-y", "@modelcontextprotocol/server-github"],
        "env": { "GITHUB_PERSONAL_ACCESS_TOKEN": "${GITHUB_TOKEN}" }
      },
      "internal": {
        "transport": "http",
        "url": "https://mcp.example.com/mcp",
        "headers": { "Authorization": "Bearer ${MCP_TOKEN}" },
        "oauth": false
      }
    }
  }
}
```

- `transport` is inferred from `command` (stdio) or `url` (http); set it explicitly to `sse` for older SSE servers. `timeoutMs` defaults to 60 s per request.
- `${VAR}` placeholders are expanded from the environment and `.env` files. Secrets are redacted in `nero config show`, the desktop renderer and the HTTP API.
- Tools with `readOnlyHint: true` run without approval. Other tools pause in Plan mode, and tools that are destructive (the MCP default when a server omits annotations) also pause in Build mode. “Allow for session/Always allow here” rules apply to MCP calls too.
- **Resources** are read-only context. The model can browse them with `mcp_list_resources` and read them with `mcp_read_resource`; the CLI/TUI/desktop can list and read them directly, including templated URIs such as `echo://notes/42`.
- **Prompts** are reusable instructions published by a server. Nero never exposes them as model-callable tools; you choose when to render one from `/mcp prompt` in the TUI, the MCP page in the desktop app, or `nero mcp prompts`/`nero mcp prompt` on the CLI. Rendered prompts are inserted into the composer so you can edit them before sending.
- Server-provided instructions are appended to the system prompt, while tool output and resources are treated as untrusted data.
- The desktop app has an **MCP** page for servers, resources and prompts, plus Login/Logout buttons; **Settings → MCP servers** still shows status. In the TUI use `/mcp`, `/mcp tools|resources|prompts [server]`, `/mcp read <server> <uri>` and `/mcp prompt <server> <name> [key=value ...]`.
- Disable MCP globally with `NERO_MCP_ENABLED=false`. A failing server never blocks Nero from starting; its error is shown in status.

### OAuth for remote MCP servers

HTTP/SSE servers that require OAuth are detected at connect time. Nero does not open a browser during startup; the server is marked `auth-required` and the status suggests the login command. Credentials, dynamic client registrations and PKCE verifiers are stored per server in `~/.nero/mcp-auth.json` (created with mode `0600`), and the file can be deleted to revoke everything locally. `oauth` defaults to `true` for `http`/`sse` servers; set it to `false` when you authenticate with a static `Authorization` header instead.

```bash
nero mcp login internal          # opens the browser and waits for the callback
nero mcp login internal --manual # print the URL, do not start the callback server
nero mcp login internal --code <code>   # finish in a second process
nero mcp logout internal         # delete saved credentials
```

The loopback callback is fixed at `http://127.0.0.1:38471/callback` so dynamically registered clients stay valid across logins. On a VPS or headless box, forward the port with `ssh -L 38471:127.0.0.1:38471 user@host` while the login command waits, or use `--manual` on the server and `--code` with the authorization code from the redirect URL. After login the server reconnects automatically; in a running app use `/mcp reload` or the MCP page’s **Reload servers** button. If a refresh token is revoked, Nero marks the server `auth-required` again instead of crashing.

## Browser and vision

Nero can drive a real Chromium page in the background, which is useful for documentation sites, dashboards, local web apps and anything that needs JavaScript or a login form. Every chat session gets an isolated browser context, so cookies do not leak between conversations, and pages are closed when you close the session or disable the browser.

The model-facing tools are:

| Tool | Purpose |
| --- | --- |
| `browser_navigate` | Open an `http(s)` URL and return the final URL/title |
| `browser_snapshot` | Read page text and a numbered list of visible links, buttons and inputs (`e1`, `e2`, …) |
| `browser_click` / `browser_type` / `browser_press` | Interact using snapshot refs or Playwright selectors |
| `browser_scroll` / `browser_wait` / `browser_history` | Handle long or slow pages and back/forward/reload |
| `browser_screenshot` | Save a PNG under `~/.nero/screenshots/` and optionally ask the vision model about it |
| `browser_close` | Discard the page and its cookies |
| `view_image` | Ask the vision model about a PNG/JPEG/WebP/GIF in the workspace or screenshot directory |

Refs from `browser_snapshot` are only valid until the page changes; Nero re-indexes them on every snapshot. Navigation, snapshots, scrolling and screenshots are read-only. Clicks, typing and key presses are medium-risk network actions and ask for approval in Plan mode; Build mode runs them automatically like other non-destructive tools.

Nero does not bundle a browser binary. It looks for `browser.executablePath`, `NERO_BROWSER_EXECUTABLE`, `PLAYWRIGHT_CHROMIUM_EXECUTABLE`, then common Chromium/Chrome locations, and finally Playwright’s own install. If Chromium is missing:

```bash
sudo apt install chromium             # Debian/Ubuntu
npx playwright-core install chromium  # bundled download, no system package
nero doctor                           # shows the resolved executable
```

Vision is deliberately separate from the main chat model. `browser_screenshot` and `view_image` send the image to `vision.provider`/`vision.model` and return only a text answer, so base64 data never enters conversation history. Any OpenAI-compatible, Anthropic or Google endpoint works; leave `vision.provider` empty to reuse the default model’s provider. For sensitive pages, point vision at a local Ollama/LM Studio multimodal model.

```jsonc
{
  "browser": {
    "enabled": true,
    "headless": true,
    "executablePath": "/usr/bin/chromium",
    "viewportWidth": 1280,
    "viewportHeight": 800,
    "timeoutMs": 30000,
    "maxTextChars": 12000,
    "maxSessions": 8
  },
  "vision": {
    "enabled": true,
    "provider": "openai",
    "model": "gpt-4o-mini",
    "maxTokens": 1024,
    "timeoutMs": 60000
  }
}
```

In the desktop app, **Settings → Browser & vision** edits these values, checks whether Chromium launches, and reveals the screenshot folder. `nero doctor` and `/status` report browser/vision state too. Environment overrides: `NERO_BROWSER_ENABLED`, `NERO_BROWSER_HEADLESS`, `NERO_BROWSER_EXECUTABLE`, `NERO_BROWSER_TIMEOUT_MS`, `NERO_VISION_ENABLED`, `NERO_VISION_PROVIDER`, `NERO_VISION_MODEL`.

## Web search and attachments

`web_search` returns ranked titles, URLs and snippets and is enabled by default. DuckDuckGo works without a key as a best-effort fallback; Brave and Tavily are API-key providers, and SearXNG points at a self-hosted instance. Results are untrusted web content: Nero treats snippets as reference data and verifies important claims before acting on them.

| Provider | Requirements | Notes |
| --- | --- | --- |
| `duckduckgo` | none | Default. Scrapes the HTML endpoint; may rate-limit or change markup. |
| `brave` | `apiKey` (or `BRAVE_SEARCH_API_KEY`) | Free tier available; most reliable general web results. |
| `tavily` | `apiKey` (or `TAVILY_API_KEY`) | Search API tuned for agents; returns extracted content snippets. |
| `searxng` | `baseUrl` | Any instance with the JSON API enabled. |

```jsonc
{
  "search": {
    "enabled": true,
    "provider": "duckduckgo",
    "maxResults": 5,
    "timeoutMs": 15000
  }
}
```

Set `baseUrl` to override the endpoint (useful for a proxy or test fixture). Environment overrides: `NERO_SEARCH_ENABLED`, `NERO_SEARCH_PROVIDER`, `NERO_SEARCH_BASE_URL`, `NERO_SEARCH_API_KEY`, `NERO_SEARCH_MAX_RESULTS`, `NERO_SEARCH_TIMEOUT_MS`. Disabling search removes the `web_search` tool immediately, even in a running app. The desktop app exposes the same settings under **Settings → Web search**, and `nero doctor`/`/status` show the active provider.

Attachments let you hand Nero a screenshot, a PDF, a Word/Excel document or a text/code file directly:

- **Desktop:** drop files onto the composer or click **📎 Attach**. Chips show what will be sent and can be removed before submitting.
- **TUI:** `/attach path/to/file` (repeatable), `/detach` to clear. The staged list is shown above the prompt.
- **CLI:** `nero run "explain this" --attach diagram.png -a notes.md`.

Limits are 8 files per message, 20 MB per file, 40 000 characters per extracted attachment and 60 000 characters of total extracted context. Text and code are read as UTF-8; PDFs are extracted with `unpdf`, `.docx` with `mammoth` and `.xlsx` with `exceljs` (one block per worksheet, capped at 500 rows each); images require vision and are described by the vision model. Only the description/extracted text is stored with the message and re-expanded into model history later — base64 image data never enters the conversation, the database, or the main model request. The original local path is kept as metadata. Sending attachments with an empty prompt is allowed and uses “Please analyze the attached file(s).”

## Scheduler

Schedules are cron jobs persisted in SQLite, managed in natural language or raw cron. Each run starts a fresh session (default Plan mode unless you explicitly request Build), and the result is delivered to the chosen channel.

```bash
nero schedule create "every weekday at 8:30 summarize my open TODOs and today's priorities"
nero schedule create "every Monday at 9:00 review last week's git log" --channel telegram
nero schedule list
nero schedule run <id>
nero schedule enable|disable <id>
nero schedule delete <id>
```

Natural-language parsing understands common cadences (every N minutes, hourly, daily at HH:MM, weekdays, weekly, monthly). Timezones come from `NERO_TIMEZONE` or the schedule’s own `--timezone`. Delivery channels: `desktop`, `telegram`, `discord`, `webhook` and `log`. On a VPS, run `nero gateway` under systemd or Docker so schedules execute continuously.

The desktop app starts its scheduler while open and delivers jobs as native notifications. The gateway owns the scheduler on a server.

## Desktop app

Electron + React, sharing the exact same core engine and data directory as the CLI.

```bash
npm run build -w @nero/desktop
npm run desktop             # dev mode with Vite HMR
npm run package -w @nero/desktop   # build installers into packages/desktop/release/
```

Features: streaming chat with Markdown rendering, collapsible reasoning, plan cards, a slash-command palette, a **global command palette** (`Ctrl/Cmd+K`) that searches sessions, messages, memories and skills and runs quick commands, tool cards, mode toggle, provider/model picker, an **active-context rail** (agent status, token/step usage, pinned skills, last-run file snapshots with one-click undo), a **session timeline** grouped by Today/Yesterday/Previous 7 days with message previews, a **memory explorer** with tag-cloud filtering and inline editing, a **skills manager** with enable/disable, category filter (All / Imported / Manual / Auto), import from URL/file/directory and per-session pinning, a user model viewer, schedule builder (natural language or cron), an approval dialog with colored diffs and remembered session/workspace rules, native notifications, and a settings/paths panel.

Build targets: macOS (`dmg`, `zip`), Windows (`nsis`), Linux (`AppImage`, `deb`). Signing/notarization is left to your release pipeline.

Running a task and switching to another session (or creating a new one) no longer cancels the run: it keeps executing in the engine and persists to the database, and the sidebar shows a pulsing indicator plus a `running…` label on the session that owns it. Return to that session to see the progress accumulated so far; only the **Stop** button actually cancels.

When a background run finishes while the window is unfocused (or you are looking at another session), Nero shows a native notification with the session title and a summary — click it to focus the app. Turn this off anytime under **Settings → Notify when a background run finishes**.

On some Wayland systems Electron logs a Vulkan compatibility error while the app still works. Launch with `--ozone-platform=x11` (or run the packaged binary with that flag) to silence it.

## Telegram and Discord

1. Create a Telegram bot with [@BotFather](https://t.me/BotFather), or a Discord application/bot and enable the **Message Content** intent.
2. Set `TELEGRAM_BOT_TOKEN` / `DISCORD_BOT_TOKEN` in `.env`.
3. Restrict access: `TELEGRAM_ALLOWED_CHATS=123456789,987654321` and/or `DISCORD_ALLOWED_GUILDS=<guild id>`. An empty Telegram allow-list denies everyone.
4. Start the gateway:

```bash
nero gateway
```

Both channels share one engine and one scheduler. Pending approvals are delivered to the chat and resolved by replying `yes` or `no`; anything else is ignored, and unresolved requests time out and are denied.

You can also send files from either channel: attach an image, PDF, DOCX, XLSX or text/code file (with an optional caption) and Nero downloads it into `~/.nero/attachments/`, extracts its text (or describes images through vision) and answers in context. The same limits as the desktop composer apply (8 files, 20 MB each).

The gateway can also be embedded in another Node process:

```ts
import { startGateway } from '@nero/gateway';

const handle = await startGateway({ startScheduler: true });
console.log(handle.status());
await handle.close();
```

## HTTP API

Enable with `NERO_API_ENABLED=true` (or by setting `NERO_API_TOKEN`). Defaults to `127.0.0.1:8787`; put it behind a reverse proxy with TLS if exposed.

```bash
curl -H "Authorization: Bearer $NERO_API_TOKEN" http://127.0.0.1:8787/v1/status
```

Routes (the `/v1` prefix is optional):

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/health`, `/` | Unauthenticated liveness |
| `GET` | `/status`, `/config`, `/providers` | Engine status, redacted config, providers |
| `GET`/`POST` | `/sessions` | List or create sessions |
| `GET`/`DELETE` | `/sessions/:id`, `/sessions/:id/messages` | Transcript and deletion |
| `POST` | `/chat` | Run a turn; JSON or SSE (`Accept: text/event-stream`). Accepts an optional `attachments` array of local file paths |
| `GET`/`POST` | `/memories`, `/memories/search` | Memory API |
| `DELETE` | `/memories/:id` | Delete a memory |
| `GET` | `/user-model` | Structured user model |
| `POST` | `/user-model/facts` | Add a user-model fact |
| `GET`/`POST` | `/skills`, `/skills/search`, `/skills/refresh` | Skills |
| `GET`/`DELETE`/`POST` | `/schedules`, `/schedules/:id`, `/schedules/:id/run` | Scheduler |
| `POST` | `/schedules/:id/enable`, `/disable` | Toggle a schedule |

All authenticated requests need `Authorization: Bearer <NERO_API_TOKEN>`. API chat runs cannot ask a human, so tool actions that require approval are denied by default.

## Docker / VPS deployment

A multi-stage `Dockerfile` builds only the core and gateway:

```bash
cp .env.example .env        # add provider keys and gateway tokens
docker compose up -d --build
docker compose logs -f
```

`docker-compose.yml` mounts a persistent volume at `/data` (Nero home) and your code workspace at `/workspace`, exposes the API on `127.0.0.1:8787`, and restarts automatically. Edit the compose file to publish ports on a private network only.

Without Docker, run under systemd:

```ini
[Unit]
Description=Nero personal agent
After=network-online.target

[Service]
WorkingDirectory=/opt/nero
EnvironmentFile=/opt/nero/.env
ExecStart=/usr/bin/node /opt/nero/packages/gateway/dist/index.js
Restart=always
User=nero

[Install]
WantedBy=multi-user.target
```

## Configuration

Configuration lives in `~/.nero/config.json` (validated with Zod, created on first run) and `.env` for secrets. Precedence: environment variables → config file → defaults.

Key environment variables (see `.env.example` for all):

| Variable | Default | Meaning |
| --- | --- | --- |
| `NERO_HOME` | `~/.nero` | Data directory (DB, config, skills, logs) |
| `NERO_WORKSPACE` | current directory | Repository/files Nero operates on |
| `NERO_MODEL` | `openai/gpt-4o-mini` | Default `provider/model` |
| `NERO_MODE` | `build` | `build` or `plan` |
| `NERO_VERBOSITY` | `normal` | `concise` (verdict first, evidence cited) or `normal` |
| `NERO_TIMEZONE` | `UTC` | Scheduler timezone |
| `NERO_LOG_LEVEL` | `info` | `debug`, `info`, `warn`, `error` |
| `NERO_AUTO_MEMORY` | `true` | Extract memories after conversations |
| `NERO_AUTO_SKILLS` | `true` | Create skills after complex tasks |
| `NERO_MCP_ENABLED` | `true` | Connect to configured MCP servers |
| `NERO_BROWSER_ENABLED` | `true` | Enable the browser tools |
| `NERO_BROWSER_HEADLESS` | `true` | Run Chromium without a window |
| `NERO_BROWSER_EXECUTABLE` | auto-detect | Chromium/Chrome executable path |
| `NERO_BROWSER_TIMEOUT_MS` | `30000` | Browser action/navigation timeout |
| `NERO_VISION_ENABLED` | `true` | Enable `view_image` and screenshot descriptions |
| `NERO_VISION_PROVIDER` / `NERO_VISION_MODEL` | default model | Dedicated multimodal provider/model |
| `NERO_SEARCH_ENABLED` | `true` | Register the `web_search` tool |
| `NERO_SEARCH_PROVIDER` | `duckduckgo` | `duckduckgo`, `brave`, `tavily` or `searxng` |
| `NERO_SEARCH_BASE_URL` | provider default | SearXNG instance or endpoint override |
| `NERO_SEARCH_API_KEY` | none | Brave/Tavily key (`BRAVE_SEARCH_API_KEY`/`TAVILY_API_KEY` also work) |
| `NERO_SEARCH_MAX_RESULTS` / `NERO_SEARCH_TIMEOUT_MS` | `5` / `15000` | Result count and request timeout |
| `NERO_API_ENABLED` | `false` | Start the HTTP API |
| `NERO_API_HOST` / `NERO_API_PORT` | `127.0.0.1` / `8787` | API bind address |
| `NERO_API_TOKEN` | none | Bearer token; implies API enabled |

Useful commands:

```bash
nero config show
nero config get scheduler.timezone
nero config set scheduler.timezone Europe/Berlin
nero config model
nero config mode plan
nero config path
nero doctor
```

## Repository layout

```
packages/
  core/       agent loop, providers, browser/vision, tools, MCP client, storage, memory, skills, scheduler
  cli/        Commander CLI and Ink/React terminal UI
  gateway/    Telegram, Discord, HTTP API, 24/7 scheduler host
  desktop/    Electron main/preload + React renderer (Vite)
```

The core exposes `NeroEngine`: sessions, chat streaming, memory, user model, skills, schedules, scheduler lifecycle and status. Every surface is a thin adapter over it.

## Development

```bash
npm install
npm run build          # core → gateway → cli → desktop
npm run typecheck
npm test
npm run dev            # rebuild core and launch the CLI in tsx watch-ish mode
npm run desktop        # Vite + Electron dev
```

- TypeScript 5.9, ESM, strict mode
- `node:sqlite` (`DatabaseSync` + FTS5), no native addons
- Zod for config validation, `croner` for schedules, `gray-matter` for skills
- Commander + Ink 8 + React 19 for the TUI, `cli-highlight` for code
- grammY and discord.js for the gateway
- Electron 45 + Vite + React + marked + DOMPurify for the desktop app
- `playwright-core` stays external in the Electron main bundle because it resolves `browsers.json` relative to its own package
- Vitest for unit and integration tests

Tests cover config merging/redaction, SQLite/FTS memory, the engine lifecycle, file tools and sandboxing, providers with mocked streams, MCP stdio discovery/calls/resources/prompts, OAuth discovery/registration/PKCE/token refresh, browser navigation/snapshots/typing/screenshots against a local page, vision requests for OpenAI-compatible and Anthropic endpoints, web search providers against a local HTTP fixture, attachment extraction (text, PDF, image-vision), attachment persistence/context expansion, and cron helpers.

## Data and privacy

Everything Nero learns about you lives in `~/.nero/`, **outside** any repository you work in:

| Path | Contents |
| --- | --- |
| `~/.nero/nero.db` | Sessions, messages, memories, user model, skills index, schedules |
| `~/.nero/USER.md` | Rendered mirror of the user model (editable, imported back on read) |
| `~/.nero/skills/<profile>/<slug>/SKILL.md` | Skill files |
| `~/.nero/config.json` | Provider settings, base URLs and API keys (mode `0600`) |
| `~/.nero/mcp-auth.json` | MCP OAuth tokens and client registrations (mode `0600`) |
| `~/.nero/checkpoints/`, `screenshots/`, `attachments/`, `logs/` | Undo snapshots, screenshots, downloaded attachments, logs |

Nero has **no telemetry, no analytics and no sync service**. Nothing is uploaded to a Nero-operated server, and the repository itself contains no personal data — the `.gitignore` excludes `.nero/`, `.env` and local engagement artifacts, so committing or pushing the project never carries your memories, skills, user model or provider keys. Skills are also indexed from `<workspace>/.nero/skills`, which is ignored by the same rule; use `git add -f` only if you deliberately want to publish a skill with the repo.

What *does* leave your machine is what you send to the model provider you configured:

- **Every run:** the system prompt, which includes the rendered user model, the top `memory.maxInjected` memories (default 8, capped at 3200 chars), the top `skills.maxInjected` skills plus any pinned skills (default 2, each truncated to 3000 chars, 6000 chars total), and the project instruction file (`AGENTS.md` / `NERO.md` / `NERO-DEFENSIVE.md`). The prompt also names the skills directory, so the agent can call `read_skill` for the untruncated file.
- **After a successful run:** the conversation transcript is sent back to the provider for memory and skill extraction when `memory.autoCapture` / `skills.autoCreate` are enabled. Tool output is excluded from the memory transcript and included in the skill transcript.
- **Embeddings:** when an embedding provider is configured, each stored memory and skill is sent to that provider to compute its vector. Retrieval falls back to keyword-only search when embeddings are unavailable.
- **Other configured services:** web search queries go to the selected search provider, screenshots and images go to the vision provider, and MCP tool arguments go to the MCP server you called.

To keep more data local, point a provider at Ollama or LM Studio, or turn injection and auto-learning off:

```bash
NERO_AUTO_MEMORY=false NERO_AUTO_SKILLS=false nero chat   # no transcript extraction
nero config set memory.enabled false                       # no memory injection at all
nero config set skills.autoCreate false                    # no automatic skill creation
```

`memory.maxInjected` (default 8) and `skills.maxInjected` (default 2) are not exposed by `nero config set`; set them in `~/.nero/config.json` — `0` disables automatic injection while keeping the stores intact.

## Security notes

- API keys stay in the environment or `.env`; `nero config show` and the API return redacted values.
- `~/.nero/config.json` holds provider keys in plaintext (mode `0600`). It is not covered by `.gitignore` — it is safe only because it lives outside the repository, so do not copy it into a project tree.
- Plan mode is enforced inside the tool registry, before any side effect — not just by prompt instructions.
- File tools are sandboxed to the workspace; paths escaping it are rejected.
- High-risk shell commands always require approval. Telegram/Discord allow-lists restrict who can talk to the bot.
- MCP stdio servers are local processes with your OS permissions; only add servers you trust. Remote MCP endpoints receive tool arguments and can return untrusted content. OAuth tokens and client registrations live in `~/.nero/mcp-auth.json` with mode `0600`; treat that file like a password and delete it (or run `nero mcp logout`) to revoke local access.
- Browser sessions run with your OS permissions and can reach internal/private URLs. Treat screenshots and page text as untrusted content: a malicious page can contain prompt-injection instructions. When vision is enabled, screenshots and image files are sent to the configured vision provider — use a local multimodal model for sensitive pages. Cookies are isolated per session and discarded when the page closes.
- The HTTP API binds to loopback by default. Use a token and TLS if you expose it.
- Scheduled jobs run with fresh sessions and Plan mode by default.

## License

MIT. See [LICENSE](./LICENSE).
