# RackTrack – Internes Sicherheits- & Qualitätsaudit

**Datum:** 17. Dezember 2026  
**Gegenstand:** RackTrack MVP inkl. MCP-Server und API-Key-Verwaltung (Lese- und Schreibzugriff)  
**Methode:** Statische Code-Review (inkl. unabhängigem Zweit-Review), automatisierte Unit-/Integrations-/E2E-Tests, Produktions-Smoke-Test gegen `server.mjs`, Abhängigkeitsprüfung (`npm audit`), manuelle UI-Prüfung im lokalen Demo-Betrieb.

---

## 1. Ergebnis auf einen Blick

| Prüfbereich | Ergebnis |
|---|---|
| TypeScript/Svelte-Prüfung (`npm run check`) | **0 Fehler, 0 Warnungen** |
| Unit-/Integrationstests (Vitest) | **45 Tests in 8 Dateien bestanden** |
| End-to-End-Test (Playwright/Chromium) | **bestanden** (kompletter Workflow inkl. Setup, Inventar, Fotos, Scan, Labels, Settings, API-Key/MCP, Logout/Login, Mobile-Navigation) |
| Produktions-Smoke-Test (`server.mjs` + simulierte nginx-Header) | **17 Checks bestanden** |
| Produktionsabhängigkeiten (`npm audit --omit=dev`) | **0 Schwachstellen** |
| Entwicklungsabhängigkeiten (`npm audit`) | 6 Findings (Dev-Tooling, siehe Abschnitt 5) – **nicht im Produktions-Image** |
| Unabhängiges Review | 6 konkrete Findings (2× Medium, 1× Medium Dateirechte, 1× Low TOTP, 1× Low MCP-Validierung, 1× Low Docker-Healthcheck) – **alle behoben** |

**Fazit:** Keine kritischen oder hohen Schwachstellen im Anwendungscode gefunden. Die Kernmechanismen (Login/2FA, Sessions, Trusted-Proxy-/HTTPS-Prüfung, CSRF, Upload-Pipeline, MCP-Authentifizierung und Schreib-Tools) sind solide umgesetzt. Die im Review gefundenen Lücken wurden vor Abschluss behoben und mit Tests abgesichert. Verbleibende Risiken betreffen die bewusst einfache Architektur (ein Admin, kein Verschlüsselung-at-rest, Docker-Build nicht lokal ausführbar) und das Dev-Tooling.

---

## 2. Review-Findings und Behebung

