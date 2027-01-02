# Running RackTrack on Unraid

Target architecture:

```text
Internet → Cloudflare proxy → nginx (dedicated LAN IP, TLS) → RackTrack container on Unraid
```

RackTrack listens only on the LAN (host port 3000, reachable only from the nginx IP if possible). TLS terminates at nginx; the app trusts only the configured nginx IP and accepts forwarding headers only from there.

## 1. Prerequisites

- Unraid with Docker and Docker Compose (Compose Manager or `docker compose` in the terminal)
- nginx on its own LAN IP (dedicated host/VM/container with its own IP), TLS certificate for your domain (e.g. Cloudflare Origin Certificate with "Full (strict)")
- Domain via Cloudflare proxy (recommended) or direct port forwarding to nginx
- Git on Unraid (or download the repository as a ZIP); images are built locally – no GHCR/registry login required

## 2. Provisioning files on Unraid

```bash
mkdir -p /mnt/user/docker
cd /mnt/user/docker
git clone https://github.com/BenGhosti/rack-track.git
cd rack-track
cp .env.example .env
```

Adjust `.env`:

```dotenv
PUBLIC_ORIGIN=https://rack.example.com
TRUSTED_PROXIES=192.168.1.10/32        # LAN IP of your nginx
CLIENT_IP_HEADER=x-real-ip
RACK_TRACK_BIND_IP=192.168.1.50        # LAN IP of your Unraid host
RACK_TRACK_PORT=3000
RACK_TRACK_APPDATA=/mnt/user/appdata/rack-track
TZ=Europe/Berlin
# Optional in-app AI assistant (leave AI_API_URL empty to keep it disabled):
# AI_API_URL=https://generativelanguage.googleapis.com/v1beta/openai
# AI_MODEL=gemini-flash-lite-latest
# AI_API_KEY=your-api-key
```

Important:

- `PUBLIC_ORIGIN` must be exactly the public HTTPS URL (no path, no trailing slash).
- `TRUSTED_PROXIES` contains **only** the IP(s) of nginx (CIDR, multiple comma-separated). Do not add Cloudflare ranges when nginx is in front – the app trusts nginx, nginx trusts Cloudflare.
- Set `RACK_TRACK_BIND_IP` to the Unraid LAN IP (not `0.0.0.0`) so the port does not listen on all interfaces. Additionally, use a firewall/VLAN to allow access to port 3000 only from the nginx IP.
- The appdata directory is created automatically on first start and chowned to the container user `99:100`.

## 3. Configure nginx

Example files are located under `deploy/nginx/`:

- `cloudflare-real-ip.conf` → include in the `http {}` context (e.g. `/etc/nginx/conf.d/` or a snippet include). Restores the real client IP in `$remote_addr` for connections from Cloudflare IPs.
- `rack-track.conf` → server block for your domain; replace:
  - `rack.example.com` → your domain
  - certificate paths → your fullchain/key (e.g. Cloudflare Origin Certificate)
  - `http://192.168.1.50:3000` → Unraid LAN IP and port

```bash
sudo nginx -t && sudo systemctl reload nginx   # or reload the container/proxy
```

The example configuration:

- redirects HTTP (80) to HTTPS (443),
- sets HSTS,
- overwrites `X-Real-IP`, `X-Forwarded-For`, `CF-Connecting-IP` and `X-Forwarded-Proto` with the real values (clients cannot smuggle headers),
- allows uploads up to 40 MB and streams `/api/export` unbuffered,
- sets `Host $http_host` (must match `PUBLIC_ORIGIN`).

Cloudflare settings: Proxy (orange cloud) enabled, SSL/TLS mode **Full (strict)**. Occasionally compare the Cloudflare IP list in `cloudflare-real-ip.conf` with <https://www.cloudflare.com/ips/> (the app's trust list is unaffected because it trusts only nginx).

## 4. Build and start the container

```bash
docker compose up -d --build
docker compose logs --tail=40 rack-track
```

On first start, the setup token appears in the log (also at `/mnt/user/appdata/rack-track/setup-token`):

```text
============================================================
 RackTrack first-time setup required
 Setup Token: XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX
 Open https://rack.example.com/setup and enter this token.
============================================================
```

Then open `https://rack.example.com/setup` and complete setup in four steps:

1. Enter setup token
2. Admin username + password (min. 12 characters)
3. Scan TOTP QR with authenticator app and confirm code
4. Securely save 10 recovery codes and confirm

After completion, `/mnt/user/appdata/rack-track/setup-token` is deleted and `/setup` is locked. The first login is via username, password and TOTP.

> If the app is accessed directly via HTTP (e.g. `http://192.168.1.50:3000`), it redirects to `PUBLIC_ORIGIN`. Direct requests with the wrong host return `421`; without the HTTPS header from the trusted proxy `308`/`403`.

## 5. Enable MCP / API keys (optional)

1. Sign in to RackTrack as admin.
2. Open **Settings → MCP & API keys**.
3. Enter a key name (e.g. `Claude Desktop`) → **Generate key** → copy the key immediately (shown only once).
4. Add endpoint `https://rack.example.com/mcp` with `Authorization: Bearer rtk_…` to your MCP client.
5. If lost/misused, click **Revoke** in the settings – blocks access immediately.

Details, tool list (read + write) and client examples: [`MCP.md`](MCP.md). No additional nginx rules are required; `/mcp` runs through the existing proxy (POST, HTTPS, host check).

## 5b. Enable the in-app AI assistant (optional)

