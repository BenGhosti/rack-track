# RackTrack – Sicherheitskonzept

RackTrack enthält sensible Infrastruktur- und Bestandsinformationen. Dieses Dokument beschreibt die Schutzmaßnahmen, Trust-Boundaries und verbleibenden Risiken.

## 1. Trust-Boundaries & Netzwerk

```text
Browser/PWA ──HTTPS──▶ Cloudflare ──HTTPS──▶ nginx (eigene LAN-IP, TLS) ──HTTP──▶ RackTrack (Port 3000)
                                                                                  │
MCP-Client ──HTTPS (Bearer API-Key)───────────────────────────────────────────────┘
```

- **Produktion nur über HTTPS:** `PUBLIC_ORIGIN` muss `https://…` sein. Ein Request gilt nur dann als HTTPS, wenn die Socket-Peer-IP in `TRUSTED_PROXIES` liegt **und** `X-Forwarded-Proto: https` (von nginx gesetzt) vorliegt. Direkte HTTP-Aufrufe werden per `308` auf `PUBLIC_ORIGIN` umgeleitet (bei POST `403`). So werden Login-Daten und Kamera-Zugriff nie im Klartext übertragen.
- **Custom Server-Wrapper (`server.mjs`):** Nur der Wrapper akzeptiert Verbindungen. Er entfernt das interne Header-Feld `x-racktrack-peer` aus eingehenden Requests und setzt es auf die echte Socket-Peer-IP. Ohne diesen Wrapper (`process.env.RACKTRACK_SERVER_WRAPPER !== '1'`) verweigert die App in Produktion den Dienst. Damit kann die Peer-IP nicht per Header gefälscht werden, selbst wenn jemand versehentlich `build/handler.js` direkt exponiert.
- **Trusted Proxies:** `TRUSTED_PROXIES` ist in Produktion Pflicht. `X-Real-IP`, `CF-Connecting-IP` oder `X-Forwarded-For` werden **nur** ausgewertet, wenn die Socket-Peer-IP vertraut ist. Sonst gilt die Socket-IP; alle Header werden ignoriert. `X-Forwarded-For` wird von rechts nach links gelesen (erste nicht-vertraute IP). Ungültige Werte fallen auf die Peer-IP zurück; IPv4-gemapptes IPv6 wird normalisiert.
- **Host-Allowlist:** In Produktion wird nur der Host aus `PUBLIC_ORIGIN` akzeptiert (`421` sonst). nginx überschreibt `Host` mit `$http_host`. Request-Pfade, die mit `//` beginnen, werden im Hook mit `400` abgelehnt (Defense-in-Depth gegen die Enhanced-Form-Open-Redirect-Advisory in SvelteKit 2.x).
- **Cloudflare:** nginx stellt die echte Client-IP per `ngx_http_realip_module` nur für Verbindungen aus Cloudflare-Ranges wieder her und überschreibt `X-Real-IP`, `X-Forwarded-For` und `CF-Connecting-IP` mit `$remote_addr`. Ein direkter LAN-Client kann diese Header nicht durch nginx schmuggeln. Die App vertraut nur der nginx-IP, nicht Cloudflare – dadurch sind Änderungen der Cloudflare-IP-Ranges unkritisch für die App.
- **Netzwerk-Begrenzung:** Port 3000 nach Möglichkeit an die Unraid-LAN-IP binden und per Firewall/VLAN nur für nginx freigeben. Auch bei Fehlkonfiguration bleiben Login und HTTPS-Zwang als zweite Verteidigungslinie.
- **Healthcheck:** `/api/health` ist ausschließlich über Loopback erreichbar (Docker-Healthcheck) und liefert nur `{ "status": "ok" }`; über nginx ist der Endpunkt nicht erreichbar (`404`).

## 2. Authentifizierung & Konten

Es gibt genau **ein Admin-Konto** und keine Registrierung, keine Einladungen, keinen E-Mail-Reset.

