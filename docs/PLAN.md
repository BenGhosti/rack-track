# RackTrack – MVP Plan

**Status:** Implemented – see [AUDIT.md](AUDIT.md) for deviations and audit results  
**Repo:** `BenGhosti/rack-track`  
**Goal:** Self-hosted hardware inventory web app for a single admin, built for Unraid, reachable via Cloudflare → nginx → app, as an installable PWA on mobile and desktop.

---

## 1. Product Idea & Principles

RackTrack answers three questions: **What do I have? Where is it in use? Where is it stored?**

- **Simple:** One admin, one container, no company, no warehouse management system. No roles, no lending workflows, no custom statuses, no required fields without added value.
- **Secure:** Everything behind login with password + TOTP, strict proxy/header validation, HTTPS-only, secure sessions, hardened uploads, no external requests/CDNs, no open registration.
- **Cool & useful:** Camera barcode scanner with photo fallback, QR labels, photos with cover image, dashboard, dark/light theme, installable PWA with app shortcuts.
- **Self-hosted:** One Docker container, SQLite, data under `/config`, Unraid defaults `PUID=99`/`PGID=100`. Images are built by the operator (`docker compose up -d --build`).

### Decisions Made

| Topic | Decision |
|---|---|
| Stack | SvelteKit + Svelte + TypeScript (strict), Node adapter, Tailwind CSS + custom design tokens |
| Database | SQLite in the app container, Drizzle ORM + `better-sqlite3`, migrations in the repo |
| Operation | One container, multi-stage `Dockerfile`, `compose.yaml` with local build |
| Unraid | `/mnt/user/appdata/rack-track` → `/config`, `PUID=99`, `PGID=100`, `UMASK=022` |
| User | Exactly one admin account, no registration |
| Login | Username + password (Argon2id) + TOTP (authenticator app), 10 recovery codes |
| First start | One-time setup code from container log + `/config/setup-token` |
| UI language | English (simple, consistent, no i18n layer) |
| Design | Dark default theme, light toggle, custom technical look, no external fonts/CDNs |
| Home page | Dashboard with metrics, search, quick actions, recently updated items |
| Network | Internet → Cloudflare proxy → nginx (own LAN IP, TLS) → RackTrack; app trusts only `TRUSTED_PROXIES` |
| MVP features | Inventory, two location fields + optional location tree, simple item hierarchy, search/filter, photos (multiple + cover image), barcode/QR scan, QR labels, dashboard, export CSV/JSON/ZIP with photos, PWA, dark/light |
| Deliberately not in MVP | Multi-user/roles, lending, custom statuses, price/warranty, document attachments, offline inventory, label designer, image registry/CI pipeline, full-text search engine |

### UI Terms (English)

| Concept | UI label |
|---|---|
| Status | `In Use`, `Stored`, `Defective`, `Retired` |
| Locations | `Usage location` (where an item is in use), `Storage location` (where an item is stored) |
| Hierarchy | `Installed in` (parent item), `Components` (child items) |
| Categories (defaults) | Server, Networking, Storage, PC Components, Cables & Accessories, Peripherals, Other |

---

## 2. Architecture

```text
Mobile / Desktop (browser, PWA)
        │  HTTPS
        ▼
Cloudflare (proxy, optional, depending on operator setup)
        │  HTTPS
        ▼
nginx  (own LAN IP, TLS termination, Cloudflare real IP, X-Real-IP)
        │  HTTP on LAN, reachable only from nginx
        ▼
RackTrack container on Unraid  (host port 3000, e.g. bound to Unraid LAN IP)
  ├─ SvelteKit Node server + custom entry wrapper (socket peer IP, shutdown)
  ├─ SQLite  /config/db/racktrack.sqlite
  ├─ Photos  /config/uploads/items/<itemId>/...
  └─ Setup   /config/setup-token (only until setup is complete, then deleted)
```

**Runtime**

