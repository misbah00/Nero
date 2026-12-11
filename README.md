## Attachments

- **Gateway**: Telegram and Discord channels now support file attachments (images, PDFs, text/code) via `attach` commands or message attachments. Files are downloaded to `~/.nero/attachments/`, extracted, and answered in context with the same limits as the desktop composer (8 files, 20 MB each).

- **HTTP API**: `POST /v1/chat` now accepts an `attachments` array (local file paths) alongside the message. Empty messages with attachments are allowed; the fallback prompt is “Please analyze the attached file(s).”

See the updated README for details.