| Baustein | Umsetzung |
|---|---|
| Setup | Einmal-Token (128 Bit, Gruppen von 4 Hex-Zeichen), gespeichert in `/config/setup-token` (Modus 0600) und im Container-Log; Rotation bei jedem Neustart, solange kein Admin existiert; nach Setup gelöscht; `/setup` und `/api/setup/*` danach gesperrt |
| Passwort | Argon2id (64 MiB, t=3, p=1, 32 Byte Output), min. 12 / max. 128 Zeichen; Dummy-Verify bei unbekanntem Benutzernamen gegen Timing-Enumeration |
| TOTP | RFC 6238, SHA-1, 6 Stellen, 30 s, ±1 Schritt Toleranz; Secret 160 Bit; **atomarer Replay-Schutz** (`UPDATE … WHERE totp_last_used_step IS NULL OR totp_last_used_step < ?`), inklusive des bei Setup bestätigten Schritts |
| Recovery-Codes | 10 Codes (`XXXX-XXXX-XXXX`, 60 Bit Entropie, Crockford Base32), Argon2id-Hashes, einmal verwendbar; Neuerzeugung nur nach Step-up (Passwort + TOTP) |
| 2FA-Challenge | Nach korrektem Passwort kurzlebiges Einmal-Token (5 min, HttpOnly-Cookie, DB-Hash), max. 5 Versuche, danach ungültig |
| Step-up in Settings | Passwort-/TOTP-Änderung, Recovery-Codes, TOTP-Reset und Benutzername-Änderung verlangen erneute Faktorprüfung; TOTP-Replay ist aktiv; Fehlversuche werden pro IP rate-limitiert (8/15 min) |
| Sessions | 256-Bit-Zufallstoken, in DB nur SHA-256-Hash; Cookie `__Host-racktrack_session` (HttpOnly, Secure, SameSite=Lax, Path=/, kein Domain) in Produktion; 30 Tage rollierend (Verlängerung max. 1×/Tag); Logout/Revoke sofort wirksam; Passwort-/TOTP-Änderung invalidiert alle anderen Sessions |
| Rate-Limits | Persistent in SQLite: Login 10/15 min, OTP 10/15 min, Setup 5/15 min, Step-up 8/15 min (jeweils mit 15-min-Sperre); zusätzlich Challenge-max. 5 Versuche; alte Zähler werden aufgeräumt |
| Auth-Reset | CLI `rack-track-reset-auth` (läuft als `99:100`) löscht Admin, TOTP, Recovery-Codes, Sessions, Challenges, Rate-Limits **und alle API-Keys**; Inventar bleibt erhalten; neuer Setup-Token wird beim nächsten `/setup`-Aufruf erzeugt/geloggt |
| Logging | Strukturierte JSON-Events (Zeit, Event, IP, ggf. Benutzername/Key-ID) nach stdout; niemals Passwörter, TOTP-Codes, Session-/Setup-Tokens, API-Keys oder Recovery-Codes |

Bekannte Einschränkung: TOTP-Codes werden pro Zeitstep global einmal akzeptiert. Nach Login oder Setup kann derselbe Code innerhalb desselben 30-s-Fensters nicht erneut für Login oder Step-up verwendet werden; der nächste Code (max. 30 s warten) oder ein Recovery-Code funktioniert.

## 3. CSRF, XSS & HTTP-Header

- **CSRF:** Alle zustandsändernden Requests mit Cookie-Authentifizierung benötigen einen `Origin`-Header, der exakt `PUBLIC_ORIGIN` entspricht (Fallback `Referer` nur wenn `Origin` fehlt). SvelteKit prüft zusätzlich standardmäßig die Origin bei Form Actions. `/mcp` nutzt keine Cookies, sondern ausschließlich Bearer-API-Keys, und ist daher von der Origin-Prüfung ausgenommen; alle anderen nicht-GET-Requests bleiben geschützt.
- **CSP (`svelte.config.js`, Hash-Modus):**
  - `default-src 'self'`, `script-src 'self'` + automatische Hashes der von SvelteKit gerenderten Skripte (**kein** `unsafe-inline`, **kein** `unsafe-eval`)
  - `style-src 'self' 'unsafe-inline'` – SvelteKit/Svelte setzen zur Laufzeit einzelne Inline-Styles (z. B. Fokus-/Scroll-Helfer); Skripte bleiben strikt hash-basiert
  - `font-src 'self' data:` – Fontsource bindet ein kleines Schrift-Subset als Data-URL ein; alle Fonts sind lokal gebündelt
  - `img-src 'self' data: blob:`, `media-src 'self' blob:`, `connect-src 'self'`, `worker-src 'self'`, `object-src 'none'`, `base-uri 'self'`, `form-action 'self'`, `frame-ancestors 'none'`