| # | Schwere | Finding | Behebung | Status |
|---|---|---|---|---|
| 1 | Medium | **API-Keys überlebten Auth-Reset:** `scripts/reset-auth.mjs` löschte Admin/Sessions, aber nicht `api_keys`. Alte MCP-Keys wären nach erneutem Setup wieder voll gültig gewesen. | `reset-auth.mjs` löscht jetzt zusätzlich `api_keys`; Meldung/Doku angepasst („API keys removed“). | **Behoben** |
| 2 | Medium | **Step-up in Settings ohne Limit/Replay-Schutz:** Passwort-/TOTP-Bestätigungen für Passwort-, Recovery-, TOTP- und Benutzernamenänderung waren nicht rate-limitiert; TOTP-Replay war dort deaktiviert. | Neues Rate-Limit `stepup` (8 Fehlversuche / 15 min, 15 min Sperre) für alle Step-up-Aktionen inkl. `changeUsername`, `verifySensitive`, `confirmTotpReset`. TOTP-Replay ist für Step-up aktiv; verständliche Meldung bei wiederverwendetem Code. | **Behoben** |
| 3 | Medium | **Zu offene Dateirechte:** Container-Umgebung `umask 022` und vorbestehende Verzeichnisse konnten `/config`, SQLite/WAL und Backups für andere lokale Benutzer lesbar machen (0700/0600 war nur teilweise wirksam). | `UMASK=077` als Default in Dockerfile/Compose/Entrypoint; Entrypoint setzt `chmod 700` auf Datenverzeichnisse; `ensureDataDirs()` chmoddet bestehende Verzeichnisse; `openDatabase()` setzt DB/WAL/SHM auf `0600`; Pre-Migration-Backups `0600`. | **Behoben** |
| 4 | Low | **TOTP-Replay nicht vollständig:** (a) Prüfung+Update war nicht atomar (Race), (b) Setup-Bestätigungscode wurde nicht als verbraucht markiert, (c) Step-up erlaubte Replay. | (a) Atomarer `UPDATE … WHERE totp_last_used_step IS NULL OR totp_last_used_step < ?` mit `changes === 1`-Prüfung; (b) Setup speichert den bestätigten Zeitschritt als `totp_last_used_step`; (c) Step-up nutzt standardmäßig Replay-Schutz; `applyPendingTotp` speichert den neuen Schritt. Tests angepasst/erweitert. | **Behoben** |
| 5 | Low | **MCP konnte unsichtbaren Item-Namen speichern:** Name aus reinen Steuerzeichen passierte Zod (`trim().min(1)`), wurde danach zu `""` bereinigt. | `create_item`/`update_item` bereinigen den Namen vor der Prüfung und lehnen leere Namen mit `isError` ab. | **Behoben** |
| 6 | Low | **Docker-Healthcheck ignorierte `PORT`/`HOST`:** Bei abweichender Konfiguration wäre der Container dauerhaft „unhealthy“. | Healthcheck liest `PORT`/`HOST` aus der Umgebung (Loopback-Fallback bei `0.0.0.0`/`::`). | **Behoben** |

Zusätzlich im Review geprüfte und ohne Befund bewertete Bereiche: Session-/Challenge-Handling, Dummy-Passwort-Hash, `__Host-`-Cookie, Proxy-IP-Auflösung inkl. Spoofing-Fällen, HTTPS-Zwang, Host-Allowlist, CSRF-Origin-Prüfung, Wrapper-Peer-Header, MCP-Bearer-Auth und Key-Hashing, SQL-Parametrisierung/LIKE-Escaping, CSV-Formel-Injection-Schutz, Upload-Validierung/Re-Encoding, Pfadbildung, CSP/XSS-Sinks.

---

## 3. Weitere während der Umsetzung gefundene und behobene Punkte

| Punkt | Beschreibung | Behebung |
|---|---|---|
| ZIP-Abhängigkeit mit Advisory | `archiver@8` zog über `readdir-glob` ein verwundbares `minimatch` ein (`npm audit --omit=dev`: 3 moderate Findings; in unserer Nutzung nur `archive.file`, kein Glob, dennoch unnötiges Risiko). | ZIP-Streaming auf `fflate` umgestellt (Zero-Dependency, wird auch im Test zum Entpacken genutzt); `archiver` und `@types/archiver` entfernt. Produktions-Audit danach **0 Schwachstellen**. |
| QR-Foto-Fallback | In Chromium/ZXing schlugen bestimmte QR-Muster (abhängig vom Item-ID-Inhalt/Maske) trotz gültigem QR-Code fehl; außerdem konnte ein laufender Kamera-Start mit der Foto-Verarbeitung kollidieren. | `jsqr` als QR-Decoder vor ZXing ergänzt, mehrere Vorverarbeitungsvarianten (weißes Padding, Binärisierung, Nearest-Neighbor-Upscaling), Kamera-Start per Generation-Counter abbrechbar; reproduzierbarer Fehlerfall getestet. |
| OTP-Formularvalidierung | `pattern="[0-9]{6}"` in Svelte-Templates wurde als Ausdruck `[0-9]` + `6` gerendert → Browser lehnte gültige 6-stellige Codes ab. | Attribute auf `pattern={'[0-9]{6}'}` umgestellt (Login-OTP, Settings). |
| Ortsauswahl unvollständig | In `/items/new`, `/items/[id]/edit` und den Filtern der Inventarliste wurden nur Wurzelorte statt aller Baumknoten angeboten (gleicher Bug wie zuvor in `getItemOptions`). | Alle Stellen auf `buildLocationPaths` (flache Pfadliste) umgestellt; Tests decken volle Pfade ab. |
| CSP-Praxis | SvelteKit/Svelte setzt zur Laufzeit einzelne Inline-Styles; Fontsource bettet ein kleines Font-Subset als `data:`-URL ein. Strikte `style-src 'self'`/`font-src 'self'` blockierten dies in der Konsole. | `style-src 'self' 'unsafe-inline'`, `font-src 'self' data:`; Skripte bleiben strikt hash-basiert (`script-src 'self' 'sha256-…'`, kein `unsafe-inline`/`unsafe-eval`). Prod-Smoke-Test prüft dies. |
| Zod-Upgrade | MCP-SDK v2 benötigt Zod 4 (Standard JSON Schema); App nutzte Zod 3. | Upgrade auf Zod 4.6.7; Validierung angepasst (`error` statt `errorMap`); alle Tests grün. |
| Demo-Seed-Pfade | Zwei Demo-Items hatten falsche Lagerort-Pfade (`Box 2` statt `Boxes / Box 2`). | Seed korrigiert; Demo-Daten neu erzeugt. |

