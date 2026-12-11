# Arsitektur @nero/desktop — Ringkasan untuk Audit OWASP Top 10:2025

## 1. Lingkup audit
- Paket: `@nero/desktop` di `/home/nara/nero/packages/desktop`
- Dalam lingkup: proses utama Electron (`src/main/main.ts`), skrip preload (`src/main/preload.ts`), antarmuka renderer (`src/renderer/**`), konfigurasi build (`vite.config.ts`, `package.json`), dan definisi kanal IPC (`src/shared/ipc.ts`).
- Di luar lingkup: `@nero/core` (engine inti, di luar paket ini), dan target eksternal apa pun yang tidak dimiliki pengguna.

## 2. Batas kepercayaan (trust boundaries)
| Batas | Arah | Kontrol yang ada |
|-------|------|------------------|
| Renderer (isolasi konteks, sandbox) | -> Preload | `contextBridge.exposeInMainWorld('nero', bridge)` |
| Preload | -> Main | `ipcRenderer.invoke` / `ipcRenderer.on` ke kanal `nero:*` |
| Main | -> Sistem operasi | `shell.openExternal`, `shell.showItemInFolder`, `fs` melalui engine |
| Main | -> Jaringan | `shell.openExternal` untuk URL eksternal; engine untuk model AI / MCP |

## 3. Kanal IPC utama yang diperiksa
- `nero:app:open-external` — membuka URL di browser default
- `nero:app:reveal` — menunjukkan berkas/folder di pengelola berkas
- `nero:skills:import` — mengimpor skill dari URL, berkas, atau direktori
- `nero:chat:start` — memulai sesi obrolan agen dengan prompt pengguna
- `nero:mcp:login` / `nero:mcp:logout` — alur OAuth MCP dan penyimpanan token
- `nero:approval:resolve` — menyelesaikan permintaan persetujuan aksi
- Semua kanal `nero:config:*`, `nero:sessions:*`, `nero:memory:*`, `nero:schedules:*`

## 4. Titik injeksi yang dievaluasi
- Renderer HTML melalui `dangerouslySetInnerHTML` di `Markdown.tsx` (konten agen yang dirender)
- URL eksternal yang dibuka melalui `shell.openExternal`
- Path sistem yang ditunjukkan melalui `shell.showItemInFolder`
- Impor skill dari URL publik atau berkas lokal
- Konfigurasi provider dan kunci API yang disimpan di `~/.nero/config.json`
- Token OAuth MCP yang disimpan di `~/.nero/mcp-auth.json`

## 5. Lingkungan
- Arch Linux x86_64, Kernel 7.3.7, Node.js v26.14.0
- Electron 45.6.2, Vite 8.4.2, React 19.3.1, TypeScript 5.9.3