- **Weitere Header:** `X-Content-Type-Options: nosniff`, `Referrer-Policy: same-origin`, `Permissions-Policy: camera=(self), microphone=(), geolocation=(), payment=(), usb=()`, `Cross-Origin-Opener-Policy: same-origin`, `X-Frame-Options: DENY`, `X-Robots-Tag: noindex, nofollow`, `Cache-Control: no-store` für dynamische Antworten. HSTS setzt nginx an der TLS-Terminierung.
- **XSS:** Svelte-Auto-Escaping, kein `{@html}` mit Nutzerdaten, keine externen Skripte/CDNs, keine Inline-Event-Handler. Dateinamen werden nie aus Nutzereingaben gebildet; Uploads werden nur als `image/webp` mit `nosniff` ausgeliefert.
- **Offline/PWA:** Der Service Worker cached ausschließlich statische App-Assets, Icons und `/offline` – **keine** authentifizierten HTML-Seiten, JSON-Antworten, Bilder oder Inventardaten.

## 4. MCP-Server & API-Keys (Lese- und Schreibzugriff)

- **Endpoint:** `POST /mcp`, Streamable HTTP, zustandslos, offizielle MCP-SDK v2 (`@modelcontextprotocol/server` 2.5.x). Unterstützt MCP `2026-07-28` (modern, `server/discover`) und 2025er-Clients (`initialize`) aus derselben Implementierung. `GET`/`DELETE` liefern `405`.
- **Authentifizierung:** `Authorization: Bearer rtk_…`; 256 Bit Zufall, gespeichert nur als SHA-256-Hash. Vergleich erfolgt über den indizierten Hash-Lookup. Ungültige/fehlende Keys → `401` mit `WWW-Authenticate: Bearer realm="RackTrack MCP"`; keine OAuth-Metadaten, keine Cookies, keine Session.
- **Lebenszyklus:** Erzeugen und Widerrufen nur im Admin-Bereich (Session + CSRF). Max. 10 aktive Keys; vollständiger Key wird genau einmal angezeigt; `last_used_at`/`last_used_ip` werden bei Nutzung aktualisiert; Widerruf setzt `revoked_at` und wirkt sofort. Beim Auth-Reset werden alle Keys gelöscht. Erstellung/Widerruf und MCP-Schreibaktionen werden mit Key-ID/IP geloggt (ohne Key oder Inhalte).
- **Rechte:** Alle Keys haben Lesezugriff auf Inventar/Orte und Schreibzugriff auf Items und Locations. Nicht möglich: Admin-Einstellungen, Sessions, Passwort/TOTP, API-Key-Verwaltung, Kategorien anlegen/ändern, Foto-Uploads. damit ist der Schaden bei Key-Verlust auf Inventaränderungen begrenzt und über Widerruf + Backup beherrschbar.
- **Tool-Validierung:**
  - Argumente werden per Zod/JSON-Schema validiert (Längen, Enums, Typen).
  - `create_item`/`update_item` nutzen dieselben Server-Services wie die Web-UI: Kategorie-Existenz, Ortsauflösung (eindeutiger Name oder voller Pfad, keine Auto-Erstellung), Parent-Existenz, Zyklusprüfung, Längenlimits; Namen werden von Steuerzeichen bereinigt und müssen sichtbare Zeichen enthalten.
  - `delete_item` nutzt die bestehende Löschsperre (keine Komponenten) und entfernt Bilddateien; `create_location` prüft Parent-Existenz und Geschwister-Eindeutigkeit.
  - Fachliche Fehler kommen als Tool-Ergebnis mit `isError: true` zurück, nicht als Stacktrace.