1. Add `AI_API_URL` (any OpenAI-compatible API base URL or full `/chat/completions` endpoint), optionally `AI_MODEL` and `AI_API_KEY`, to `.env`. Leave `AI_API_URL` empty to disable the feature. `compose.yaml` passes these variables into the container.
2. Recreate the container: `docker compose up -d`.
3. Sign in as admin → **Settings → AI assistant**. The card shows the configured endpoint/model (never the key). Switch the assistant on.
4. **AI Chat** now appears in the navigation. The chat page accepts text and up to 4 photos per message; the assistant uses the same MCP tools as `/mcp`. On your instruction it can attach the current message's photos to a new or existing item. Item deletion always requires an explicit **Confirm delete** click in the chat; direct tool execution is refused on the server.
5. To turn it off again, switch it off in Settings. Existing conversations/photos remain until deleted from the chat page.

Configuration examples, photo limits, privacy notes and troubleshooting: [`MCP.md`](MCP.md#7-in-app-ai-assistant-optional).

## 6. Updates

```bash
cd /mnt/user/docker/rack-track
git pull
docker compose up -d --build
docker compose logs --tail=30 rack-track
```

- Database migrations run automatically on startup. Before pending migrations, a consistent DB snapshot is saved to `/mnt/user/appdata/rack-track/backups/pre-migration-<timestamp>.sqlite` (the last 3 are retained).
- The container keeps `restart: unless-stopped`; after a restart, admins, sessions, API keys and data are preserved.

## 7. Backup & Restore

**Full backup (recommended):**

1. Stop the container: `docker compose stop rack-track` (or use Unraid `appdata.backup` with container stop).
2. Back up `/mnt/user/appdata/rack-track` completely (contains `db/racktrack.sqlite`, `uploads/`, `backups/`, possibly `setup-token`).
3. Start the container: `docker compose start rack-track`.

**Restore:** Stop the container, replace the appdata folder with the backup, start the container. Permissions are set to `99:100` on startup.

**Logical export in the app:** Settings → Export & Backup: JSON (all data without photos/secrets), ZIP (including all photos) and CSV. In the ZIP, photos are the stored WebP variants (max. 2560 px + thumbnail).

**Note:** Data is stored unencrypted under `/config` (file permissions only for `99:100`, directories 700/files 600). Protect backups accordingly (encrypted/offsite). API keys are stored only as SHA-256 hashes in the DB.

## 8. Auth reset (password, TOTP, recovery codes or API keys lost/compromised)

```bash
docker compose exec rack-track rack-track-reset-auth
docker compose logs --tail=30 rack-track
```

The command runs as `99:100` and removes:

- Admin account, TOTP secret, recovery codes, sessions, 2FA challenges, rate limits
- **all API keys** (MCP access is immediately dead)
- the setup token file

Preserved: items, locations, categories, photos and backup snapshots. Then open `/setup` in the browser; the new setup token is output in the container log on access (and after restart if needed). Run setup again.

## 9. Operations check & troubleshooting

| Symptom | Cause / Solution |
|---|---|
| Container does not start, log: `PUBLIC_ORIGIN is required` / `TRUSTED_PROXIES is required` | `.env` incomplete; run `docker compose up -d` again |
| Endless redirect or `308` to `PUBLIC_ORIGIN` | nginx does not send `X-Forwarded-Proto: https` or `TRUSTED_PROXIES` does not match the actual nginx source IP |
| `421 Misdirected Request` | `Host` header does not match `PUBLIC_ORIGIN` (check nginx `proxy_set_header Host $http_host;`) |
| `403 Invalid origin` on login/forms | `PUBLIC_ORIGIN` ≠ actual browser origin (scheme/host/port) |
| Browser shows "HTTPS required" / redirect | Direct access to `http://…:3000` – the app is intentionally usable only via HTTPS behind nginx |
| MCP `401 Unauthorized` | Key missing/wrong/revoked; generate a new key in Settings; header `Authorization: Bearer rtk_…` |
| MCP `403 Setup required` | Setup not completed yet |
| Healthcheck "unhealthy" | Port/host changed in container; healthcheck uses `PORT`/`HOST`; keep default `3000`/`0.0.0.0` |
| Photos rejected | Max. 12 MB per photo, max. 8 photos per item; JPEG/PNG/WebP/HEIC; no SVGs |
| AI assistant toggle disabled | `AI_API_URL` is not set or container was not restarted after editing `.env`; check `docker compose logs rack-track` |
| AI chat error from provider | Check `AI_API_URL`, `AI_MODEL` and `AI_API_KEY`; the UI shows safe provider error summaries, detailed status codes are logged as `ai.provider.*` |
| Chat photos rejected | Max. 6 MB per photo, max. 4 photos per message; JPEG/PNG/WebP/HEIC/AVIF |
| Backup after power outage | Stop and start the container; SQLite WAL is restored automatically on open; snapshots are created before migrations |

Healthcheck manually in the container:

```bash
docker compose exec rack-track node -e "fetch('http://127.0.0.1:3000/api/health').then(r=>r.text()).then(console.log)"
```

## 10. Network & security checklist

- [ ] `PUBLIC_ORIGIN` is HTTPS and matches the nginx domain.
- [ ] `TRUSTED_PROXIES` contains only the nginx LAN IP (/CIDR).
- [ ] Port 3000 is reachable only from the nginx IP (bind IP + firewall/VLAN).
- [ ] Cloudflare SSL/TLS = Full (strict), HSTS active in nginx.
- [ ] `/setup` is no longer reachable after setup; setup token file deleted.
- [ ] Recovery codes stored offline; TOTP set up on phone.
- [ ] Only as many API keys as necessary; revoke immediately if lost.
- [ ] If the AI assistant is used: provider URL uses HTTPS, API key is dedicated/rotatable, and the assistant is switched off when not needed.
- [ ] Appdata backup tested (restore once as a trial).
