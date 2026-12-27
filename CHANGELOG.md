# Changelog

All notable changes to Nero are documented here.

## [0.2.0] — 2026-12-27

Offensive engagement infrastructure, dual-graph state, shell hygiene, and
profile-specific desktop copy.

### Added

- **Evidence ledger** (`scripts/evidence/`):
  - `captureExchange()` — HAR-like request/response capture with SHA-256 of raw
    bodies, redirect chain, binary detection, and timeout.
  - Automatic redaction of `Authorization`, `Cookie`, `Set-Cookie`, `x-api-key`,
    Bearer tokens, JWTs, AWS keys, private keys, and `key=value` secrets in bodies.
  - CLI (`cli.mjs`) with `layout | capture | finding | link | verify | manifest`.
  - Recording proxy (`proxy.mjs`): HTTP flows recorded in full; HTTPS `CONNECT`
    logged as TLS passthrough (no MITM/CA required).
  - MCP stdio server (`mcp-server.mjs`) exposing 20 tools.
- **Standard `loot/<target>/` layout**: `manifest.json` (`nero.loot.v1`), `raw/`,
  `findings/`, `evidence/`, `orig/`, `CHANGES.md`, `REPORT.md`, `UNTESTED.md`.
  Numbered `F-NN-<slug>.md` findings with evidence IDs + SHA-256, and integrity
  verification (`verifyEvidence`).
- **Dual-graph** (`packages/core/src/storage/graph-store.ts`, exported from
  `@nero/core`): SQLite (`node:sqlite`) global Asset Graph
  (`root_domain → subdomain → ip → service → app → endpoint`, deterministic dedup)
  + per-task Exploration Graph (`goal | intent | fact | finding | hint`),
  `exploration_edges` (`spawns | derived_from | yields | proves | blocks`),
  `exploration_anchors`, `coverage()`, and cross-worker `activity` trace search.
  14 graph MCP tools; `evidence_capture` and `evidence_finding` auto-populate
  nodes and anchors.
- **Shell hygiene** (`packages/core/src/tools/shell-hygiene.ts`, wired into
  `bashTool`): allowlist child env so Nero/host secrets never reach spawned
  commands; destructive commands automatically snapshot referenced workspace
  files into `loot/<target>/orig/` and append a rollback row to `CHANGES.md`.
  This is audit/hygiene, not an approval gate — posture is unchanged.
- **Offensive skills** (`~/.nero/skills/offensive/`):
  `offensive-evidence-ledger`, `active-web-exploitation-and-proof`,
  `auth-bypass-and-session-attacks`, `mysql-injection-and-database-pivot`,
  `post-exploitation-and-lateral-movement`, `dual-graph-engagement-state`.
- **Shared forensic skill** (`~/.nero/skills/forensic-mosaic-and-screenshot-analysis/`):
  consolidated 10 overlapping mosaic/screenshot skills into one numeric,
  vision-independent procedure available to all profiles.

### Changed

- Desktop offensive welcome copy (`welcome-copy.ts`) dedicated to offensive
  work, consistent with `NERO.md` (no authorization language, no read-only
  suggestion); `dev` and `defensive` copy unchanged.
- `bashTool` reports `[loot/orig]` / `[CHANGES]` audit trails in tool output.
- `.gitignore` ignores local scratch (`/.stok-toko-data/`,
  `/packages/desktop/dist-root-damaged/`, `/projects/`).

### Verification

- `npm run typecheck` — 4 workspaces pass.
- `npx vitest run` — 26 files / 140 tests pass (including 5 new dual-graph tests
  and 4 new shell-hygiene / audit tests).
- `node --test scripts/evidence/evidence.test.mjs` — 5/5 pass.
- MCP `tools/list` — 20 tools, clean stderr.