- **Read-only vs. Write:** Schreib-Tools sind mit `readOnlyHint=false` annotiert, `delete_item` zusätzlich `destructiveHint=true`. Clients können Tool-Aufrufe vor Ausführung bestätigen lassen; RackTrack erzwingt keine clientseitige Bestätigung.
- **Kein Key-Scope:** Alle Keys sind Vollzugriff auf das Inventar (Lesen + Schreiben). Empfehlung: pro Client ein eigener Key, damit gezielter Widerruf möglich ist. Kein separates Rate-Limit pro Key (Keys sind 256 Bit zufällig; bei Missbrauch widerrufen).

## 5. Datei-Uploads & Bildauslieferung

- Upload nur authentifiziert als Admin; max. 12 MB pro Datei, max. 8 Fotos pro Item; Request-Body-Limit 40 MB (Adapter/SvelteKit, nginx `client_max_body_size 40m`).
- Prüfung per `sharp`: nur JPEG/PNG/WebP/HEIF/AVIF (SVG/GIF/ausführbare Inhalte abgelehnt), Pixel-Limit 40 MP, keine Animationen.
- Re-Encode zu WebP (max. 2048 px „full“ + 480 px Thumbnail, Qualität 82/76) entfernt Metadaten (EXIF inkl. GPS) und neutralisiert Polyglots. Dateinamen sind UUID-basiert; Pfadbildung nur aus DB-IDs/UUIDs, nie aus Nutzereingaben.
- Ablage unter `/config/uploads/items/<itemId>/<imageId>-full.webp` bzw. `-thumb.webp` mit Modus 0600/0700.
- Auslieferung ausschließlich über `/api/images/[id]?variant=thumb|full` nach Session-Prüfung; `Cache-Control: private, max-age=86400`, ETag, `Content-Type: image/webp`, `nosniff`. Kein statisches Serving von `/config`.
- Beim Löschen von Item/Bild werden DB-Eintrag und Dateien entfernt; verwaiste Dateien werden bei Item-Löschung mit aufgeräumt.

## 6. Datenbank, Export & Daten at rest

- Ausschließlich parametrisierte SQL-Statements (better-sqlite3); dynamische Sortierung nur über Whitelist; `LIKE`-Suche escaped `%`, `_` und `\`.
- SQLite mit `foreign_keys=ON`, `journal_mode=WAL`, `busy_timeout=5000`; Check Constraints für Status/Enums; Löschregeln überwiegend `RESTRICT` (Orte, Kategorien, Parents) und `CASCADE` nur für Bilder/Recovery-Codes/Sessions.
- **Dateirechte:** Container-Umgebung `UMASK=077`; Verzeichnisse unter `/config` werden auf `0700`, DB/WAL/SHM/Backups auf `0600` gesetzt (App + Entrypoint). Setup-Token 0600, Bilder 0600.
- **Exporte:** CSV (UTF-8 BOM, Semikolon) mit Schutz vor Formel-Injection (Zellen mit `= + - @ Tab CR` erhalten ein führendes `'`) und korrektem Quoting; JSON enthält keine Passwort-/TOTP-/Recovery-/Session-/API-Key-Daten; ZIP enthält JSON, CSV, Manifest und Fotos. Downloads nur mit gültiger Session, `Content-Disposition: attachment`, `Cache-Control: no-store`.
- **Daten at rest:** SQLite, Fotos und Backups sind **nicht** verschlüsselt. Der Schutz erfolgt über Host-/NAS-Zugriffskontrolle, Dateirechte (`99:100`, 0700/0600) und verschlüsselte/offsite Backups. Eine App-eigene Verschlüsselung mit Schlüssel auf demselben NAS bringt nur begrenzten Zusatznutzen und ist bewusst nicht Teil des MVP.
- **Backups:** Unraid `appdata.backup` bei gestopptem Container oder manueller Stopp + Kopie von `/mnt/user/appdata/rack-track`; vor DB-Migrationen automatischer Snapshot unter `/config/backups/` (max. 3). Unverschlüsselte Backups entsprechend schützen.
- **Logs:** Auth-Events, Setup, Sessions, Step-up, API-Key-Erstellung/-Widerruf und MCP-Mutationen werden als JSON nach stdout geschrieben. Keine Secrets, keine Notizinhalte, keine Suchanfragen.

