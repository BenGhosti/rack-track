# RackTrack auf Unraid betreiben

Zielbild:

```text
Internet → Cloudflare-Proxy → nginx (eigene LAN-IP, TLS) → RackTrack-Container auf Unraid
```

RackTrack lauscht nur im LAN (Host-Port 3000, möglichst nur für die nginx-IP erreichbar). TLS endet am nginx; die App vertraut ausschließlich der konfigurierten nginx-IP und akzeptiert Weiterleitungsheader nur von dort.

## 1. Voraussetzungen

- Unraid mit Docker und Docker Compose (Compose Manager oder `docker compose` im Terminal)
- nginx auf eigener LAN-IP (eigener Host/VM/Container mit eigener IP), TLS-Zertifikat für deine Domain (z. B. Cloudflare Origin Certificate bei „Full (strict)“)
- Domain über Cloudflare-Proxy (empfohlen) oder direkte Portfreigabe auf nginx
- Git auf Unraid (oder Repository als ZIP herunterladen); Images werden lokal gebaut – kein GHCR/Registry-Login nötig

## 2. Dateien auf Unraid bereitstellen

```bash
mkdir -p /mnt/user/docker
cd /mnt/user/docker
git clone https://github.com/BenGhosti/rack-track.git
cd rack-track
cp .env.example .env
```

`.env` anpassen:

```dotenv
PUBLIC_ORIGIN=https://rack.example.com
TRUSTED_PROXIES=192.168.1.10/32        # LAN-IP deines nginx
CLIENT_IP_HEADER=x-real-ip
RACK_TRACK_BIND_IP=192.168.1.50        # LAN-IP deines Unraid-Hosts
RACK_TRACK_PORT=3000
RACK_TRACK_APPDATA=/mnt/user/appdata/rack-track
TZ=Europe/Berlin
```

Wichtig:

- `PUBLIC_ORIGIN` muss exakt die öffentliche HTTPS-URL sein (ohne Pfad, ohne Slash am Ende).
- `TRUSTED_PROXIES` enthält **nur** die IP(s) des nginx (CIDR, mehrere kommagetrennt). Keine Cloudflare-Ranges eintragen, wenn nginx davorsteht – die App vertraut nginx, nginx vertraut Cloudflare.
- `RACK_TRACK_BIND_IP` auf die Unraid-LAN-IP setzen (nicht `0.0.0.0`), damit der Port nicht auf allen Interfaces lauscht. Zusätzlich per Firewall/VLAN den Zugriff auf Port 3000 nur für die nginx-IP erlauben.
- Das Appdata-Verzeichnis wird beim ersten Start automatisch angelegt und dem Container-Benutzer `99:100` übergeben.

## 3. nginx konfigurieren

Beispieldateien liegen unter `deploy/nginx/`:

- `cloudflare-real-ip.conf` → im `http {}`-Kontext einbinden (z. B. `/etc/nginx/conf.d/` oder Snippet-Include). Stellt bei Verbindungen von Cloudflare-IPs die echte Client-IP in `$remote_addr` wieder her.
- `rack-track.conf` → Server-Block für deine Domain; darin ersetzen:
  - `rack.example.com` → deine Domain
  - Zertifikatspfade → dein Fullchain/Key (z. B. Cloudflare Origin Certificate)
  - `http://192.168.1.50:3000` → Unraid-LAN-IP und Port

```bash
sudo nginx -t && sudo systemctl reload nginx   # bzw. Container/Proxy neu laden
```

Die Beispielkonfiguration:

- leitet HTTP (80) auf HTTPS (443) um,
- setzt HSTS,
- überschreibt `X-Real-IP`, `X-Forwarded-For`, `CF-Connecting-IP` und `X-Forwarded-Proto` mit den echten Werten (Client kann keine Header schmuggeln),
- erlaubt Uploads bis 40 MB und streamt `/api/export` ungepuffert,
- setzt `Host $http_host` (muss zu `PUBLIC_ORIGIN` passen).

