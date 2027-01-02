# RackTrack – Security Concept

RackTrack contains sensitive infrastructure and inventory information. This document describes the safeguards, trust boundaries and remaining risks.

## 1. Trust Boundaries & Network

```text
Browser/PWA ──HTTPS──▶ Cloudflare ──HTTPS──▶ nginx (dedicated LAN IP, TLS) ──HTTP──▶ RackTrack (port 3000)
                                                                                       │
MCP client ──HTTPS (Bearer API key)─────────────────────────────────────────────────────┘
```

- **Production only via HTTPS:** `PUBLIC_ORIGIN` must be `https://…`. A request counts as HTTPS only if the socket peer IP is in `TRUSTED_PROXIES` **and** `X-Forwarded-Proto: https` (set by nginx) is present. Direct HTTP requests are redirected to `PUBLIC_ORIGIN` via `308` (`403` on POST). This ensures login credentials and camera access are never transmitted in plaintext.
- **Custom server wrapper (`server.mjs`):** Only the wrapper accepts connections. It strips the internal header field `x-racktrack-peer` from incoming requests and sets it to the real socket peer IP. Without this wrapper (`process.env.RACKTRACK_SERVER_WRAPPER !== '1'`) the app refuses to serve in production. This prevents the peer IP from being spoofed via header, even if someone accidentally exposes `build/handler.js` directly.
- **Trusted proxies:** `TRUSTED_PROXIES` is mandatory in production. `X-Real-IP`, `CF-Connecting-IP` or `X-Forwarded-For` are evaluated **only** if the socket peer IP is trusted. Otherwise the socket IP is used; all headers are ignored. `X-Forwarded-For` is read from right to left (first untrusted IP). Invalid values fall back to the peer IP; IPv4-mapped IPv6 is normalized.
- **Host allowlist:** In production only the host from `PUBLIC_ORIGIN` is accepted (`421` otherwise). nginx overwrites `Host` with `$http_host`. Request paths starting with `//` are rejected with `400` in the hook (defense in depth against the Enhanced Form Open Redirect advisory in SvelteKit 2.x).
- **Cloudflare:** nginx restores the real client IP via `ngx_http_realip_module` only for connections from Cloudflare ranges and overwrites `X-Real-IP`, `X-Forwarded-For` and `CF-Connecting-IP` with `$remote_addr`. A direct LAN client cannot smuggle these headers through nginx. The app trusts only the nginx IP, not Cloudflare – so changes to Cloudflare IP ranges are non-critical for the app.
- **Network restriction:** Bind port 3000 to the Unraid LAN IP where possible and allow it through the firewall/VLAN only for nginx. Even if misconfigured, login and HTTPS enforcement remain as a second line of defense.
- **Healthcheck:** `/api/health` is reachable only via loopback (Docker healthcheck) and returns only `{ "status": "ok" }`; via nginx the endpoint is unreachable (`404`).

## 2. Authentication & Accounts

There is exactly **one admin account** and no registration, no invitations, no email reset.

| Component | Implementation |
|---|---|
| Setup | One-time token (128 bit, groups of 4 hex characters), stored in `/config/setup-token` (mode 0600) and in the container log; rotated on every restart as long as no admin exists; deleted after setup; `/setup` and `/api/setup/*` locked afterwards |
| Password | Argon2id (64 MiB, t=3, p=1, 32-byte output), min. 12 / max. 128 characters; dummy verify for unknown usernames against timing enumeration |
| TOTP | RFC 6238, SHA-1, 6 digits, 30 s, ±1 step tolerance; 160-bit secret; **atomic replay protection** (`UPDATE … WHERE totp_last_used_step IS NULL OR totp_last_used_step < ?`), including the step confirmed during setup |
| Recovery codes | 10 codes (`XXXX-XXXX-XXXX`, 60-bit entropy, Crockford Base32), Argon2id hashes, single-use; regeneration only after step-up (password + TOTP) |
| 2FA challenge | After a correct password, short-lived one-time token (5 min, HttpOnly cookie, DB hash), max. 5 attempts, then invalid |
| Step-up in settings | Password/TOTP change, recovery codes, TOTP reset and username change require re-authentication; TOTP replay protection is active; failed attempts are rate-limited per IP (8/15 min) |
| Sessions | 256-bit random token, only SHA-256 hash stored in DB; cookie `__Host-racktrack_session` (HttpOnly, Secure, SameSite=Lax, Path=/, no Domain) in production; 30 days rolling (extension max. 1×/day); logout/revoke effective immediately; password/TOTP change invalidates all other sessions |
| Rate limits | Persistent in SQLite: login 10/15 min, OTP 10/15 min, setup 5/15 min, step-up 8/15 min, AI chat 40/10 min (5-min lockout for chat); additionally challenge max. 5 attempts; old counters are cleaned up |
| Auth reset | CLI `rack-track-reset-auth` (runs as `99:100`) deletes admin, TOTP, recovery codes, sessions, challenges, rate limits **and all API keys**; inventory is preserved; new setup token is generated/logged on the next `/setup` access |
| Logging | Structured JSON events (time, event, IP, username/key ID if applicable) to stdout; never passwords, TOTP codes, session/setup tokens, API keys or recovery codes |