- Node 24 LTS (Debian slim; pin exact version during scaffolding), production process runs as `PUID:PGID` (99:100).
- Container entrypoint (root): create directories under `/config`, fix ownership, then switch to `PUID:PGID` via `gosu`; `tini` as PID 1 for clean signals. Only the Node process runs unprivileged.
- `SIGTERM`: close HTTP server, checkpoint SQLite WAL, shut down cleanly.
- No outbound network connections from the app at runtime (no telemetry, no CDNs, no update checks, no external QR/font services).
- SQLite: `journal_mode=WAL`, `foreign_keys=ON`, `busy_timeout=5000`, `synchronous=NORMAL`.
- Migrations run transactionally on startup; before pending migrations a DB snapshot is saved to `/config/backups/pre-migration-<timestamp>.sqlite` (keep the last 3).

**Proposed core libraries** (pin versions to current stable releases during scaffolding, commit lockfile):

- `drizzle-orm`, `drizzle-kit`, `better-sqlite3`, `zod`
- `@node-rs/argon2` (Argon2id), `otpauth` (TOTP), `qrcode` (QR for TOTP & labels)
- `sharp` (re-encode images, strip metadata, thumbnails)
- `@zxing/browser` (scanner fallback, lazy loaded), `archiver` or equivalent (ZIP stream)
- `tailwindcss`, Fontsource packages (bundled locally), `lucide-svelte`
- `vitest`, `@playwright/test`, `eslint`, `prettier`, `svelte-check`

---

## 3. Data Model

All timestamps UTC. Item IDs are **opaque, random 12-character Base32 codes** (no sequential numbers in URLs/QR codes). Other entities use internal IDs.

| Table | Contents |
|---|---|
| `users` | `id`, `username` (unique, case-insensitive), `password_hash` (Argon2id), `totp_secret`, `totp_last_used_step` (replay protection), timestamps |
| `recovery_codes` | `id`, `user_id`, `code_hash` (Argon2id), `used_at`, `created_at` |
| `sessions` | `id`, `user_id`, `token_hash` (SHA-256), `created_at`, `last_seen_at`, `expires_at`, `revoked_at`, `ip`, `user_agent` |
| `auth_challenges` | Short-lived intermediate step after password verification: `token_hash`, `user_id`, `expires_at`, `attempts`, `consumed_at` |
| `rate_limits` | Persistent counters/windows per client IP + action, cleaned up regularly |
| `categories` | `id`, `name` (unique, case-insensitive), `name_norm`, timestamps |
| `locations` | `id`, `name`, `name_norm`, `parent_id` (nullable, self-FK), timestamps |
| `items` | `id` (12-character code), `name`, `quantity` (positive integer, default 1), `category_id`, `status` (`in_use`/`stored`/`defective`/`retired`), `usage_location_id` (nullable), `storage_location_id` (nullable), `parent_item_id` (nullable, self-FK), `manufacturer`, `model`, `serial_number`, `barcode`, `notes`, `created_at`, `updated_at` + normalized search columns |
| `item_images` | `id`, `item_id`, `file_key`, `is_cover`, `width`, `height`, `created_at` (max 8 per item, exactly one cover image) |
| `app_state` | Key/value for setup state and internal flags |

**Rules**

- `Usage location` and `Storage location` are two independent, optional references to `locations`; status is independent of them. Both fields are always visible and filterable; neither is automatically derived from the other.
- Location tree is arbitrarily deep or flat; sibling names are unique (normalized). Cycles are prevented in transactions via recursive CTE. Filtering by a location includes sub-locations.
- Item hierarchy: an item has at most one parent ("installed in"), a parent any number of children. No cycles; self-reference forbidden. Racks/shelves are locations, not items.
- Delete protection instead of data loss: locations and categories are not deleted while they are referenced or have children; items with components are not deleted while children exist. Reassign first, then delete. Deleting an item removes its image files.
- Search: normalized columns (lowercase, diacritic-free) on name, manufacturer, model, serial number, barcode, notes, category, location names and parent name; `LIKE '%…%'`. Fast enough for personal inventories up to a few thousand entries, no FTS maintenance logic in MVP.
- Indexes on status, category, both location FKs, parent, barcode, `updated_at`.

---

## 4. Features & UI

### Routes