Cloudflare-Einstellungen: Proxy (orange Wolke) aktiv, SSL/TLS-Modus **Full (strict)**. Die Cloudflare-IP-Liste in `cloudflare-real-ip.conf` bei Gelegenheit mit <https://www.cloudflare.com/ips/> abgleichen (die App-Vertrauensliste bleibt davon unberührt, weil sie nur nginx vertraut).

## 4. Container bauen und starten

```bash
docker compose up -d --build
docker compose logs --tail=40 rack-track
```

Beim ersten Start erscheint im Log der Setup-Token (auch unter `/mnt/user/appdata/rack-track/setup-token`):

```text
============================================================
 RackTrack first-time setup required
 Setup Token: XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX
 Open https://rack.example.com/setup and enter this token.
============================================================
```

Danach `https://rack.example.com/setup` öffnen und in vier Schritten einrichten:

1. Setup-Token eingeben
2. Admin-Benutzername + Passwort (min. 12 Zeichen)
3. TOTP-QR mit Authenticator-App scannen und Code bestätigen
4. 10 Recovery-Codes sicher speichern und bestätigen

Nach Abschluss wird `/mnt/user/appdata/rack-track/setup-token` gelöscht und `/setup` ist gesperrt. Der erste Login erfolgt über Benutzername, Passwort und TOTP.

> Falls die App direkt per HTTP aufgerufen wird (z. B. `http://192.168.1.50:3000`), leitet sie auf `PUBLIC_ORIGIN` um. Direkte Aufrufe mit falschem Host liefern `421`, ohne HTTPS-Header vom Trusted Proxy `308`/`403`.

## 5. MCP / API-Keys freischalten (optional)

1. In RackTrack als Admin anmelden.
2. **Settings → MCP & API keys** öffnen.
3. Key-Namen vergeben (z. B. `Claude Desktop`) → **Generate key** → Key sofort kopieren (wird nur einmal angezeigt).
4. Endpoint `https://rack.example.com/mcp` mit `Authorization: Bearer rtk_…` im MCP-Client eintragen.
5. Bei Verlust/Missbrauch in den Settings **Revoke** klicken – sofortige Sperre.

Details, Tool-Liste (Lesen + Schreiben) und Client-Beispiele: [`MCP.md`](MCP.md). Es sind keine zusätzlichen nginx-Regeln nötig; `/mcp` läuft durch den bestehenden Proxy (POST, HTTPS, Host-Prüfung).

## 6. Updates

```bash
cd /mnt/user/docker/rack-track
git pull
docker compose up -d --build
docker compose logs --tail=30 rack-track
```

- Datenbank-Migrationen laufen beim Start automatisch. Vor ausstehenden Migrationen wird ein konsistenter DB-Snapshot unter `/mnt/user/appdata/rack-track/backups/pre-migration-<timestamp>.sqlite` abgelegt (die letzten 3 bleiben erhalten).
- Der Container bleibt bei `restart: unless-stopped`; nach dem Neustart bleiben Admin, Sessions, API-Keys und Daten erhalten.

## 7. Backup & Restore

**Vollbackup (empfohlen):**

1. Container stoppen: `docker compose stop rack-track` (oder Unraid `appdata.backup` mit Container-Stopp nutzen).
2. `/mnt/user/appdata/rack-track` komplett sichern (enthält `db/racktrack.sqlite`, `uploads/`, `backups/`, ggf. `setup-token`).
3. Container starten: `docker compose start rack-track`.

**Restore:** Container stoppen, Appdata-Ordner durch das Backup ersetzen, Container starten. Rechte werden beim Start auf `99:100` gesetzt.

**Logischer Export in der App:** Settings → Export & Backup: JSON (alle Daten ohne Fotos/Geheimnisse), ZIP (inkl. aller Fotos) und CSV. Fotos sind im ZIP der gespeicherten WebP-Varianten (max. 2048 px + Thumbnail) enthalten.

