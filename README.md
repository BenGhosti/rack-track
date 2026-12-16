# RackTrack

Self-hosted hardware inventory for Unraid – simple, secure, mobile-friendly. Know what you own, where it is in use, and where it is stored.

- **Ein Container:** SvelteKit + Node 24, SQLite, Fotos unter `/config` – kein separater DB-Container.
- **Sicher:** Ein Admin-Konto, Passwort (Argon2id) + TOTP + Recovery-Codes, HTTPS-Zwang, Trusted-Proxy-Auswertung, strikte CSP, sichere Uploads.
- **Praxisnah:** Inventar mit zwei Ortsfeldern (Einsatz-/Lagerort) und optionalem Ortsbaum, Komponenten-Hierarchie, Suche/Filter, Fotos mit Titelbild, Barcode-/QR-Scanner mit Foto-Fallback, QR-Etiketten zum Drucken, Export als CSV/JSON/ZIP, installierbare PWA, Dark/Light-Theme.
- **MCP inklusive:** Eingebauter MCP-Server (`/mcp`) mit **Lese- und Schreibzugriff** auf Inventar und Orte, freigeschaltet über API-Keys im Admin-Konto (erzeugen, einmal anzeigen, widerrufen). Details: [`docs/MCP.md`](docs/MCP.md).
- **Sprache:** Oberfläche auf Englisch; Dokumentation auf Deutsch.

## Dokumentation

| Datei | Inhalt |
|---|---|
| [`docs/MCP.md`](docs/MCP.md) | MCP-Server, API-Key-Verwaltung, Tools, Client-Konfiguration, curl-Beispiele, Sicherheit |
| [`docs/DEPLOY_UNRAID.md`](docs/DEPLOY_UNRAID.md) | Schritt-für-Schritt-Deployment auf Unraid inkl. nginx, Cloudflare, Backup, Updates, Auth-Reset |
| [`docs/SECURITY.md`](docs/SECURITY.md) | Sicherheitsarchitektur, Trusted Proxies, Header/CSP, Uploads, MCP, Datenschutzgrenzen |
| [`docs/AUDIT.md`](docs/AUDIT.md) | Internes Sicherheits- & Qualitätsaudit mit Testergebnissen und bekannten Grenzen |
| [`docs/PLAN.md`](docs/PLAN.md) | Ursprünglicher MVP-Plan (Entscheidungen, Datenmodell, Abnahmekriterien) |
| [`deploy/nginx/`](deploy/nginx/) | nginx-Beispielkonfiguration + Cloudflare-Real-IP-Liste |

## Schnellstart (Entwicklung)

Voraussetzungen: Node.js 24 (npm 11), optional Docker für den Container-Betrieb.

```bash
npm install
npm run dev          # http://localhost:5173 (HTTP nur im Dev-Modus)
```

Beim ersten Start steht der Setup-Token im Terminal und unter `data/setup-token`. Danach `/setup` öffnen und Admin + TOTP + Recovery-Codes einrichten.

Nützliche Befehle:

```bash
npm run check        # svelte-kit sync + svelte-check (TypeScript/Svelte)
npm test             # Unit- & Integrationstests (Vitest)
npm run test:e2e     # Playwright-End-to-End-Test (Chromium wird benötigt)
npm run build        # Produktions-Build nach build/
npm start            # Produktionsserver (benötigt NODE_ENV, PUBLIC_ORIGIN, TRUSTED_PROXIES)
npm run smoke:prod   # Produktions-Smoke-Test gegen server.mjs inkl. Setup, Login, MCP, Export
```

### Lokale Demo mit Demodaten (nur Windows/Linux-Entwicklung)

Für UI-Tests ohne Docker/nginx gibt es einen lokalen Demo-Modus mit echtem HTTP auf `localhost`:

```bash
RackTrack-Demo.cmd            # Windows: doppelklicken
python scripts/demo_server.py  # plattformübergreifend, --port 3000 --no-open
```