| Route | Purpose |
|---|---|
| `/setup` | First-start wizard (only while no admin exists), one-time code required |
| `/login` | Two-step login: password → TOTP or recovery code |
| `/` | Dashboard (auth) |
| `/items` | Inventory list with search, filters, sorting, multi-select for labels, export |
| `/items/new`, `/items/[id]/edit` | Create/edit item |
| `/items/[id]` | Detail view: fields, photos, cover image, parent/components, print label, delete |
| `/i/[id]` | Deep link from QR labels; redirect to detail view after login |
| `/scan` | Camera scanner with photo fallback and manual input |
| `/locations` | Manage location tree (create, rename, move, delete with protection) |
| `/labels/print?ids=…` | Print view for selected items (A4 grid) |
| `/settings` | Account/password, TOTP, recovery codes, sessions, categories, export |
| `/offline` | PWA offline page (no inventory data) |
| `/api/health` | Health check, loopback only, minimal response |
| `/api/scan` | Auth lookup by barcode/QR/ID (JSON) |
| `/api/images/[id]` | Auth image delivery (`?variant=thumb|full`) |
| `/api/export` | Auth export (`format=csv|json|zip`, filters for CSV) |

Mutations run as SvelteKit form actions (progressive enhancement, server-side validation with Zod, CSRF origin protection). JSON endpoints are read-only (lookup, images, export) plus upload action.

### Dashboard

- Metrics: Total items, Total units (sum of quantities), In Use, Stored, Defective, Retired (Retired subtle).
- Search bar (Enter → inventory list with query).
- Quick actions: **Add Item**, **Scan**, **Print Labels** (leads to list with selection).
- Recently updated items (5) with thumbnail, status badge and location line.

### Items

- **Basic fields:** Name (required), Quantity (required positive integer 1–999999, default 1; how many identical units the record represents), Category (required, defaults + custom), Status (required, four values), Usage location, Storage location, photos, notes.
- **Hardware fields:** Manufacturer, Model, Serial number, Barcode (+ "Scan" button in the form).
- **Hierarchy:** `Installed in` (parent selection) and `Components` list in the detail view with "Add component" quick action.
- **Photos:** up to 8 per item; cover image selectable; upload via file picker on desktop and camera capture (`capture="environment"`) on mobile. Photos are uploaded individually after saving (max 10 MB per file), downscaled client-side where possible, always validated server-side, rotated, re-encoded as WebP (max 2048 px, thumbnail 480 px) and stripped of EXIF/GPS. No SVG/GIF. Filenames are random UUIDs; delivery exclusively authenticated via `/api/images/[id]`, never as a static file. The first photo automatically becomes the cover image; after deletion, a remaining photo takes its place.
- **Deletion:** Confirmation dialog with name and photo count; blocked if components exist.

### Inventory List, Search & Filter

- Text search across all relevant fields incl. locations, category and parent.
- Filters: Status, Category, Usage location, Storage location (each including sub-locations); sorting: Recently updated (default), Name A–Z, Status, Newest.
- URL-synchronized filters (shareable links, back button works), 24 entries per page.
- Desktop: compact table/list with thumbnail, name, category, status, quantity, usage/storage location, updated. Mobile: cards with large touch targets, filters as bottom sheet.
- Multi-select → "Print Labels"; empty state with CTA "Add your first item".
- CSV export exports the currently filtered list; JSON/ZIP always export the full inventory.

### Locations

- `/locations`: tree with expand/collapse, path display (e.g. `Home → Office → Rack 1`), create as root or child, rename, move (cycle check), delete only without children/references.
- No fixed levels, no forced hierarchy. In forms, locations are selected via a select with path display; new locations via `/locations` (link "Manage locations").

### Scanner

- `/scan`: near-fullscreen camera view with permission explanation, torch button when supported, vibration on success, stop camera tracks on leaving.
- **Detection:** Native `BarcodeDetector` API where available (esp. Android Chrome); otherwise lazy-loaded `@zxing/browser` (bundled locally, no CDN). Formats: QR, EAN-13, EAN-8, UPC-A, UPC-E, Code 128, Code 39, ITF.
- **Fallback:** Take photo (`accept="image/*" capture="environment"`) and decode locally via ZXing; manual code entry always visible.
- **Flow:** Scan → `/api/scan`:
  1. QR contains `${PUBLIC_ORIGIN}/i/<id>` or raw ID → open item.
  2. Exact barcode match (plus EAN-13/UPC-A equivalence with leading zero) → open 1 match, multiple matches as list.
  3. No match → "Create item with this barcode" (form prefilled with barcode).