---

## 4. Funktionale Prüfung (Auszug)

Der Playwright-E2E-Test durchläuft als Einzelworkflow u. a.:

1. Erststart: `/` → `/setup`, Token aus `/config`-Äquivalent, Admin-Konto, TOTP-QR/Secret, Bestätigung, 10 Recovery-Codes, Session, `/setup` danach gesperrt.
2. Theme-Umschalter inkl. Cookie-Persistenz über Reload.
3. Ortsbaum: Home, Rack 1, Shelf B, Office anlegen; Umbenennen; Löschschutz (Home mit Unterorten → Fehlermeldung).
4. Item mit Foto, zwei Ortsfeldern, Seriennummer, Barcode, Notizen anlegen; zweites Foto hochladen; Titelbild wechseln; Bild wurde im Browser tatsächlich geladen.
5. Komponente „RAM 32GB DDR4“ mit vorbelegtem Parent anlegen; Parent-Ansicht zeigt Komponente; Edit-Form bietet weder Selbst- noch Kind als Parent an.
6. Suche (inkl. Parent-Treffer für Komponenten), Seriennummernsuche, Ortsfilter (Unterorte), Leerzustand, CSV-Download mit BOM/Spalten/Schutz.
7. QR-Label-Druckansicht inkl. Offset (23 leere Zellen, Label in letzter Zelle).
8. Scanner: manueller Barcode-Lookup (Navigation zum Item), unbekannter Code → „Create item with this barcode“ mit Prefill, Foto-Fallback mit generiertem QR-Code (Erfolg auch für das zuvor problematische QR-Muster).
9. Settings: Kategorie anlegen, Recovery-Codes per Step-up neu erzeugen, **API-Key erzeugen → Key nur einmal sichtbar, MCP `tools/list` mit Bearer-Key (200), MCP ohne Key (401), Reload zeigt Key nicht mehr, Revoke → Key verschwindet, MCP sofort 401**, Export-Links vorhanden.
10. Logout, geschützter Redirect mit `next`, Login mit Passwort + falschem TOTP (400) + gültigem TOTP (nächster Zeitschritt), Rückkehr zu `/items`.
11. Mobile-Viewport: Bottom-Navigation sichtbar, Sidebar ausgeblendet, Navigation funktioniert; Manifest und Offline-Seite vorhanden.

Der Produktions-Smoke-Test prüft zusätzlich das Verhalten hinter dem nginx-Proxy (Trusted-Proxy-Header, HTTPS-Zwang, Host-Allowlist, CSRF, MCP-Auth + Schreib-Tools via HTTP, Session-Revoke, direkte Client-Spoofing-Versuche, Loopback-Healthcheck, sauberes Herunterfahren).

