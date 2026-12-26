# RackTrack – Internal Security & Quality Audit

**Date:** December 17, 2026  
**Scope:** RackTrack MVP incl. MCP server and API key management (read and write access)  
**Method:** Static code review (incl. independent second review), automated unit/integration/E2E tests, production smoke test against `server.mjs`, dependency audit (`npm audit`), manual UI review in local demo mode.

---

## 1. Results at a Glance

| Area | Result |
|---|---|
| TypeScript/Svelte check (`npm run check`) | **0 errors, 0 warnings** |
| Unit/integration tests (Vitest) | **45 tests in 8 files passed** |
| End-to-end test (Playwright/Chromium) | **passed** (complete workflow incl. setup, inventory, photos, scan, labels, settings, API key/MCP, logout/login, mobile navigation) |
| Production smoke test (`server.mjs` + simulated nginx headers) | **17 checks passed** |
| Production dependencies (`npm audit --omit=dev`) | **0 vulnerabilities** |
| Development dependencies (`npm audit`) | 6 findings (dev tooling, see Section 5) – **not in the production image** |
| Independent review | 6 concrete findings (2× medium, 1× medium file permissions, 1× low TOTP, 1× low MCP validation, 1× low Docker healthcheck) – **all fixed** |

**Conclusion:** No critical or high vulnerabilities were found in the application code. The core mechanisms (login/2FA, sessions, trusted proxy/HTTPS checks, CSRF, upload pipeline, MCP authentication and write tools) are solidly implemented. The gaps found during review were fixed before completion and covered by tests. Remaining risks relate to the deliberately simple architecture (one admin, no encryption at rest, Docker build not executable locally) and the dev tooling.

---

## 2. Review Findings and Remediation

| # | Severity | Finding | Remediation | Status |
|---|---|---|---|---|
| 1 | Medium | **API keys survived auth reset:** `scripts/reset-auth.mjs` deleted admin/sessions but not `api_keys`. Old MCP keys would have been fully valid again after a new setup. | `reset-auth.mjs` now also deletes `api_keys`; message/docs updated ("API keys removed"). | **Fixed** |
| 2 | Medium | **Step-up in settings without limit/replay protection:** Password/TOTP confirmations for password, recovery, TOTP, and username changes were not rate-limited; TOTP replay was disabled there. | New rate limit `stepup` (8 failed attempts / 15 min, 15 min lockout) for all step-up actions incl. `changeUsername`, `verifySensitive`, `confirmTotpReset`. TOTP replay protection is active for step-up; clear message when a code is reused. | **Fixed** |
| 3 | Medium | **File permissions too permissive:** Container environment `umask 022` and pre-existing directories could make `/config`, SQLite/WAL, and backups readable by other local users (0700/0600 was only partially effective). | `UMASK=077` as default in Dockerfile/Compose/entrypoint; entrypoint applies `chmod 700` to data directories; `ensureDataDirs()` chmods existing directories; `openDatabase()` sets DB/WAL/SHM to `0600`; pre-migration backups `0600`. | **Fixed** |
| 4 | Low | **TOTP replay not fully addressed:** (a) check+update was not atomic (race), (b) setup confirmation code was not marked as used, (c) step-up allowed replay. | (a) Atomic `UPDATE … WHERE totp_last_used_step IS NULL OR totp_last_used_step < ?` with `changes === 1` check; (b) setup stores the confirmed time step as `totp_last_used_step`; (c) step-up enables replay protection by default; `applyPendingTotp` stores the new step. Tests adjusted/extended. | **Fixed** |
| 5 | Low | **MCP could save invisible item names:** A name consisting only of control characters passed Zod (`trim().min(1)`) and was then sanitized to `""`. | `create_item`/`update_item` sanitize the name before validation and reject empty names with `isError`. | **Fixed** |
| 6 | Low | **Docker healthcheck ignored `PORT`/`HOST`:** With a different configuration, the container would remain permanently "unhealthy". | Healthcheck reads `PORT`/`HOST` from the environment (loopback fallback for `0.0.0.0`/`::`). | **Fixed** |