- Barcodes may occur multiple times (e.g. identical cables); only item IDs are unique.
- In the item form, "Scan barcode" fills only the barcode field.
- Scanning happens entirely on the device; camera images are not uploaded.

### QR Labels

- Simple print view (no designer): A4, 3 columns × 8 rows (24 labels/page), optional start offset per page, `@media print` styles independent of the dark/light theme (always black QR on white).
- Content per label: QR code (`${PUBLIC_ORIGIN}/i/<id>`), name (max 2 lines, ellipsis), ID in monospace.
- Accessible via "Print label" in the detail view and multi-select in the list. QR generation local via `qrcode`; no external services.

### Export

- **CSV:** currently filtered list, UTF-8 with BOM, semicolon as delimiter (German Excel), columns: ID, Name, Category, Status, Quantity, Usage location, Storage location, Installed in, Manufacturer, Model, Serial number, Barcode, Notes, Image count, Created, Updated. Proper quoting; formula injection protection (cells starting with `= + - @` are prefixed with `'`).
- **JSON:** full data export (items, locations as tree + paths, categories, image metadata, schema version), **without** password/TOTP/recovery/session data and without image binary data.
- **ZIP:** full archive with `racktrack.json`, `items.csv`, `manifest.json` and all photos (`full` + `thumb`) under `photos/<itemId>/…`; streamed server-side, no persistent export files under `/config`.
- All exports: `Content-Disposition: attachment`, `Cache-Control: no-store`, only with a valid session. CSV/JSON are read-only; GET downloads are not CSRF-critical since third-party sites cannot read the response.

### Settings

- **Account:** Change username (password confirmation), change password (current password + TOTP code; invalidates all other sessions).
- **Two-factor authentication:** Status, re-setup TOTP (password + current TOTP/recovery code), regenerate recovery codes (old ones become invalid), show remaining codes.
- **Sessions:** List of active sessions (created, last seen, IP, user agent) with "Sign out" and "Sign out all other sessions".
- **Categories:** add, rename, delete (only unused).
- **Export:** Buttons for Full JSON, Full ZIP, Filtered CSV (with note about filters).

### PWA & Design

- Manifest: Name RackTrack, `display: standalone`, theme/background color, icons 192/512/maskable + Apple Touch Icon, shortcuts "Scan" (`/scan`) and "Add Item" (`/items/new`).
- Service Worker: precaches only static, unhashed/hashed app assets, icons and `/offline`; **no** authenticated HTML pages, JSON responses or photos in the cache. Navigations network-only with offline fallback. Update notice "New version available – Reload".
- Safe-area support (notch), `viewport-fit=cover`, touch targets ≥ 44 px, input fields ≥ 16 px on mobile (no iOS zoom), `autocapitalize=off`/`autocorrect=off`/`spellcheck=false` for barcode/serial.
- Layout: Desktop with left sidebar; mobile with bottom nav (Dashboard, Inventory, central Scan button, Locations, Settings). Header with theme toggle.
- Look: Graphite/slate base in dark theme, bold cyan/teal accent color, amber/red for warnings/defective, monospace for IDs/serial numbers; light theme via CSS variables. Fonts local via Fontsource (e.g. Space Grotesk for headings, Inter for body text, JetBrains Mono for IDs). No default admin template.
- Theme choice in `localStorage`, default dark, no flash on load; respect `prefers-reduced-motion`; focus rings, semantic labels, WCAG AA contrast, native `<dialog>` elements with focus handling.

---

## 5. Security

### 5.1 First Start & Account

- On first start (no admin in DB): 32-byte random token, stored in `/config/setup-token` (mode `0600`, owner 99:100) and printed to container log. On restart before completion, a new token is generated.
- `/setup` requires the token (rate limit, constant-time comparison). Steps: token → admin username + password (min 12 chars, max 128, confirmation) → TOTP QR + confirmation code → 10 recovery codes (shown once, download/copy, confirmation) → done. Afterwards `/config/setup-token` is deleted and `/setup` and `/api/setup` are permanently locked.
- There is no registration, no password reset via email and no user invitations.