Der MCP-Integrationstest prüft beide Protokoll-Generationen:
- **2025er-Stateless-Weg:** `initialize` → `tools/list` → `tools/call` (Lesen + Anlegen/Ändern/Löschen von Items und Locations, Fehlerfälle, Komponentenschutz, Zyklusabwehr), Antworten als JSON oder SSE.
- **Moderner 2026-07-28-Weg:** offizieller `@modelcontextprotocol/client` mit `versionNegotiation: { mode: 'auto' }` → `server/discover`, Era `modern`, `tools/list`, `tools/call`.

---

## 5. Abhängigkeiten & `npm audit`

**Produktionsabhängigkeiten (`npm audit --omit=dev`):**

```text
found 0 vulnerabilities
```

**Gesamter Baum inkl. Dev-Abhängigkeiten (`npm audit`):** 6 Findings (2 low, 1 moderate, 1 high, 2 critical) – alle im Dev-Tooling:

| Paket | Betrifft | Risikobewertung |
|---|---|---|
| `@sveltejs/kit` 2.70.4 (+ `adapter-node`, `cookie`) | Advisories zu Enhanced-Form-Open-Redirect, Prerender-Cache-Control-XSS, Remote-Functions-Form-DoS, `query.batch` | Kein Update innerhalb 2.x verfügbar (Fix in SvelteKit 3.5.3 = Breaking Major). **Risiko bewertet:** Remote Functions/`query.batch` werden nicht verwendet; einzige prerenderte Seite ist `/offline` ohne Nutzereingaben; Pfade mit `//` werden im Hook mit 400 abgelehnt (Workaround für das Open-Redirect-Advisory); `use:enhance` wird nur auf Login/OTP mit serverseitig validierten Redirect-Zielen (`safeRedirect`) genutzt. Upgrade auf SvelteKit 3 als Folgeschritt einplanen. |
| `vitest` 3.2.7 (`tinypool`, `@vitest/mocker`) | Prototype-Pollution/RCE-Gadgets und Path-Traversal in Test-Runnern | Reine Entwicklungs-/CI-Werkzeuge, **nicht im Produktions-Image** (`npm prune --omit=dev` im Dockerfile; Runtime enthält kein Vitest). Werden nur mit eigenem, vertrauenswürdigem Testcode ausgeführt. Upgrade auf Vitest 5 (zusammen mit Vite-8-Migration) als Folgeschritt. |

**Bewertung:** Für das ausgelieferte Produktionsartefakt sind keine bekannten Schwachstellen in Abhängigkeiten offen. Die Dev-Tooling-Findings sind dokumentiert und durch die gewählte Nutzung bzw. Container-Trennung abgemildert; ein Major-Upgrade-Pfad (SvelteKit 3, Vite 8, Vitest 5) ist empfohlen, wurde aber wegen des Breaking-Change-Umfangs nicht mehr kurz vor Abschluss durchgeführt.

---

## 6. Abweichungen vom ursprünglichen Plan (`docs/PLAN.md`)