Known limitation: TOTP codes are accepted globally only once per time step. After login or setup, the same code cannot be reused for login or step-up within the same 30-s window; the next code (wait up to 30 s) or a recovery code works.

## 3. CSRF, XSS & HTTP Headers

- **CSRF:** All state-changing requests with cookie authentication require an `Origin` header that exactly matches `PUBLIC_ORIGIN` (fallback `Referer` only when `Origin` is missing). SvelteKit additionally checks the origin by default for form actions. `/mcp` uses no cookies, only Bearer API keys, and is therefore exempt from the origin check; all other non-GET requests remain protected.
- **CSP (`svelte.config.js`, hash mode):**
  - `default-src 'self'`, `script-src 'self'` + automatic hashes of SvelteKit-rendered scripts (**no** `unsafe-inline`, **no** `unsafe-eval`)
  - `style-src 'self' 'unsafe-inline'` – SvelteKit/Svelte set individual inline styles at runtime (e.g. focus/scroll helpers); scripts remain strictly hash-based
  - `font-src 'self' data:` – Fontsource embeds a small font subset as a data URL; all fonts are bundled locally
  - `img-src 'self' data: blob:`, `media-src 'self' blob:`, `connect-src 'self'`, `worker-src 'self'`, `object-src 'none'`, `base-uri 'self'`, `form-action 'self'`, `frame-ancestors 'none'`
- **Additional headers:** `X-Content-Type-Options: nosniff`, `Referrer-Policy: same-origin`, `Permissions-Policy: camera=(self), microphone=(), geolocation=(), payment=(), usb=()`, `Cross-Origin-Opener-Policy: same-origin`, `X-Frame-Options: DENY`, `X-Robots-Tag: noindex, nofollow`, `Cache-Control: no-store` for dynamic responses. HSTS is set by nginx at the TLS termination point.
- **XSS:** Svelte auto-escaping, no `{@html}` with user data, no external scripts/CDNs, no inline event handlers. Filenames are never derived from user input; uploads are served only as `image/webp` with `nosniff`.
- **Offline/PWA:** The service worker caches only static app assets, icons and `/offline` – **no** authenticated HTML pages, JSON responses, images or inventory data.

## 4. MCP Server & API Keys (Read and Write Access)

- **Endpoint:** `POST /mcp`, Streamable HTTP, stateless, official MCP SDK v2 (`@modelcontextprotocol/server` 2.5.x). Supports MCP `2026-07-28` (modern, `server/discover`) and 2025 clients (`initialize`) from the same implementation. `GET`/`DELETE` return `405`.
- **Authentication:** `Authorization: Bearer rtk_…`; 256 bits random, stored only as SHA-256 hash. Comparison is via indexed hash lookup. Invalid/missing keys → `401` with `WWW-Authenticate: Bearer realm="RackTrack MCP"`; no OAuth metadata, no cookies, no session.
- **Lifecycle:** Creation and revocation only in the admin area (session + CSRF). Max. 10 active keys; the full key is shown exactly once; `last_used_at`/`last_used_ip` are updated on use; revocation sets `revoked_at` and takes effect immediately. On auth reset all keys are deleted. Creation/revocation and MCP write actions are logged with key ID/IP (without key or content).
- **Permissions:** All keys have read access to inventory/locations and write access to items and locations. Not possible: admin settings, sessions, password/TOTP, API key management, creating/editing categories, photo uploads. This limits the damage of a lost key to inventory changes, which can be handled via revocation + backup.
- **Tool validation:**
  - Arguments are validated via Zod/JSON schema (lengths, enums, types).
  - `create_item`/`update_item` use the same server services as the web UI: category existence, location resolution (unique name or full path, no auto-creation), parent existence, cycle check, length limits; names are stripped of control characters and must contain visible characters.
  - `delete_item` uses the existing deletion guard (no components) and removes image files; `create_location` checks parent existence and sibling uniqueness.
  - Domain errors are returned as a tool result with `isError: true`, not as a stack trace.