### 5.2 Passwords, TOTP, Recovery Codes

- Passwords: Argon2id with battle-tested parameters (calibrated at build time, e.g. 64 MiB, t=3, p=1), random salt per password. For unknown usernames, verification is performed against a dummy hash (no timing distinction), error messages are generic.
- TOTP: RFC 6238, SHA-1, 6 digits, 30 s, ±1 step tolerance; `totp_last_used_step` prevents replay of the same code. Secret 160-bit random, QR generated locally.
- Recovery codes: 10 codes, ~60-bit entropy each in format `XXXX-XXXX-XXXX` (Crockford Base32), Argon2id-hashed, single-use; generation only after re-authentication. After login via recovery code, prompt to generate new codes.
- Login is two-step: password correct → short-lived, one-time challenge (5 min, HttpOnly cookie, max 5 attempts) → TOTP or recovery code → only then session. No access to app data before the second step is complete.
- **Emergency:** Bundled CLI command in the container (`rack-track-reset-auth`, runs as 99:100) resets password and TOTP and invalidates all sessions. Necessary if phone **and** recovery codes are lost; container access equals host admin rights.

### 5.3 Sessions & CSRF

- Session token: 256-bit random; only SHA-256 hash in DB. Cookie: `__Host-racktrack_session`, `HttpOnly`, `Secure`, `SameSite=Lax`, `Path=/`, no `Domain`.
- Lifetime: 30 days rolling (extension at most once per day); logout deletes session + cookie; password/TOTP change invalidates all other sessions; "Sign out everywhere" available.
- All cookies are `Secure`; the app runs exclusively over HTTPS (see 5.5).
- CSRF: SvelteKit origin check for form actions plus custom check for all non-GET requests (Origin/Referer must match `PUBLIC_ORIGIN`), JSON endpoints are read-only. No state-changing GET requests.

### 5.4 Rate Limiting & Brute-Force Protection

- Persistent counters in SQLite (survive restart), key = resolved client IP + action; old entries are cleaned up regularly.
- Login (password, TOTP, recovery): max 10 failed attempts per IP within 15 minutes → `429` with `Retry-After`; additionally challenge max 5 TOTP attempts; setup token max 5 attempts per IP/15 min. Generic error messages, no distinction between "user does not exist" / "wrong password".
- Account lockout per se is avoided (DoS risk with single admin); IP throttling plus challenge limit are sufficient for private operation. Values are centrally configured and testable.

### 5.5 Trusted Proxies, Client IP & HTTPS Enforcement

Topology: **Cloudflare → nginx (own LAN IP) → RackTrack**.