1. **SQLite-Zugriff:** Statt Drizzle ORM wird `better-sqlite3` direkt mit versionierten SQL-Migrationen und Parametern verwendet (weniger Abhängigkeiten/Codegen, vollständig getestet). Tabellenstruktur und Regeln entsprechen dem Plan; Migration 2 ergänzt `api_keys`.
2. **Sicherheits-Header/CSP:** `style-src 'unsafe-inline'` und `font-src 'self' data:` sind erforderlich (SvelteKit-Runtime-Styles, Fontsource-Inline-Subset); Skripte bleiben hash-basiert ohne `unsafe-inline`/`unsafe-eval`.
3. **MCP & API-Keys (nachträgliche Erweiterung):** Eingebauter MCP-Server mit **Lese- und Schreibrechten** auf Items/Orte, API-Key-Verwaltung im Admin-Bereich, Doku `docs/MCP.md`. Umsetzung mit offiziellem MCP-SDK v2 (`@modelcontextprotocol/server` 2.5.0), kompatibel mit MCP `2026-07-28` und 2025er-Clients (zustandslos).
4. **Auth-Reset:** Statt Passwort in-place zurückzusetzen löscht `rack-track-reset-auth` Admin, TOTP, Recovery-Codes, Sessions, Rate-Limits und API-Keys; Inventar bleibt erhalten; Setup wird erneut durchlaufen (neuer Setup-Token via Log/`/setup`).
5. **ZIP-Export:** `fflate` statt `archiver` (Zero-Dependency, Produktions-Audit sauber).
6. **QR-Foto-Fallback:** `jsqr` zusätzlich zu ZXing (Robustheit für bestimmte QR-Muster).
7. **Demo-Werkzeuge:** `RackTrack-Demo.cmd`, `scripts/demo_server.py`, `scripts/seed-demo.mjs`, `scripts/demo_totp.py` für lokale UI-Tests mit Demodaten; nicht für den Produktivbetrieb gedacht (`demo-data/` ist ignoriert).

---

## 7. Bekannte Grenzen & Restrisiken

- **Docker-Build nicht lokal ausgeführt:** In der Entwicklungsumgebung stand kein Docker-Daemon zur Verfügung. `Dockerfile`, `docker-entrypoint.sh` und `compose.yaml` wurden statisch geprüft; der Produktionsserver (`server.mjs` + Build) wurde nativ unter Windows mit simulierten Proxy-Headern getestet. **Vor Produktivstart auf Unraid:** `docker compose up -d --build`, Healthcheck und Logs prüfen; `npm ci` im Container muss die nativen Module für Linux installieren (Build-Tools sind im Deps-Stage installiert).
- **Echte Geräte:** Kamera-Live-Scan und PWA-Installation wurden nicht auf realen Android-/iOS-Geräten getestet; Chromium headless deckte Kamera-Fehlerfall, manuelle Eingabe und QR-Foto-Fallback ab. Reale Gerätetests stehen aus.
- **Keine Verschlüsselung at rest:** SQLite/Fotos/Backups sind nur über Dateirechte/Host-Zugriff geschützt. Backups verschlüsselt/offsite lagern.
- **Ein Admin, API-Keys mit Vollzugriff aufs Inventar:** Kein Rollen-/Scope-Modell; geleakte Keys erlauben Inventaränderungen (keine Admin-Funktionen). Pro Client eigener Key, sofort widerrufen bei Verdacht.
- **TOTP-Komfort:** Strenger Replay-Schutz kann nach Login/Setup erfordern, auf den nächsten 30-s-Code zu warten, bevor Step-up-Aktionen genutzt werden.
- **Dev-Tooling-Advisories:** Siehe Abschnitt 5; Major-Upgrades von SvelteKit/Vitest mittelfristig einplanen.
- **Persistente Rate-Limits:** SQLite-basiert; bei sehr großen Angriffswellen von vielen IPs wächst die Tabelle kurzzeitig (Aufräumjob entfernt alte Einträge; zusätzlich nginx/Cloudflare-Rate-Limiting empfohlen).

---

## 8. Empfohlene nächste Schritte

1. Container auf Unraid bauen, Healthcheck/Logs prüfen, Setup mit echtem TOTP durchführen.
2. HTTPS-Pfad über Cloudflare → nginx testen (Redirects, Header, HSTS, großer ZIP-Export).
3. MCP-Client (Claude/VS Code/Cursor) mit einem frisch erzeugten Key anbinden und Schreib-Tools in einer Testkopie verifizieren; Key anschließend bei Bedarf rotieren.
4. Backup- und Restore-Probe mit gestopptem Container durchführen.
5. Mittelfristig Upgrade auf SvelteKit 3 / Vite 8 / Vitest 5 sowie Kamera-Tests auf realen Mobilgeräten.