- **Read-only vs. write:** Write tools are annotated with `readOnlyHint=false`, `delete_item` additionally with `destructiveHint=true`. Clients can require confirmation of tool calls before execution; RackTrack does not enforce client-side confirmation.
- **No key scopes:** All keys have full access to the inventory (read + write). Recommendation: one key per client to allow targeted revocation. No separate rate limit per key (keys are 256 bits random; revoke on misuse).
- **In-app AI assistant (optional):** Disabled by default and toggled in admin Settings; unavailable unless `AI_API_URL` is configured server-side. The browser only talks to `/api/chat` and `/api/chat/confirm`; `AI_API_KEY` never leaves the server and is redacted from logs/errors. Tools run in-process via the same MCP server with a synthetic key ID (`ai-chat`). **Deletion is deterministic and confirmation-gated:** a model `delete_item` call is intercepted and stored as a one-time pending confirmation (SQLite, 24-hour TTL, superseded for the same item by newer requests) without deleting anything; the in-process MCP client refuses `delete_item` unless the confirmation endpoint marks the call confirmed. Deletion runs only via the authenticated, CSRF-protected `/api/chat/confirm` endpoint after an explicit admin confirmation click, and cancellation or failed deletion is reported in chat. Photo attachment to items is limited to photos in the current user message via the chat-only `attach_photos_to_item` tool. New chat requests require the admin session, pass CSRF/origin checks and are rate-limited (40/10 min per IP, 5-min lockout); confirmation requests require the same admin session and CSRF/origin checks. Provider requests are bounded by a 60 s timeout, max. 16 tool rounds per turn, and bounded conversation/tool-output sizes. Provider failures keep the saved user message and offer a retry via `/api/chat` without duplicating the message.

## 5. File Uploads & Image Delivery

- Upload only authenticated as admin; max. 12 MB per file, max. 8 photos per item; request body limit 40 MB (adapter/SvelteKit, nginx `client_max_body_size 40m`).
- Validation via `sharp`: only JPEG/PNG/WebP/HEIF/AVIF (SVG/GIF/executable content rejected), pixel limit 40 MP, no animations.
- Re-encoding to WebP (max. 2560 px "full" + 480 px thumbnail, quality 90/78) removes metadata (EXIF incl. GPS) and neutralizes polyglots. Filenames are UUID-based; paths are built only from DB IDs/UUIDs, never from user input.
- Storage under `/config/uploads/items/<itemId>/<imageId>-full.webp` or `-thumb.webp` with mode 0600/0700.
- Delivery exclusively via `/api/images/[id]?variant=thumb|full` after session check; `Cache-Control: private, max-age=86400`, ETag, `Content-Type: image/webp`, `nosniff`. No static serving of `/config`.
- When deleting an item/image, the DB entry and files are removed; orphaned files are cleaned up on item deletion.
- **Chat photos:** uploaded via authenticated, CSRF-protected `POST /api/chat`; max. 4 photos per message, 6 MB per photo (base64 length and byte limits), same allowed formats and pixel limit as item photos, normalized to WebP up to 2560 px (quality 90) with EXIF/GPS stripped. Stored under `/config/uploads/chat/<conversationId>/<imageId>.webp` with 0600/0700 permissions, served only via authenticated `/api/chat/images/[id]` with ETag and `Cache-Control: private, max-age=86400`. Deleting a conversation removes the SQLite rows and the conversation's image directory.

## 6. Database, Export & Data at Rest