- Configuration (production, mandatory): `PUBLIC_ORIGIN=https://rack.example.tld`, `TRUSTED_PROXIES=192.168.x.y/32` (nginx LAN IP, multiple possible via comma/CIDR), `CLIENT_IP_HEADER=x-real-ip` (default; alternatives `cf-connecting-ip`, `x-forwarded-for`).
- **Custom Node entry wrapper** instead of relying on adapter headers: every request records the real socket peer IP and passes it to a central `resolveClientIp(req)` helper.
- Forwarding headers are evaluated **only** if the socket peer IP is in `TRUSTED_PROXIES`. Otherwise the socket peer IP applies; all headers are ignored. This prevents direct LAN clients from spoofing IP/HTTPS headers.
- `x-real-ip`: first valid IP from the header (nginx always overwrites it with `$remote_addr`). `x-forwarded-for`: from right to left, the first IP not in `TRUSTED_PROXIES`. `cf-connecting-ip`: only when explicitly chosen and peer is trusted; nginx also overwrites the header with the real client IP in the example config. `Forwarded` is not supported. Invalid values → fallback to peer IP. IPv4-mapped IPv6 addresses are normalized.
- Startup validation: In production, `PUBLIC_ORIGIN` (https) and `TRUSTED_PROXIES` must be set and parsable, otherwise the container aborts with a clear log message.
- **HTTPS enforcement:** A request is considered HTTPS only if the socket peer IP is trusted and `X-Forwarded-Proto: https` (from nginx) is present. Direct HTTP calls (e.g. `http://unraid-ip:3000`) are redirected to `PUBLIC_ORIGIN` (fixed host, no open redirect). `/api/health` is reachable only via loopback. In development (`NODE_ENV=development`, `localhost`) HTTP is allowed.
- Host validation: Only the host from `PUBLIC_ORIGIN` is accepted (nginx sets `Host $host`).
- **Example nginx config in the repo:** Cloudflare real IP (`set_real_ip_from` Cloudflare ranges, `real_ip_header CF-Connecting-IP`), TLS, HSTS, `proxy_set_header Host $host`, `X-Real-IP $remote_addr`, `X-Forwarded-For $proxy_add_x_forwarded_for`, `X-Forwarded-Proto $scheme`, `CF-Connecting-IP $remote_addr`, `client_max_body_size 15m`, timeouts, unbuffered export stream. Cloudflare IP list as separate include file with source/date and note on updating (changes to Cloudflare ranges do not affect app trust because the app only trusts nginx).
- Network: Bind host port 3000 preferably to Unraid LAN IP and make it reachable only for the nginx IP via firewall/VLAN. Even in case of misconfiguration, the app remains protected by login and HTTPS enforcement.

### 5.6 HTTP Security Headers

- Strict CSP (SvelteKit CSP with hashes, `default-src 'self'`, `object-src 'none'`, `base-uri 'self'`, `form-action 'self'`, `frame-ancestors 'none'`, `img-src 'self' data: blob:`, `media-src 'self' blob:`, `connect-src 'self'`, `worker-src 'self'`; `unsafe-inline`/`unsafe-eval` only if technically unavoidable and documented).
- `X-Content-Type-Options: nosniff`, `Referrer-Policy: same-origin`, `Permissions-Policy: camera=(self), microphone=(), geolocation=(), payment=(), usb=()`, `Cross-Origin-Opener-Policy: same-origin`, `X-Frame-Options: DENY` (legacy).
- `Cache-Control: no-store` for authenticated HTML pages and sensitive API responses; hashed static assets immutable; images `private, max-age=86400` with ETag.
- `X-Robots-Tag: noindex, nofollow` + `robots.txt` with `Disallow: /`.
- HSTS (`max-age=31536000; includeSubDomains`, no `preload` by default) set by nginx at TLS termination.
- Error pages in production without stack traces; logs never contain passwords, tokens, TOTP codes, cookies or image contents. Auth events (success/failure, setup, password/TOTP change, reset) are logged to stdout with time, client IP and event.

### 5.7 Further Hardening

- XSS: Svelte auto-escaping, no `{@html}` with user data, strict CSP, no SVG upload, filenames never from user input.
- Uploads: Auth + origin check, size limit per file and request, magic-byte check, `sharp` re-encode (removes polyglots/metadata, limits dimensions/pixels), random filenames, no user-controlled path components, delivery only via auth route with `nosniff`.
- SQL injection: exclusively parameterized Drizzle queries; dynamic sorting only via whitelist enum.
- Open redirects: `next`/`redirectTo` only relative internal paths (`/…`, not `//…`).
- Dependencies: lean dependency list, `npm ci` in build, lockfile in repo; `npm audit`/Dependabot optionally as developer check.
- **Data at rest:** SQLite and photos are stored unencrypted under `/config` (file permissions 99:100, directories 0700/files 0600). Encryption with a key on the same NAS provides little benefit; protection comes from host/NAS access control and encrypted/offsite backups. This is clearly stated in `docs/SECURITY.md`.
- No secrets in image or repo; `.env` is ignored, `.env.example` contains only placeholders.

---

## 6. Deployment & Operation (Unraid)

### Container & Compose

- `Dockerfile`: Multi-stage (deps → build → runtime), production dependencies pruned, `tini` + `gosu`, entrypoint script, `EXPOSE 3000`, `VOLUME /config`, `HEALTHCHECK` against `http://127.0.0.1:3000/api/health`.
- `compose.yaml` (draft):