## 7. Abhängigkeiten & Lieferkette

- Gepflegte Hauptabhängigkeiten: SvelteKit 2.70, Svelte 5, Vite 7, TypeScript 5.9, Zod 4.6, better-sqlite3 13, sharp 0.35, @node-rs/argon2 2.2, otpauth 9.6, @zxing/browser 0.2, jsqr 1.4 (QR-Foto-Fallback), fflate 0.8 (ZIP-Stream ohne transitive Glob-Abhängigkeiten), @modelcontextprotocol/server 2.5, qrcode, lucide/svelte, Fontsource (lokal gebündelt).
- `package-lock.json` ist eingecheckt; im Docker-Build wird `npm ci` verwendet. `allowScripts` ist auf `better-sqlite3` und `esbuild` beschränkt (npm-11-Feature); alle anderen Install-Skripte bleiben gesperrt.
- Keine Laufzeit-CDNs, Analytics oder Telemetrie. Scan- und QR-Erkennung laufen vollständig im Browser; ZXing wird lazy aus dem eigenen Bundle geladen.
- `npm audit`-Ergebnis und weitere Prüfungen: siehe [`AUDIT.md`](AUDIT.md).

## 8. Verbleibende Risiken & Empfehlungen

1. **Ein Admin-Konto:** Kein Vier-Augen-Prinzip, keine Rollen. Kompromittierung des Admin-Logins = Vollzugriff. TOTP + starkes Passwort + geschützte Recovery-Codes sind entscheidend.
2. **API-Keys haben Schreibrechte:** Ein geleakter Key erlaubt Inventaränderungen und -löschungen (keine Admin-Funktionen). Keys geheim halten, pro Client trennen, bei Verdacht sofort widerrufen; Backups ermöglichen Wiederherstellung.
3. **Keine Verschlüsselung at rest:** Schutz hängt von NAS-/Host-Sicherheit und Backup-Hygiene ab.
4. **Step-up TOTP-Replay:** Erfordert ggf. Warten auf den nächsten 30-s-Code nach einem Login, bevor 2FA-Einstellungen geändert werden können (Sicherheits-/Komfortabwägung).
5. **Browser-Kamera:** Live-Scan hängt von Browser-Unterstützung ab (`BarcodeDetector` bzw. ZXing-Fallback); Foto-Fallback und manuelle Eingabe stehen immer zur Verfügung. Reale Tests auf Android/iOS stehen aus.
6. **Docker/Container:** Der Container-Build wurde in der Entwicklungsumgebung ohne Docker getestet (statische Prüfung + Produktions-Smoke-Test von `server.mjs`); vor Produktivstart einmal auf Unraid bauen und Healthcheck/Logs prüfen.
7. **MCP-Protokoll:** Der Endpunkt wird über die offizielle SDK v2 betrieben; moderne (2026-07-28) und 2025er-Clients sind getestet. Ältere Clients, die zwingend `initialize` mit Session-ID erwarten, werden bewusst nicht unterstützt (zustandsloser Betrieb).

## 9. Melden / Reagieren auf Vorfälle

- Verdächtige Aktivität: Container-Logs (`docker compose logs rack-track`) auf `auth.*`, `mcp.auth.failed`, `mcp.apikey.*`, `mcp.item.*` prüfen.
- Kompromittierung vermutet: Admin-Passwort und TOTP in den Settings ändern (invalidiert andere Sessions), alle API-Keys widerrufen, `rack-track-reset-auth` ausführen (löscht zusätzlich alle Sessions/Keys), Appdata aus sauberem Backup wiederherstellen, nginx-/Cloudflare-Logs prüfen.