Areas also reviewed during the audit and assessed without findings: session/challenge handling, dummy password hash, `__Host-` cookie, proxy IP resolution incl. spoofing cases, HTTPS enforcement, host allowlist, CSRF origin check, wrapper peer header, MCP bearer auth and key hashing, SQL parameterization/LIKE escaping, CSV formula injection protection, upload validation/re-encoding, path construction, CSP/XSS sinks.

---

## 3. Additional Issues Found and Fixed During Implementation

| Issue | Description | Fix |
|---|---|---|
| ZIP dependency with advisory | `archiver@8` pulled in a vulnerable `minimatch` via `readdir-glob` (`npm audit --omit=dev`: 3 moderate findings; in our usage only `archive.file`, no glob, but still an unnecessary risk). | ZIP streaming switched to `fflate` (zero-dependency, also used in tests for unpacking); `archiver` and `@types/archiver` removed. Production audit afterwards **0 vulnerabilities**. |
| QR photo fallback | In Chromium/ZXing, certain QR patterns (depending on item ID content/mask) failed despite a valid QR code; additionally, an in-progress camera start could collide with photo processing. | `jsqr` added as QR decoder before ZXing, several preprocessing variants (white padding, binarization, nearest-neighbor upscaling), camera start cancellable via generation counter; reproducible failure case tested. |
| OTP form validation | `pattern="[0-9]{6}"` in Svelte templates was rendered as the expression `[0-9]` + `6` → the browser rejected valid 6-digit codes. | Attributes switched to `pattern={'[0-9]{6}'}` (login OTP, settings). |
| Location selection incomplete | In `/items/new`, `/items/[id]/edit`, and the inventory list filters, only root locations were offered instead of all tree nodes (same bug as previously in `getItemOptions`). | All places switched to `buildLocationPaths` (flat path list); tests cover full paths. |
| CSP practice | SvelteKit/Svelte sets individual inline styles at runtime; Fontsource embeds a small font subset as a `data:` URL. Strict `style-src 'self'`/`font-src 'self'` blocked these in the console. | `style-src 'self' 'unsafe-inline'`, `font-src 'self' data:`; scripts remain strictly hash-based (`script-src 'self' 'sha256-…'`, no `unsafe-inline`/`unsafe-eval`). Prod smoke test verifies this. |
| Zod upgrade | MCP SDK v2 requires Zod 4 (standard JSON Schema); the app used Zod 3. | Upgrade to Zod 4.6.7; validation adjusted (`error` instead of `errorMap`); all tests green. |
| Demo seed paths | Two demo items had wrong storage location paths (`Box 2` instead of `Boxes / Box 2`). | Seed corrected; demo data regenerated. |

---

## 4. Functional Testing (Excerpt)

The Playwright E2E test runs as a single workflow and covers, among others:

1. First start: `/` → `/setup`, token from the `/config` equivalent, admin account, TOTP QR/secret, confirmation, 10 recovery codes, session, `/setup` locked afterwards.
2. Theme toggle incl. cookie persistence across reloads.
3. Location tree: create Home, Rack 1, Shelf B, Office; rename; delete protection (Home with sub-locations → error message).
4. Create item with photo, two location fields, serial number, barcode, notes; upload second photo; change title image; image was actually loaded in the browser.
5. Create "RAM 32GB DDR4" component with prefilled parent; parent view shows the component; edit form offers neither itself nor its children as parent.
6. Search (incl. parent hits for components), serial number search, location filter (sub-locations), empty state, CSV download with BOM/columns/protection.
7. QR label print view incl. offset (23 empty cells, label in the last cell).
8. Scanner: manual barcode lookup (navigation to item), unknown code → "Create item with this barcode" with prefill, photo fallback with generated QR code (success also for the previously problematic QR pattern).
9. Settings: create category, regenerate recovery codes via step-up, **generate API key → key visible only once, MCP `tools/list` with bearer key (200), MCP without key (401), reload no longer shows the key, revoke → key disappears, MCP immediately 401**, export links present.
10. Logout, protected redirect with `next`, login with password + wrong TOTP (400) + valid TOTP (next time step), return to `/items`.
11. Mobile viewport: bottom navigation visible, sidebar hidden, navigation works; manifest and offline page present.