```yaml
services:
  rack-track:
    build: .
    image: rack-track:local
    container_name: rack-track
    restart: unless-stopped
    ports:
      - "${RACK_TRACK_BIND_IP:-0.0.0.0}:${RACK_TRACK_PORT:-3000}:3000"
    volumes:
      - /mnt/user/appdata/rack-track:/config
    environment:
      PUID: "99"
      PGID: "100"
      UMASK: "022"
      TZ: "${TZ:-Europe/Berlin}"
      PUBLIC_ORIGIN: "${PUBLIC_ORIGIN}"
      TRUSTED_PROXIES: "${TRUSTED_PROXIES}"
      CLIENT_IP_HEADER: "${CLIENT_IP_HEADER:-x-real-ip}"
    security_opt:
      - no-new-privileges:true
```

- `.env.example` with documented placeholders (`PUBLIC_ORIGIN=https://rack.example.tld`, `TRUSTED_PROXIES=192.168.1.10/32`, `RACK_TRACK_BIND_IP=<Unraid LAN IP>`).
- Build/start by the operator: `docker compose up -d --build`; update: `git pull && docker compose up -d --build`.
- No GHCR, no image pipeline, no secrets in build context (`.dockerignore`).

### Unraid Workflow (docs `docs/DEPLOY_UNRAID.md`)

1. Clone repo on Unraid (e.g. `/mnt/user/docker/rack-track` or source folder of choice) and create `.env`.
2. nginx on separate LAN IP: include `deploy/nginx/rack-track.conf` + `cloudflare-real-ip.conf`, upstream to `<Unraid IP>:3000`, use TLS certificate (e.g. Cloudflare Origin Certificate), set `PUBLIC_ORIGIN` accordingly.
3. `TRUSTED_PROXIES` = nginx LAN IP/32; make port 3000 reachable only for nginx (bind IP in `.env`, firewall/VLAN).
4. `docker compose up -d --build`; open container log, retrieve setup code; open `https://rack.example.tld/setup` and set up admin + TOTP + recovery codes.
5. Backup: `/mnt/user/appdata/rack-track` via Unraid `appdata.backup` (container stopped or consistent snapshot); additionally JSON/ZIP export in the app. Restore: stop container, copy appdata folder back, start. Setup token no longer exists after completion.
6. Auth reset: `docker compose exec rack-track rack-track-reset-auth` (exact syntax documented in README/docs).

---

## 7. Tests & Acceptance Criteria

### Automated Tests

- **Unit (Vitest):** Client IP resolution incl. spoofing cases (untrusted peer with `X-Real-IP`/`CF-Connecting-IP`/`XFF`, XFF chains, CIDR boundaries, IPv4-mapped IPv6, broken headers); rate limit windows; password hash/verify; TOTP (RFC test vectors, ±1 step, replay rejected); recovery codes (single-use, hash); session expiry/revoke; cycle check locations & items; barcode normalization/label URL parsing; CSV escaping + formula injection protection; search normalization; export manifest; image file cleanup.
- **Integration:** Setup → login (password + TOTP) → CRUD → photo upload (test PNG with EXIF/GPS → output without metadata, WebP, thumbnail) → scan lookup → export ZIP content → auth reset; each with temporary SQLite DB and temp `/config`.
- **E2E (Playwright):** Setup wizard, login incl. TOTP calculation, item lifecycle, photo upload, location tree, search/filter, export download, label print view, theme toggle, mobile viewports, logout/session invalidation; camera mocked in CI (photo fallback + manual input tested for real).
- **Container smoke test:** `docker build`, start with temp volume and PUID/PGID, health check, setup code in log, restart persistence, clean stop (WAL checkpoint).
- **Manual on real devices:** Camera scan Android Chrome + iOS Safari (live and photo fallback), PWA installation, camera permission, two-factor login, label printing on A4.

### Acceptance Criteria (Definition of Done)

