<div align="center">

<img src="static/icons/icon.svg" width="88" height="88" alt="RackTrack logo" />

# RackTrack

**Self-hosted hardware inventory for Unraid — simple, secure, mobile-ready.**

[![SvelteKit](https://img.shields.io/badge/SvelteKit-2-FF3E00?logo=svelte&logoColor=white)](https://kit.svelte.dev/)
[![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Node.js](https://img.shields.io/badge/Node.js-24-5FA04E?logo=nodedotjs&logoColor=white)](https://nodejs.org/)
[![SQLite](https://img.shields.io/badge/SQLite-3-003B57?logo=sqlite&logoColor=white)](https://www.sqlite.org/)
[![Docker](https://img.shields.io/badge/Docker-ready-2496ED?logo=docker&logoColor=white)](Dockerfile)
[![MCP](https://img.shields.io/badge/MCP-Streamable%20HTTP-2DD4BF)](docs/MCP.md)

**Know what you own. Know where it is in use. Know where it is stored.**

</div>

![RackTrack dashboard in dark mode](docs/screenshots/dashboard-dark.png)

RackTrack is a self-hosted hardware inventory for home labs and small IT setups that want to track their gear without a heavyweight asset-management system. It runs as **one small Docker container** on Unraid, stores everything in **SQLite** under `/config`, and works as an installable **PWA** on desktop and mobile.

RackTrack is built for a single admin account, protected by **password + TOTP + recovery codes**, and designed to sit behind an existing **nginx / Cloudflare** reverse proxy with strict proxy trust and HTTPS enforcement. An integrated **MCP server** lets external AI assistants read and write inventory through revocable API keys. An optional **in-app AI assistant** provides a mobile-first chat page with photo handling and confirmation-gated deletion.

---

## Highlights

- **Inventory that fits real home labs** — items with category, status, **quantity for identical units**, manufacturer/model, serial number, barcode, notes, **separate usage and storage locations**, an optional location tree and a simple component hierarchy (for example RAM installed in a server).
- **Photos built in** — up to 8 photos per item with a cover image, camera capture on mobile, server-side WebP re-encoding and metadata stripping (including GPS).
- **Barcode & QR scanning** — native `BarcodeDetector` where available, ZXing fallback for live scanning, `jsQR`/ZXing photo fallback, and manual entry. Scans can find items, fill the barcode field, or create a new item with the scanned code.
- **Printable QR labels** — simple A4 sheet (3 × 8 labels) with QR code, name and item ID; scanning a label opens the item after sign-in.
- **Search, filters, exports** — full-text search across item fields, category, locations and parent names; filters for status, category, usage/storage location (including sub-locations); CSV (filtered) and JSON/ZIP export (including photos).
- **MCP server with read & write access** — expose your inventory to Claude, VS Code, Cursor or any MCP-capable client. API keys are created and revoked in the admin UI; only hashes are stored.
- **Optional in-app AI assistant** — enable it in Settings and chat with your inventory through the same MCP tools. Works with any OpenAI-compatible provider (including Gemini), supports multi-turn conversations and up to 4 photos per message. When you add an item from a photo, it can read labels and store serial numbers in the dedicated serial number field. On your instruction, the assistant can attach photos from the current message to a new or existing item entry. Item deletion is always gated behind an explicit confirmation button in the chat. Disabled by default and configured server-side via `.env`.
- **Security by default** — single admin, Argon2id passwords, TOTP with replay protection, hashed session tokens, rate limiting, CSRF/origin checks, strict CSP with hash-only scripts, trusted-proxy-aware client IP resolution and HTTPS-only production mode.
- **No external runtime dependencies** — no CDNs, analytics, telemetry or third-party requests; fonts, icons, QR generation and barcode decoding are bundled locally. (The optional AI assistant only contacts the provider endpoint you configure.)
- **English UI**, dark theme by default with a light theme toggle, responsive desktop and mobile layouts, installable PWA with an offline fallback page.

---

## Screenshots

*Screenshots are taken from the bundled synthetic demo dataset — no real inventory data.*

| Inventory | Item details |
|:---:|:---:|
| [![Inventory list with search and filters](docs/screenshots/inventory.png)](docs/screenshots/inventory.png) | [![Item detail page with photos and locations](docs/screenshots/item-detail.png)](docs/screenshots/item-detail.png) |
| **QR labels** | **Locations** |
| [![Printable A4 QR label sheet](docs/screenshots/qr-labels.png)](docs/screenshots/qr-labels.png) | [![Optional location tree](docs/screenshots/locations.png)](docs/screenshots/locations.png) |
| **MCP & API keys** | **Light theme** |
| [![MCP access and API key management in Settings](docs/screenshots/mcp-settings.png)](docs/screenshots/mcp-settings.png) | [![Dashboard in light theme](docs/screenshots/dashboard-light.png)](docs/screenshots/dashboard-light.png) |
| **Mobile dashboard** | |
| [![Mobile dashboard with bottom navigation](docs/screenshots/mobile-dashboard.png)](docs/screenshots/mobile-dashboard.png) | |

---

## Quick start (Docker)

Requirements: Docker + Docker Compose, a TLS-terminating reverse proxy (nginx is assumed in the docs) and a hostname pointing to your proxy. RackTrack itself can run on Unraid or any Linux Docker host.

```bash
git clone https://github.com/BenGhosti/rack-track.git
cd rack-track
cp .env.example .env
# edit .env: PUBLIC_ORIGIN, TRUSTED_PROXIES, RACK_TRACK_BIND_IP, ...
docker compose up -d --build
docker compose logs --tail=40 rack-track
```

On first start, RackTrack prints a one-time **setup token** to the container log (also stored in `/config/setup-token`). Open `https://<your-domain>/setup`, enter the token, create the admin account, scan the TOTP QR code and save the recovery codes. The token is deleted after setup and `/setup` is locked.

The container runs with Unraid defaults: `PUID=99`, `PGID=100`, `UMASK=077`, data under `/mnt/user/appdata/rack-track` → `/config`. It serves plain HTTP on port 3000 and is intended to be reachable **only via your reverse proxy**; in production RackTrack rejects direct HTTP requests, enforces HTTPS via `X-Forwarded-Proto`, trusts only the configured proxy IPs and validates the public host.

For a complete Unraid walkthrough (nginx, Cloudflare Origin Certificate / Full strict, firewall, backups, updates, auth reset) see [`docs/DEPLOY_UNRAID.md`](docs/DEPLOY_UNRAID.md). Ready-to-adapt nginx files are in [`deploy/nginx/`](deploy/nginx/).

### Environment variables

| Variable | Required | Description |
|---|---|---|
| `PUBLIC_ORIGIN` | yes (prod) | Public HTTPS URL, e.g. `https://rack.example.com` (no trailing slash/path) |
| `TRUSTED_PROXIES` | yes (prod) | Comma-separated IPs/CIDRs of trusted reverse proxies, e.g. `192.168.1.10/32` |
| `CLIENT_IP_HEADER` | no | `x-real-ip` (default), `cf-connecting-ip` or `x-forwarded-for`; honored only from trusted proxies |
| `DATA_DIR` | no | Default `/config` inside the container |
| `PORT` / `HOST` | no | Default `3000` / `0.0.0.0` (host port mapping handled by Compose) |
| `PUID` / `PGID` / `UMASK` | no | Default `99` / `100` / `077` |
| `TZ` | no | Timezone for logs/container, e.g. `Europe/Berlin` |
| `AI_API_URL` | no | OpenAI-compatible API base URL or full `/chat/completions` endpoint (e.g. `https://generativelanguage.googleapis.com/v1beta/openai` for Gemini or `https://api.openai.com/v1`). Empty = AI assistant unavailable |
| `AI_MODEL` | no | Model name. Optional for providers with a default; defaults to the stable Gemini alias `gemini-flash-lite-latest` for `generativelanguage.googleapis.com`. Other Gemini aliases are `gemini-flash-latest` and `gemini-pro-latest`; pin a specific version via `AI_MODEL` if preferred |
| `AI_API_KEY` | no | API key sent server-side as `Authorization: Bearer …`. Never exposed to the browser; omit for local endpoints without auth |

Production must run via `docker compose` / `node server.mjs` (the wrapper captures the real socket peer IP and overwrites the internal peer header, so forwarding headers cannot be spoofed). `BODY_SIZE_LIMIT=40M` and `NODE_ENV=production` are set by the container image.

---

## Local development

Requirements: **Node.js 24** (npm 11). No compiler toolchain is needed: native modules ship prebuilt platform binaries, and install scripts are disabled via [`.npmrc`](.npmrc).

```bash
npm install
npm run dev          # http://localhost:5173 (plain HTTP is allowed in dev mode)
```

On first start, the setup token is printed to the terminal and stored under `data/setup-token`. After setup, sign in with password + TOTP.

| Script | Purpose |
|---|---|
| `npm run dev` | Vite dev server on `http://localhost:5173` |
| `npm run check` | `svelte-kit sync` + `svelte-check` (TypeScript/Svelte diagnostics) |
| `npm test` | Unit & integration tests (Vitest) |
| `npm run test:e2e` | Playwright end-to-end workflow (Chromium required: `npx playwright install chromium`) |
| `npm run build` | Production build into `build/` |
| `npm start` | Production server (`server.mjs`; requires `NODE_ENV=production`, `PUBLIC_ORIGIN`, `TRUSTED_PROXIES`) |
| `npm run smoke:prod` | Production smoke test against `build/` + `server.mjs` (17 checks incl. MCP) |

### Local demo mode

For testing the UI without Docker or a reverse proxy:

```bash
npm install
npm run build
RackTrack-Demo.cmd             # Windows: double-click
python scripts/demo_server.py  # cross-platform; options: --port 3000 --no-open
```

The first run seeds a **synthetic demo dataset** (14 items, 10 locations, generated product images, components, barcodes) into `demo-data/` (git-ignored) and starts a local-only server on `http://localhost:3000`. Login credentials and TOTP secret are written to `demo-data/demo-login.txt` / `demo-login.json`; print the current TOTP code with `python scripts/demo_totp.py`. Delete `demo-data/` to reset the demo. This mode is for local UI testing only, listens on `127.0.0.1` and must **not** be used in production.

---

## MCP server (AI access)

RackTrack ships a **Model Context Protocol** server at `https://<your-domain>/mcp` (Streamable HTTP, stateless). It supports the `2026-07-28` protocol revision (`server/discover`) and 2025-era clients (`initialize`) from the same endpoint.

1. Sign in as admin → **Settings → MCP & API keys** → generate a key (e.g. `Claude Desktop`). The full `rtk_…` key is shown **once**; only its SHA-256 hash is stored.
2. Add the endpoint and bearer token to your MCP client:

```json
{
  "mcpServers": {
    "racktrack": {
      "type": "http",
      "url": "https://rack.example.com/mcp",
      "headers": {
        "Authorization": "Bearer rtk_YOUR_API_KEY"
      }
    }
  }
}
```

**Tools** (API keys grant read/write access to items and locations — not to admin settings, sessions, password/TOTP, key management or categories):

| Read | Write |
|---|---|
| `get_inventory_overview` | `create_item` |
| `search_items` | `update_item` |
| `get_item` | `delete_item` |
| `find_by_code` | `create_location` |
| `list_locations` | |

Keys can be revoked immediately at any time; auth reset removes all keys. Full reference, curl examples and client setup: [`docs/MCP.md`](docs/MCP.md).

---

## Optional in-app AI assistant

RackTrack can optionally provide a mobile-first chat page (`/chat`) that uses the same inventory tools as MCP:

1. Configure an OpenAI-compatible provider in `.env` (`AI_API_URL`, optionally `AI_MODEL` and `AI_API_KEY`) and restart the container. `.env.example` includes Gemini and OpenAI examples. For Gemini, the default model is the stable alias `gemini-flash-lite-latest`. `compose.yaml` passes these variables through to the container.
2. Sign in as admin and open **Settings → AI assistant**. The card shows the configured endpoint and model (never the API key). Turn the assistant **on**.
3. Open **AI Chat** in the navigation. Ask about inventory, update items or attach up to 4 photos (JPEG/PNG/WebP/HEIC/AVIF, re-encoded to WebP without EXIF/GPS). Assistant replies render Markdown (headings, lists, tables, code blocks and links) safely, and failed provider requests keep your prompt with a **Retry** button. To save photos to an item, ask the assistant to attach them to a new or existing item; photos from the current message are added through a dedicated tool to the item entry on that instruction.
4. Deletion uses an explicit confirmation flow. When you ask the assistant to delete an item, it pauses and shows a **Confirm delete / Cancel** card in the chat. The item is removed only after you click **Confirm delete**; the server rejects direct tool execution without that confirmation. Pending prompts are one-time use and expire after 24 hours.

The in-app assistant runs MCP tools in-process, so no API key is needed for it. Conversations, messages, tool summaries, pending confirmation state and chat photos are stored in RackTrack's SQLite database and `/config/uploads/chat/`; chat photos are served only through the authenticated `/api/chat/images/[id]` endpoint. AI chat requests are rate-limited (40 per 10 minutes per IP) and the assistant can be switched off at any time in Settings.

---

## Security overview

- **Single admin, no registration.** First-run setup requires a one-time token from the container log; `/setup` is permanently locked afterwards.
- **Authentication:** Argon2id password hashes (min. 12 chars), TOTP (RFC 6238, ±1 step, atomic replay protection including the setup-confirmation step), 10 single-use recovery codes (Argon2id-hashed), two-step login with short-lived hashed challenge.
- **Sessions:** 256-bit random tokens stored hashed; `__Host-racktrack_session` cookie (`HttpOnly`, `Secure`, `SameSite=Lax`) in production; 30-day rolling expiry; logout and revocation are immediate.
- **Rate limiting:** persistent SQLite-backed limits for login, OTP, setup, Settings step-up actions and in-app AI chat (plus per-challenge attempt limits).
- **Reverse proxy trust:** forwarding headers (`X-Real-IP`, `CF-Connecting-IP`, `X-Forwarded-For`) are ignored unless the socket peer is in `TRUSTED_PROXIES`; `X-Forwarded-Proto: https` from a trusted proxy is required for HTTPS; direct HTTP is redirected to `PUBLIC_ORIGIN`; only the public host is accepted; protocol-relative paths (`//…`) are rejected.
- **HTTP hardening:** CSP with hash-only scripts (no `unsafe-inline`/`unsafe-eval` for scripts), `X-Content-Type-Options`, `X-Frame-Options: DENY`, `Referrer-Policy`, `Permissions-Policy`, `COOP`, `X-Robots-Tag: noindex`, no-store for dynamic responses; HSTS at nginx.
- **CSRF:** origin/referer validation for all state-changing cookie-authenticated requests; `/mcp` uses bearer API keys only (no cookies).
- **Uploads:** authenticated only, max 12 MB / photo and 8 photos per item, format and pixel checks, sharp re-encode to WebP (strips EXIF/GPS), UUID filenames, served only through an authenticated image endpoint. Chat photos: max 6 MB and 4 images per message, normalized to 2560 px WebP, served only via authenticated `/api/chat/images/[id]`. Item photos are also stored up to 2560 px WebP so labels and serial numbers stay readable.
- **AI provider:** optional and disabled by default; API key stays server-side, the provider receives the recent conversation (including recent photos), and the assistant can invoke MCP tools. Deletion is deterministic and confirmation-gated: `delete_item` is refused unless executed by the authenticated `/api/chat/confirm` endpoint for a live pending confirmation.
- **Data at rest:** SQLite, photos and backups live under `/config` with owner-only permissions (`99:100`, directories 0700, files 0600). They are **not encrypted at rest** — protect the NAS and your backups accordingly.
- **Audit:** [`docs/AUDIT.md`](docs/AUDIT.md) documents the internal audit, six review findings (all fixed), the production smoke test, dependency audit and remaining risks. The full detail is in [`docs/SECURITY.md`](docs/SECURITY.md).

---

## Backup, updates & auth reset

- **Full backup:** stop the container and back up `/mnt/user/appdata/rack-track` (or use Unraid `appdata.backup`), or use the in-app export: **Settings → Export & backup** (JSON, ZIP incl. photos, CSV).
- **Migrations:** applied automatically on startup; a consistent DB snapshot is created under `/config/backups/pre-migration-*.sqlite` before pending migrations (last 3 kept).
- **Updates:** `git pull && docker compose up -d --build`.
- **Lost password / TOTP / recovery codes:**

```bash
docker compose exec rack-track rack-track-reset-auth
docker compose logs --tail=30 rack-track   # new setup token
```

This removes the admin account, TOTP, recovery codes, sessions, challenges, rate limits and **all API keys**; inventory, locations, categories and photos are preserved. Then complete `/setup` again.

---

## Testing & quality

```bash
npm run check        # 0 errors / 0 warnings
npm test             # 53 unit & integration tests in 9 files
npm run test:e2e     # full Playwright workflow (setup, CRUD, photos, scan, labels, MCP, login, mobile)
npm run smoke:prod   # 17 production checks against server.mjs with simulated proxy headers
npm audit --omit=dev # 0 vulnerabilities in production dependencies
```

The E2E workflow covers first-run setup, theme persistence, location tree, items with photos and cover selection, component hierarchy, search/filters, CSV download, QR labels, manual scanning + QR photo fallback, Settings (categories, recovery codes, API key generation/use/revoke), logout/two-step login and mobile navigation. Integration tests cover both the 2025-era stateless MCP flow and the modern `2026-07-28` flow through the official MCP client, plus AI config parsing, chat photo storage/cleanup, in-process MCP tool gating, provider streaming loop, instruction-driven photo attachment to created and existing items, deletion confirmation and cancellation, multi-turn history and error/rate-limit handling.

See [`docs/AUDIT.md`](docs/AUDIT.md) for the full audit report, including dev-tooling advisories that do not ship in the production image.

---

## Documentation

| Document | Contents |
|---|---|
| [`docs/MCP.md`](docs/MCP.md) | MCP server, API key lifecycle, tools, client configuration, curl examples, in-app AI assistant, security notes |
| [`docs/DEPLOY_UNRAID.md`](docs/DEPLOY_UNRAID.md) | Step-by-step Unraid deployment: nginx, Cloudflare, firewall, backups, updates, auth reset |
| [`docs/SECURITY.md`](docs/SECURITY.md) | Security architecture, trust boundaries, headers/CSP, uploads, MCP, privacy limits |
| [`docs/AUDIT.md`](docs/AUDIT.md) | Internal security & quality audit, fixed findings, test results, known limits |
| [`docs/PLAN.md`](docs/PLAN.md) | Original MVP plan (decisions, data model, acceptance criteria) |
| [`deploy/nginx/`](deploy/nginx/) | nginx example config + Cloudflare real-IP list |

---

## Project structure

```text
src/
  hooks.server.ts            auth gating, HTTPS/host/CSRF checks, security headers, theme injection
  lib/server/                config, SQLite migrations, auth, API keys, MCP, AI chat/agent, items, locations, images, export, proxy
  lib/components/            ItemForm, ScannerPanel, StatusBadge, ItemThumb, ScannerDialog
  routes/
    (auth)/                  /setup, /login, /login/otp
    (app)/                   dashboard, /items, /locations, /scan, /labels/print, /chat, /settings
    api/                     /api/setup/*, /api/scan, /api/images/[id], /api/chat/*, /api/export, /api/health
    mcp/                     MCP Streamable HTTP endpoint (POST)
server.mjs                   production wrapper (socket peer IP, graceful shutdown)
Dockerfile, docker-entrypoint.sh, compose.yaml, .env.example, .npmrc
deploy/nginx/                nginx example + Cloudflare real-IP ranges
scripts/                     reset-auth, demo server/seed/TOTP, smoke test, icon generator
tests/                       unit/, integration/, e2e/
docs/                        MCP, DEPLOY_UNRAID, SECURITY, AUDIT, PLAN, screenshots/
```

---

## Design notes & limitations

- Built for a **single admin** and a personal/small-lab inventory; no roles, lending workflow, custom statuses or offline inventory cache.
- SQLite + one app container keep backups and operation simple; this is not designed for horizontal scaling.
- API keys carry **read/write inventory access** (not admin access); use one key per client and revoke keys that are no longer needed.
- Photos and database are not encrypted at rest; use host-level protection and encrypted backups if needed.
- Camera scanning depends on browser support (`BarcodeDetector`, ZXing and jsQR fallbacks are included; photo capture and manual entry always work). Real-device testing on Android/iOS is recommended before relying on it in the field.
- Docker builds are documented and smoke-tested natively; verify `docker compose up -d --build` and the healthcheck on your own host.

## License

RackTrack is released under the **RackTrack License** (see [`LICENSE`](LICENSE)) – the same terms as the author's ClipStudio repository. In short:

- You may install, run and use the compiled application free of charge, for private and commercial purposes.
- You may **not** modify, reverse engineer, create derivative works from, sell, redistribute, share or republish the Software or its source code without prior written permission.
- Copyright, license and attribution notices must not be removed; the Software is provided without warranty.

For any use beyond these terms, ask the copyright holder for written permission.