- Exclusively parameterized SQL statements (better-sqlite3); dynamic sorting only via whitelist; `LIKE` search escapes `%`, `_` and `\`.
- SQLite with `foreign_keys=ON`, `journal_mode=WAL`, `busy_timeout=5000`; check constraints for status/enums; delete rules mostly `RESTRICT` (locations, categories, parents) and `CASCADE` only for images/recovery codes/sessions.
- **File permissions:** Container environment `UMASK=077`; directories under `/config` are set to `0700`, DB/WAL/SHM/backups to `0600` (app + entrypoint). Setup token 0600, images 0600.
- **Exports:** CSV (UTF-8 BOM, semicolon) with protection against formula injection (cells starting with `= + - @ Tab CR` get a leading `'`) and correct quoting; JSON contains no password/TOTP/recovery/session/API key data; ZIP contains JSON, CSV, manifest and photos. Downloads only with a valid session, `Content-Disposition: attachment`, `Cache-Control: no-store`.
- **Data at rest:** SQLite, photos and backups are **not** encrypted. Protection relies on host/NAS access control, file permissions (`99:100`, 0700/0600) and encrypted/offsite backups. App-level encryption with a key on the same NAS provides only limited additional benefit and is deliberately not part of the MVP.
- **Backups:** Unraid `appdata.backup` with the container stopped, or manual stop + copy of `/mnt/user/appdata/rack-track`; before DB migrations an automatic snapshot under `/config/backups/` (max. 3). Protect unencrypted backups accordingly.
- **Logs:** Auth events, setup, sessions, step-up, API key creation/revocation, MCP mutations, AI toggles, AI chat/tool outcomes (tool name, success, counts, conversation ID, username) and deletion confirmation events (requested, confirmed, cancelled, failed; item ID and username) are written as JSON to stdout. No secrets, API keys, note contents, message contents, search queries or image data.

## 7. Dependencies & Supply Chain

- Maintained main dependencies: SvelteKit 2.70, Svelte 5, Vite 7, TypeScript 5.9, Zod 4.6, better-sqlite3 13, sharp 0.35, @node-rs/argon2 2.2, otpauth 9.6, @zxing/browser 0.2, jsqr 1.4 (QR photo fallback), fflate 0.8 (ZIP streaming without transitive glob dependencies), @modelcontextprotocol/server 2.5, @modelcontextprotocol/client 2.5 (runtime dependency for the in-process AI/MCP bridge), qrcode, lucide/svelte, Fontsource (bundled locally).
- `package-lock.json` is checked in; the Docker build uses `npm ci`. `.npmrc` sets `ignore-scripts=true`: native modules (`better-sqlite3`, `sharp`, `@node-rs/argon2`) and `esbuild` ship prebuilt platform binaries, so no package install scripts need to run during `npm install`/`npm ci`.
- No runtime CDNs, analytics or telemetry. Scanning and QR detection run entirely in the browser; ZXing is loaded lazily from the app's own bundle.
- `npm audit` results and further checks: see [`AUDIT.md`](AUDIT.md).

## 8. Remaining Risks & Recommendations

1. **Single admin account:** No four-eyes principle, no roles. Compromise of the admin login = full access. TOTP + strong password + protected recovery codes are crucial.
2. **API keys have write access:** A leaked key allows inventory changes and deletions (no admin functions). Keep keys secret, separate per client, revoke immediately on suspicion; backups enable recovery.
3. **No encryption at rest:** Protection depends on NAS/host security and backup hygiene.
4. **Step-up TOTP replay:** May require waiting for the next 30-s code after a login before 2FA settings can be changed (security/usability trade-off).
5. **Browser camera:** Live scanning depends on browser support (`BarcodeDetector` or ZXing fallback); photo fallback and manual entry are always available. Real-device tests on Android/iOS are pending.
6. **Docker/container:** The container build was tested in the development environment without Docker (static check + production smoke test of `server.mjs`); build once on Unraid and check healthcheck/logs before going live.
7. **MCP protocol:** The endpoint runs on the official SDK v2; modern (2026-07-28) and 2025 clients are tested. Older clients that strictly expect `initialize` with a session ID are deliberately not supported (stateless operation).
8. **External AI provider:** When the optional assistant is enabled, conversation excerpts, tool results and recent chat photos are sent to the configured third-party provider over HTTPS (or the configured URL) and are subject to that provider's retention/privacy terms. Keep `AI_API_URL` on HTTPS, use a dedicated API key and turn the assistant off when not needed. The assistant can create/update inventory and attach photos but cannot delete items.

## 9. Reporting / Responding to Incidents

- Suspicious activity: check container logs (`docker compose logs rack-track`) for `auth.*`, `mcp.auth.failed`, `mcp.apikey.*`, `mcp.item.*`, `ai.chat.*`, `ai.tool.*`, `ai.toggled`.
- Suspected compromise: change admin password and TOTP in settings (invalidates other sessions), revoke all API keys, run `rack-track-reset-auth` (also deletes all sessions/keys), restore appdata from a clean backup, check nginx/Cloudflare logs.