Beim ersten Start werden 14 Demo-Gegenstände, 10 Orte, Fotos, Komponenten, Barcodes und ein Admin-Konto angelegt (`demo-data/`, nicht in Git). Login-Daten und TOTP-Secret stehen in `demo-data/demo-login.txt` / `demo-login.json`; den aktuellen TOTP-Code liefert `python scripts/demo_totp.py`. Der Demo-Modus lauscht nur auf `127.0.0.1` und ist **nicht** für den Produktivbetrieb gedacht. `demo-data/` löschen setzt die Demo zurück.

## Produktionsbetrieb (Unraid)

Kurzfassung – Details in [`docs/DEPLOY_UNRAID.md`](docs/DEPLOY_UNRAID.md):

1. Repo auf Unraid klonen, `.env` aus `.env.example` anlegen (`PUBLIC_ORIGIN`, `TRUSTED_PROXIES` = nginx-LAN-IP, `RACK_TRACK_BIND_IP` = Unraid-LAN-IP).
2. nginx auf eigener LAN-IP mit `deploy/nginx/rack-track.conf` + `cloudflare-real-ip.conf` einrichten; nur nginx darf Port 3000 erreichen.
3. `docker compose up -d --build`
4. Setup-Token aus `docker compose logs rack-track` holen, `https://<domain>/setup` öffnen und Admin + TOTP einrichten.
5. Backup: `/mnt/user/appdata/rack-track` (→ `/config`) über Unraid `appdata.backup` bzw. bei gestopptem Container sichern; zusätzlich JSON/ZIP-Export in der App.

Der Container läuft standardmäßig mit `PUID=99`, `PGID=100`, `UMASK=077`; der Node-Prozess läuft unprivilegiert als `99:100`, Daten liegen ausschließlich unter `/config` (`db/racktrack.sqlite`, `uploads/`, `backups/`, `setup-token`).

## Konfiguration (Produktion)

| Variable | Pflicht | Beschreibung |
|---|---|---|
| `PUBLIC_ORIGIN` | ja | Öffentliche URL, z. B. `https://rack.example.com` (HTTPS-Zwang) |
| `TRUSTED_PROXIES` | ja | Komma-getrennte IPs/CIDRs der vertrauenswürdigen Proxys (nginx-LAN-IP/32) |
| `CLIENT_IP_HEADER` | nein | `x-real-ip` (Default), `cf-connecting-ip` oder `x-forwarded-for`; nur von Trusted Proxies ausgewertet |
| `DATA_DIR` | nein | Standard `/config` im Container |
| `PORT` / `HOST` | nein | Standard `3000` / `0.0.0.0` (nur intern im Docker-Netz/Portmapping) |
| `PUID` / `PGID` / `UMASK` | nein | Unraid-Standard `99` / `100` / `077` |
| `TZ` | nein | Zeitzone für Logs/Container, z. B. `Europe/Berlin` |

Im Container werden `BODY_SIZE_LIMIT=40M` (Foto-Uploads) und `NODE_ENV=production` gesetzt. Der Server darf in Produktion **nur** über `node server.mjs` (Docker-CMD) gestartet werden; der Wrapper erzwingt die echte Socket-Peer-IP und verhindert Header-Spoofing.

## API-Keys & MCP

- Im Admin-Bereich unter **Settings → MCP & API keys** lassen sich bis zu 10 aktive Keys erzeugen und sofort widerrufen. Der volle Key (`rtk_…`) wird nur einmal angezeigt; gespeichert wird nur sein SHA-256-Hash.
- Der MCP-Endpunkt ist `https://<domain>/mcp` (Streamable HTTP, zustandslos, MCP `2026-07-28` und 2025er-Clients) und akzeptiert `Authorization: Bearer rtk_…`.
- **Rechte:** Inventar und Orte lesen **und schreiben** (`search_items`, `get_item`, `find_by_code`, `get_inventory_overview`, `list_locations`, `create_item`, `update_item`, `delete_item`, `create_location`). Keine Admin-/Key-/Session-/Kategorieverwaltung, kein Foto-Upload.
- Vollständige Doku mit Client-Beispielen: [`docs/MCP.md`](docs/MCP.md).