1. Fresh container starts, setup code is in the log, no admin can be created without a token; after setup `/setup` is locked.
2. Login requires password **and** TOTP (or recovery code); failed attempts are rate-limited; sessions survive restart; logout/"Sign out everywhere" work.
3. Item with all fields, two location fields, status, category, parent, up to 8 photos + cover image can be created, edited, deleted; delete protection and cycle checks work.
4. Scanner finds items by barcode or label QR, offers "Create item" for unknown code; photo fallback and manual input work; labels print cleanly on A4.
5. Dashboard, search, filters, sorting and pagination work on mobile and desktop; UI is English, dark default + light toggle.
6. CSV (filtered), JSON (full) and ZIP (incl. photos) export correctly and without secrets.
7. App is installable as PWA, offline page appears without network, no inventory data in cache.
8. Direct HTTP access is redirected to `PUBLIC_ORIGIN`; forged client IP headers from untrusted peers are ignored; security headers/CSP are set.
9. Container runs with process as `99:100`, writes only under `/config`, passes health check and is startable via `docker compose up -d --build`.
10. README, `docs/DEPLOY_UNRAID.md`, `docs/SECURITY.md` and nginx example are complete and tested.

---

## 8. Project Structure & Implementation Order

```text
rack-track/
├─ src/
│  ├─ app.css, app.html, hooks.server.ts
│  ├─ lib/
│  │  ├─ server/      # db, auth, session, totp, rate-limit, proxy, images, export, labels, …
│  │  ├─ components/  # base UI, ItemForm, PhotoManager, Scanner, LocationTree, …
│  │  ├─ schemas/     # Zod schemas (shared client+server)
│  │  └─ utils/       # formatting, barcode normalization, constants
│  └─ routes/         # (auth), (app), api/*
├─ static/            # icons, manifest.webmanifest, robots.txt
├─ drizzle/           # SQL migrations
├─ scripts/           # reset-auth, update Cloudflare IP list if needed
├─ deploy/nginx/      # rack-track.conf, cloudflare-real-ip.conf
├─ docs/              # PLAN.md, DEPLOY_UNRAID.md, SECURITY.md
├─ tests/             # unit, integration, e2e
├─ Dockerfile, docker-entrypoint.sh, compose.yaml, .dockerignore, .env.example
├─ package.json, svelte.config.js, vite.config.ts, tsconfig.json, eslint/prettier
└─ README.md
```

**Order**

1. **Foundation:** SvelteKit scaffold (TS strict, Tailwind, lint/test), Dockerfile/entrypoint/compose, configuration validation, DB schema + migrations, health check.
2. **Security core:** Setup flow, password/TOTP/recovery, sessions, CSRF/origin, rate limits, trusted proxy resolver + Node wrapper, HTTPS enforcement, security headers, auth reset CLI, unit tests for these.
3. **Inventory:** Categories, locations (tree), item CRUD, hierarchy, delete rules, search/filter/sort/pagination, dashboard.
4. **Photos:** Upload pipeline, cover image, gallery, auth delivery, cleanup.
5. **Scanner & labels:** `/scan`, `/api/scan`, form scan, QR labels/print view, deep link `/i/[id]`.
6. **Export, settings, PWA & design:** CSV/JSON/ZIP, Settings, manifest/service worker/offline, theme, polish, responsive/a11y.
7. **Hardening & docs:** Integration/E2E tests, container smoke test, nginx configuration, README/Unraid/security docs, final review.

---

## 9. Deliberate Limits & Future Options

- **No offline inventory:** PWA is installable and shows a notice page offline; inventory data is never stored in the service worker cache.
- **No encryption at rest** beyond file permissions/host protection (see 5.7); encrypted backups are an operational responsibility.
- **No guaranteed live scan on every device:** iOS Safari support for `BarcodeDetector` is limited; ZXing fallback and photo capture cover this. Real device tests are mandatory.
- **SQLite** is ideal for one admin with a personal inventory; no horizontal scaling/multi-user concurrency.
- **Later conceivable:** Lending status, label designer, CSV import, passkeys/WebAuthn, additional users/roles, maintenance history, attachments, prices/warranty, location QR labels, optional GitHub Actions check (without image publishing).

## 10. Approval

This plan is the basis for implementation. Non-blocking details (exact library versions, color values, label dimensions in the grid, rate limit numbers) are finalized during development and documented in code. Larger deviations are coordinated beforehand.