**Hinweis:** Daten liegen unverschlüsselt unter `/config` (Dateirechte nur für `99:100`, Verzeichnisse 700/Dateien 600). Backups entsprechend schützen (verschlüsselt/offsite). API-Keys liegen nur als SHA-256-Hash in der DB.

## 8. Auth-Reset (Passwort, TOTP, Recovery-Codes oder API-Keys verloren/kompromittiert)

```bash
docker compose exec rack-track rack-track-reset-auth
docker compose logs --tail=30 rack-track
```

Der Befehl läuft als `99:100` und entfernt:

- Admin-Konto, TOTP-Secret, Recovery-Codes, Sessions, 2FA-Challenges, Rate-Limits
- **alle API-Keys** (MCP-Zugriff sofort tot)
- die Setup-Token-Datei

Erhalten bleiben: Items, Orte, Kategorien, Fotos und Backup-Snapshots. Danach `/setup` im Browser öffnen; der neue Setup-Token wird beim Aufruf (und ggf. nach Neustart) im Container-Log ausgegeben. Setup erneut durchlaufen.

## 9. Betrieb prüfen & Fehlerbehebung

| Symptom | Ursache / Lösung |
|---|---|
| Container startet nicht, Log: `PUBLIC_ORIGIN is required` / `TRUSTED_PROXIES is required` | `.env` unvollständig; `docker compose up -d` neu ausführen |
| Endlos-Redirect oder `308` auf `PUBLIC_ORIGIN` | nginx sendet kein `X-Forwarded-Proto: https` oder `TRUSTED_PROXIES` passt nicht zur tatsächlichen nginx-Quell-IP |
| `421 Misdirected Request` | `Host`-Header passt nicht zu `PUBLIC_ORIGIN` (nginx `proxy_set_header Host $http_host;` prüfen) |
| `403 Invalid origin` bei Login/Formularen | `PUBLIC_ORIGIN` ≠ tatsächliche Browser-Origin (Schema/Host/Port) |
| Browser zeigt „Bitte HTTPS“ / Redirect | Direktaufruf `http://…:3000` – App ist absichtlich nur über HTTPS hinter nginx nutzbar |
| MCP `401 Unauthorized` | Key fehlt/falsch/widerrufen; neuen Key in Settings erzeugen; Header `Authorization: Bearer rtk_…` |
| MCP `403 Setup required` | Setup noch nicht abgeschlossen |
| Healthcheck „unhealthy“ | Port/Host in Container geändert; Healthcheck nutzt `PORT`/`HOST`; Standard `3000`/`0.0.0.0` belassen |
| Fotos werden abgelehnt | Max. 12 MB pro Foto, max. 8 Fotos pro Item; JPEG/PNG/WebP/HEIC; keine SVGs |
| Backup nach Stromausfall | Container stoppen und starten; SQLite-WAL wird beim Öffnen automatisch wiederhergestellt; vor Migrationen werden Snapshots angelegt |

Healthcheck manuell im Container:

```bash
docker compose exec rack-track node -e "fetch('http://127.0.0.1:3000/api/health').then(r=>r.text()).then(console.log)"
```

## 10. Netzwerk- & Sicherheitscheckliste

- [ ] `PUBLIC_ORIGIN` ist HTTPS und entspricht der nginx-Domain.
- [ ] `TRUSTED_PROXIES` enthält nur die nginx-LAN-IP(/CIDR).
- [ ] Port 3000 ist nur von der nginx-IP erreichbar (Bind-IP + Firewall/VLAN).
- [ ] Cloudflare SSL/TLS = Full (strict), HSTS im nginx aktiv.
- [ ] `/setup` ist nach der Einrichtung nicht mehr erreichbar; Setup-Token-Datei gelöscht.
- [ ] Recovery-Codes offline gespeichert; TOTP auf dem Handy eingerichtet.
- [ ] API-Keys nur so viele wie nötig; bei Verlust sofort widerrufen.
- [ ] Appdata-Backup getestet (Restore einmal probeweise).