## Sicherheit auf einen Blick

- Ein Admin, keine Registrierung; Setup nur mit Einmal-Token (Log + `/config/setup-token`, wird nach Setup gelöscht).
- Argon2id-Passwort-Hashes, TOTP (RFC 6238, ±1 Schritt, atomarer Replay-Schutz inkl. Setup-Code), 10 einmalige Recovery-Codes (Argon2id-Hashes).
- Opake Session-Tokens (nur SHA-256-Hash in DB), `__Host-`-Cookie, `HttpOnly`, `Secure`, `SameSite=Lax`, 30 Tage rollierend.
- Login-, OTP-, Setup- und Step-up-Aktionen sind persistent rate-limitiert (SQLite).
- `/mcp` nutzt ausschließlich Bearer-API-Keys (keine Cookies, kein CSRF-Risiko); Keys werden beim Auth-Reset mitgelöscht.
- HTTPS-Zwang + Host-Allowlist + Trusted-Proxy-Auswertung; direkte HTTP-Aufrufe werden auf `PUBLIC_ORIGIN` umgeleitet.
- CSP mit Hash-basierten Skripten (kein `unsafe-inline`/`unsafe-eval` für Skripte); Style-Inline ist für SvelteKit-Runtime-Helfer erlaubt, Fonts erlauben gebündelte `data:`-Subsets.
- Uploads: max. 12 MB/Foto, max. 8 Fotos/Item, Format-/Pixel-Prüfung, Re-Encode via `sharp` zu WebP (entfernt EXIF/GPS), Zufallsdateinamen, Auslieferung nur authentifiziert.
- Keine externen Requests/CDNs/Telemetrie zur Laufzeit. Details und Grenzen: [`docs/SECURITY.md`](docs/SECURITY.md).

## Auth-Reset (Passwort/TOTP/API-Keys vergessen oder kompromittiert)

```bash
docker compose exec rack-track rack-track-reset-auth
docker compose logs --tail=30 rack-track   # neuer Setup-Token
```

Der Befehl entfernt Admin-Konto, TOTP, Recovery-Codes, Sessions, Rate-Limits und **alle API-Keys**; Inventar, Orte, Kategorien und Fotos bleiben erhalten. Danach `/setup` erneut durchlaufen. (In der Demo: `DATA_DIR=demo-data node scripts/reset-auth.mjs` und Demo-Server neu starten.)

## Projektstruktur (Auszug)

```
src/
  hooks.server.ts          Auth-Gating, HTTPS/Host/CSRF, Security-Header, Theme-Injection
  lib/server/              DB-Migrationen, Auth, API-Keys, MCP, Items, Orte, Bilder, Export, Proxy, Config
  lib/components/          ItemForm, ScannerPanel, StatusBadge, ItemThumb, …
  routes/
    (auth)/                /setup, /login, /login/otp
    (app)/                 Dashboard, /items, /locations, /scan, /labels/print, /settings
    api/                   /api/setup/*, /api/scan, /api/images/[id], /api/export, /api/health
    mcp/                   MCP Streamable-HTTP-Endpunkt (POST)
server.mjs                 Produktions-Wrapper (Socket-Peer-IP, Shutdown)
Dockerfile, docker-entrypoint.sh, compose.yaml, .env.example
deploy/nginx/              nginx-Konfiguration + Cloudflare-Real-IP
scripts/                   reset-auth, Demo-Seed/Server/TOTP, Smoke-Test
tests/                     unit/, integration/, e2e/
docs/                      MCP, DEPLOY_UNRAID, SECURITY, AUDIT, PLAN
```

## Lizenz / Nutzung

Privates Projekt für den eigenen Gebrauch. Keine Gewährleistung; vor Produktivnutzung eigenes Backup-Konzept und die Hinweise in [`docs/AUDIT.md`](docs/AUDIT.md) beachten.