The production smoke test additionally checks behavior behind the nginx proxy (trusted proxy headers, HTTPS enforcement, host allowlist, CSRF, MCP auth + write tools via HTTP, session revoke, direct client spoofing attempts, loopback healthcheck, clean shutdown).

The MCP integration test checks both protocol generations:
- **2025 stateless path:** `initialize` → `tools/list` → `tools/call` (reading + creating/updating/deleting items and locations, error cases, component protection, cycle prevention), responses as JSON or SSE.
- **Modern 2026-07-28 path:** official `@modelcontextprotocol/client` with `versionNegotiation: { mode: 'auto' }` → `server/discover`, era `modern`, `tools/list`, `tools/call`.

---

## 5. Dependencies & `npm audit`

**Production dependencies (`npm audit --omit=dev`):**

```text
found 0 vulnerabilities
```

**Full tree incl. dev dependencies (`npm audit`):** 6 findings (2 low, 1 moderate, 1 high, 2 critical) – all in dev tooling:

| Package | Affects | Risk assessment |
|---|---|---|
| `@sveltejs/kit` 2.70.4 (+ `adapter-node`, `cookie`) | Advisories on enhanced form open redirect, prerender cache-control XSS, remote functions form DoS, `query.batch` | No update available within 2.x (fix in SvelteKit 3.5.3 = breaking major). **Risk assessed:** Remote Functions/`query.batch` are not used; the only prerendered page is `/offline` without user input; paths with `//` are rejected with 400 in the hook (workaround for the open redirect advisory); `use:enhance` is only used on login/OTP with server-validated redirect targets (`safeRedirect`). Plan upgrade to SvelteKit 3 as a follow-up step. |
| `vitest` 3.2.7 (`tinypool`, `@vitest/mocker`) | Prototype pollution/RCE gadgets and path traversal in test runners | Pure development/CI tooling, **not in the production image** (`npm prune --omit=dev` in Dockerfile; runtime contains no Vitest). Only executed with our own trusted test code. Upgrade to Vitest 5 (together with Vite 8 migration) as a follow-up step. |

**Assessment:** For the shipped production artifact, no known dependency vulnerabilities are open. The dev tooling findings are documented and mitigated by the chosen usage or container separation; a major upgrade path (SvelteKit 3, Vite 8, Vitest 5) is recommended but was not carried out shortly before completion due to the scope of breaking changes.

---

## 6. Deviations from the Original Plan (`docs/PLAN.md`)

1. **SQLite access:** Instead of Drizzle ORM, `better-sqlite3` is used directly with versioned SQL migrations and parameters (fewer dependencies/codegen, fully tested). Table structure and rules match the plan; migration 2 adds `api_keys`.
2. **Security headers/CSP:** `style-src 'unsafe-inline'` and `font-src 'self' data:` are required (SvelteKit runtime styles, Fontsource inline subset); scripts remain hash-based without `unsafe-inline`/`unsafe-eval`.
3. **MCP & API keys (later extension):** Built-in MCP server with **read and write access** to items/locations, API key management in the admin area, docs `docs/MCP.md`. Implemented with official MCP SDK v2 (`@modelcontextprotocol/server` 2.5.0), compatible with MCP `2026-07-28` and 2025 clients (stateless).
4. **Auth reset:** Instead of resetting the password in place, `rack-track-reset-auth` deletes admin, TOTP, recovery codes, sessions, rate limits, and API keys; inventory is preserved; setup is run again (new setup token via log/`/setup`).
5. **ZIP export:** `fflate` instead of `archiver` (zero-dependency, production audit clean).
6. **QR photo fallback:** `jsqr` in addition to ZXing (robustness for certain QR patterns).
7. **Demo tools:** `RackTrack-Demo.cmd`, `scripts/demo_server.py`, `scripts/seed-demo.mjs`, `scripts/demo_totp.py` for local UI tests with demo data; not intended for production use (`demo-data/` is ignored).

---

## 7. Known Limits & Residual Risks

- **Docker build not run locally:** No Docker daemon was available in the development environment. `Dockerfile`, `docker-entrypoint.sh`, and `compose.yaml` were statically reviewed; the production server (`server.mjs` + build) was tested natively on Windows with simulated proxy headers. **Before going live on Unraid:** run `docker compose up -d --build`, check healthcheck and logs; `npm ci` uses the prebuilt Linux binaries of the native modules (install scripts are disabled via `.npmrc`, so no compiler toolchain is needed in the deps stage).
- **Real devices:** Camera live scan and PWA installation were not tested on real Android/iOS devices; headless Chromium covered the camera error case, manual input, and QR photo fallback. Real-device tests are pending.
- **No encryption at rest:** SQLite/photos/backups are protected only via file permissions/host access. Store backups encrypted/offsite.
- **One admin, API keys with full inventory access:** No role/scope model; leaked keys allow inventory changes (no admin functions). Use a separate key per client, revoke immediately on suspicion.
- **TOTP convenience:** Strict replay protection may require waiting for the next 30-second code after login/setup before using step-up actions.
- **Dev tooling advisories:** See Section 5; plan major upgrades of SvelteKit/Vitest in the medium term.
- **Persistent rate limits:** SQLite-based; with very large attack waves from many IPs the table grows temporarily (cleanup job removes old entries; nginx/Cloudflare rate limiting is additionally recommended).

---

## 8. Recommended Next Steps

1. Build the container on Unraid, check healthcheck/logs, run setup with a real TOTP.
2. Test the HTTPS path via Cloudflare → nginx (redirects, headers, HSTS, large ZIP export).
3. Connect an MCP client (Claude/VS Code/Cursor) with a freshly generated key and verify the write tools on a test copy; rotate the key afterwards if needed.
4. Perform a backup and restore drill with the container stopped.
5. In the medium term, upgrade to SvelteKit 3 / Vite 8 / Vitest 5 and run camera tests on real mobile devices.

---

## 9. Addendum – December 26, 2026 (Public Release Preparation)

- **English-only documentation:** `README.md` and all files under `docs/` were translated to English; the application UI, code comments, scripts and tests were already English. German umlauts remain only in unit-test fixtures that verify Unicode search normalization and in demo item names where they are legitimate product/data values.
- **Public-release private-data audit:** Working tree and complete Git history were scanned for the real domain, proxy/LAN IPs, API keys, hardware serial numbers, local filesystem paths, author e-mail, private keys and `.env` files. **No private data was found in tracked files or history.** `.env`, `deploy/local/`, `demo-data/`, `shots/`, local test output and `node_modules/` remain untracked/ignored. Git commits use the public GitHub noreply identity.
- **Screenshots:** All README screenshots were rendered from the synthetic local demo dataset using Playwright/Chromium (`dashboard-dark`, `inventory`, `item-detail`, `qr-labels`, `locations`, `mcp-settings`, `dashboard-light`, `mobile-dashboard`). No live/production inventory data was used. PNGs carry no EXIF/XMP/ICC metadata and contain no private strings.
- **Supply-chain hardening:** Added `.npmrc` with `ignore-scripts=true`; native modules (`better-sqlite3`, `sharp`, `@node-rs/argon2`) and `esbuild` use bundled prebuilt platform binaries. Verified `npm install` / `npm ci --ignore-scripts` and the production build work without compiling from source. The Docker dependency stage now copies `.npmrc` and no longer installs Python/make/g++.
- **UI fix:** Custom component classes in `src/app.css` moved into `@layer components` so Tailwind utility classes correctly override them. This fixes the mobile "Add" button being visible on desktop and the icon overlapping placeholder text in icon-prefixed inputs; screenshots were regenerated afterwards.
- **Final verification after these changes:** `svelte-check` 0 errors/0 warnings; **45 Vitest tests passed** (8 files); production build successful; **17-check production smoke test passed**; **Playwright E2E workflow passed**; `npm audit --omit=dev` reports **0 vulnerabilities** (dev-only advisories unchanged: 6 findings, see Section 5).
