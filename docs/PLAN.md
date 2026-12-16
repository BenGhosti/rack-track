# RackTrack – MVP-Plan

**Status:** Umgesetzt – Abweichungen und Audit-Ergebnisse siehe [`AUDIT.md`](AUDIT.md)  
**Repo:** `BenGhosti/rack-track` (privat)  
**Ziel:** Selbst gehostete Hardware-Inventar-Webapp für einen einzelnen Admin, gebaut für Unraid, erreichbar über Cloudflare → nginx → App, als installierbare PWA auf Handy und Desktop.

---

## 1. Produktidee & Prinzipien

RackTrack beantwortet drei Fragen: **Was habe ich? Wo ist es im Einsatz? Wo wird es gelagert?**

- **Simpel:** Ein Admin, ein Container, keine Firma, kein Lagerverwaltungssystem. Keine Rollen, keine Ausleihworkflows, keine Custom-Status, keine Pflichtfelder ohne Mehrwert.
- **Sicher:** Alles hinter Login mit Passwort + TOTP, strikte Proxy-/Header-Prüfung, HTTPS-only, sichere Sessions, gehärtete Uploads, keine externen Requests/CDNs, keine offene Registrierung.
- **Cool & brauchbar:** Kamera-Barcode-Scanner mit Foto-Fallback, QR-Etiketten, Fotos mit Titelbild, Dashboard, dunkles/helles Design, installierbare PWA mit App-Shortcuts.
- **Self-hosted:** Ein Docker-Container, SQLite, Daten unter `/config`, Unraid-Standard `PUID=99`/`PGID=100`. Images baut der Betreiber selbst (`docker compose up -d --build`).

### Festgelegte Entscheidungen

| Thema | Entscheidung |
|---|---|
| Stack | SvelteKit + Svelte + TypeScript (strict), Node-Adapter, Tailwind CSS + eigene Design-Tokens |
| Datenbank | SQLite im App-Container, Drizzle ORM + `better-sqlite3`, Migrationen im Repo |
| Betrieb | Ein Container, Multi-Stage-`Dockerfile`, `compose.yaml` mit lokalem Build |
| Unraid | `/mnt/user/appdata/rack-track` → `/config`, `PUID=99`, `PGID=100`, `UMASK=022` |
| Benutzer | Genau ein Admin-Konto, keine Registrierung |
| Login | Benutzername + Passwort (Argon2id) + TOTP (Authenticator-App), 10 Recovery-Codes |
| Erststart | Einmal-Setup-Code aus Container-Log + `/config/setup-token` |
| UI-Sprache | Englisch (einfach, konsistent, keine i18n-Schicht) |
| Design | Dunkles Standard-Theme, Hell-Umschalter, eigener technischer Look, keine externen Fonts/CDNs |
| Startseite | Dashboard mit Kennzahlen, Suche, Schnellaktionen, zuletzt geänderten Gegenständen |
| Netzwerk | Internet → Cloudflare-Proxy → nginx (eigene LAN-IP, TLS) → RackTrack; App vertraut nur `TRUSTED_PROXIES` |
| Features MVP | Inventar, zwei Ortsfelder + optionaler Ortsbaum, einfache Gegenstands-Hierarchie, Suche/Filter, Fotos (mehrere + Titelbild), Barcode/QR-Scan, QR-Etiketten, Dashboard, Export CSV/JSON/ZIP mit Fotos, PWA, Dark/Light |
| Bewusst nicht im MVP | Mehrbenutzer/Rollen, Verleih, Custom-Status, Preis/Garantie, Dokument-Anhänge, Offline-Inventar, Etikettendesigner, Image-Registry/CI-Pipeline, Volltextsuch-Engine |

### UI-Begriffe (englisch)

| Konzept | UI-Label |
|---|---|
| Status | `In Use`, `Stored`, `Defective`, `Retired` |
| Orte | `Usage location` (Einsatzort), `Storage location` (Lagerort) |
| Hierarchie | `Installed in` (Übergeordneter Gegenstand), `Components` (Untergegenstände) |
| Kategorien (Startwerte) | Server, Networking, Storage, PC Components, Cables & Accessories, Peripherals, Other |

---

## 2. Architektur

```text
Handy / Desktop (Browser, PWA)
        │  HTTPS
        ▼
Cloudflare (Proxy, optional, laut Betreiber-Setup)
        │  HTTPS
        ▼
nginx  (eigene LAN-IP, TLS-Terminierung, Cloudflare Real-IP, X-Real-IP)
        │  HTTP im LAN, nur von nginx erreichbar
        ▼
RackTrack Container auf Unraid  (Host-Port 3000, z. B. an Unraid-LAN-IP gebunden)
  ├─ SvelteKit Node-Server + custom Entry-Wrapper (Socket-Peer-IP, Shutdown)
  ├─ SQLite  /config/db/racktrack.sqlite
  ├─ Fotos   /config/uploads/items/<itemId>/...
  └─ Setup   /config/setup-token (nur bis Setup abgeschlossen, danach gelöscht)
```

**Runtime**

- Node 24 LTS (Debian slim; exakte Version beim Scaffolding pinnen), Produktionsprozess läuft als `PUID:PGID` (99:100).
- Container-Entrypoint (root): Verzeichnisse unter `/config` anlegen, Besitzrechte korrigieren, dann per `gosu` zu `PUID:PGID` wechseln; `tini` als PID 1 für saubere Signale. Nur der Node-Prozess läuft unprivilegiert.
- `SIGTERM`: HTTP-Server schließen, SQLite-WAL checkpointen, sauber beenden.
- Keine ausgehenden Netzwerkverbindungen der App zur Laufzeit (keine Telemetrie, keine CDNs, keine Update-Checks, keine externen QR-/Font-Dienste).
- SQLite: `journal_mode=WAL`, `foreign_keys=ON`, `busy_timeout=5000`, `synchronous=NORMAL`.
- Migrationen laufen beim Start transaktional; vor ausstehenden Migrationen wird ein DB-Snapshot unter `/config/backups/pre-migration-<timestamp>.sqlite` abgelegt (die letzten 3 behalten).

**Vorgeschlagene Kernbibliotheken** (Versionen beim Scaffolding auf aktuelle Stables pinnen, Lockfile committen):

- `drizzle-orm`, `drizzle-kit`, `better-sqlite3`, `zod`
- `@node-rs/argon2` (Argon2id), `otpauth` (TOTP), `qrcode` (QR für TOTP & Etiketten)
- `sharp` (Bild neu kodieren, Metadaten entfernen, Thumbnails)
- `@zxing/browser` (Scanner-Fallback, lazy geladen), `archiver` oder gleichwertig (ZIP-Stream)
- `tailwindcss`, Fontsource-Pakete (lokal gebündelt), `lucide-svelte`
- `vitest`, `@playwright/test`, `eslint`, `prettier`, `svelte-check`

---

## 3. Datenmodell

Alle Zeitstempel UTC. IDs für Gegenstände sind **opake, zufällige 12-Zeichen-Base32-Codes** (keine fortlaufenden Nummern in URLs/QR-Codes). Andere Entitäten nutzen interne IDs.

| Tabelle | Inhalt |
|---|---|
| `users` | `id`, `username` (unique, case-insensitiv), `password_hash` (Argon2id), `totp_secret`, `totp_last_used_step` (Replay-Schutz), Zeitstempel |
| `recovery_codes` | `id`, `user_id`, `code_hash` (Argon2id), `used_at`, `created_at` |
| `sessions` | `id`, `user_id`, `token_hash` (SHA-256), `created_at`, `last_seen_at`, `expires_at`, `revoked_at`, `ip`, `user_agent` |
| `auth_challenges` | Kurzlebige Zwischenstufe nach Passwortprüfung: `token_hash`, `user_id`, `expires_at`, `attempts`, `consumed_at` |
| `rate_limits` | Persistente Zähler/Fenster pro Client-IP + Aktion, regelmäßig bereinigt |
| `categories` | `id`, `name` (unique, case-insensitiv), `name_norm`, Zeitstempel |
| `locations` | `id`, `name`, `name_norm`, `parent_id` (nullable, self-FK), Zeitstempel |
| `items` | `id` (12-Zeichen-Code), `name`, `category_id`, `status` (`in_use`/`stored`/`defective`/`retired`), `usage_location_id` (nullable), `storage_location_id` (nullable), `parent_item_id` (nullable, self-FK), `manufacturer`, `model`, `serial_number`, `barcode`, `notes`, `created_at`, `updated_at` + normalisierte Suchspalten |
| `item_images` | `id`, `item_id`, `file_key`, `is_cover`, `width`, `height`, `created_at` (max. 8 pro Gegenstand, genau ein Titelbild) |
| `app_state` | Key/Value für Setup-Status und interne Flags |

**Regeln**

- `Einsatzort` und `Lagerort` sind zwei unabhängige, optionale Verweise auf `locations`; der Status ist davon unabhängig. Beide Felder sind immer sichtbar und filterbar, keines wird automatisch aus dem anderen abgeleitet.
- Ortsbaum ist beliebig tief oder flach; Geschwister-Namen sind eindeutig (normalisiert). Zyklen werden in Transaktionen per Recursive-CTE verhindert. Filter nach einem Ort schließen Unterorte ein.
- Gegenstands-Hierarchie: ein Gegenstand hat höchstens einen Parent („installed in“), ein Parent beliebig viele Kinder. Keine Zyklen; Selbstbezug verboten. Racks/Regale sind Orte, keine Gegenstände.
- Löschschutz statt Datenverlust: Orte und Kategorien werden nicht gelöscht, solange sie referenziert sind oder Kinder haben; Gegenstände mit Komponenten nicht, solange Kinder existieren. Erst umhängen, dann löschen. Beim Löschen eines Gegenstands werden seine Bilddateien entfernt.
- Suche: normalisierte Spalten (lowercase, diakritikafrei) auf Namen, Hersteller, Modell, Seriennummer, Barcode, Notizen, Kategorie, Ortsnamen und Parent-Name; `LIKE '%…%'`. Für persönliche Bestände bis einige tausend Einträge ausreichend schnell, keine FTS-Wartungslogik im MVP.
- Indizes auf Status, Kategorie, beide Orts-FKs, Parent, Barcode, `updated_at`.

---

## 4. Funktionen & Oberfläche

### Routen

| Route | Zweck |
|---|---|
| `/setup` | Erststart-Assistent (nur solange kein Admin existiert), Einmal-Code erforderlich |
| `/login` | Zweistufiger Login: Passwort → TOTP oder Recovery-Code |
| `/` | Dashboard (auth) |
| `/items` | Inventarliste mit Suche, Filtern, Sortierung, Mehrfachauswahl für Etiketten, Export |
| `/items/new`, `/items/[id]/edit` | Gegenstand anlegen/bearbeiten |
| `/items/[id]` | Detailansicht: Felder, Fotos, Titelbild, Parent/Komponenten, Etikett drucken, Löschen |
| `/i/[id]` | Deep-Link aus QR-Etiketten; nach Login Weiterleitung zur Detailansicht |
| `/scan` | Kamera-Scanner mit Foto-Fallback und manueller Eingabe |
| `/locations` | Ortsbaum verwalten (anlegen, umbenennen, verschieben, löschen mit Schutz) |
| `/labels/print?ids=…` | Druckansicht für ausgewählte Gegenstände (A4-Raster) |
| `/settings` | Konto/Passwort, TOTP, Recovery-Codes, Sessions, Kategorien, Export |
| `/offline` | PWA-Offline-Seite (keine Inventardaten) |
| `/api/health` | Healthcheck, nur Loopback, minimale Antwort |
| `/api/scan` | Auth-Lookup nach Barcode/QR/ID (JSON) |
| `/api/images/[id]` | Auth-Bildauslieferung (`?variant=thumb|full`) |
| `/api/export` | Auth-Export (`format=csv|json|zip`, Filter für CSV) |

Mutationen laufen als SvelteKit Form Actions (progressive Enhancement, serverseitige Validierung mit Zod, CSRF-Origin-Schutz). JSON-Endpunkte sind read-only (Lookup, Bilder, Export) plus Upload-Action.

### Dashboard

- Kennzahlen: Total, In Use, Stored, Defective, Retired (Retired dezent).
- Suchleiste (Enter → Inventarliste mit Query).
- Schnellaktionen: **Add Item**, **Scan**, **Print Labels** (führt zur Liste mit Auswahl).
- Zuletzt geänderte Gegenstände (5) mit Thumbnail, Status-Badge und Ortszeile.

### Gegenstände

- **Basisfelder:** Name (Pflicht), Kategorie (Pflicht, Startwerte + eigene), Status (Pflicht, vier Werte), Usage location, Storage location, Fotos, Notizen.
- **Hardware-Felder:** Hersteller, Modell, Seriennummer, Barcode (+ „Scan“-Button im Formular).
- **Hierarchie:** `Installed in` (Parent-Auswahl) und `Components`-Liste in der Detailansicht mit „Add component“-Schnellaktion.
- **Fotos:** bis 8 pro Gegenstand; Titelbild wählbar; Upload per Dateiauswahl am Desktop und Kamera-Aufnahme (`capture="environment"`) auf dem Handy. Fotos werden nach dem Speichern einzeln hochgeladen (max. 10 MB pro Datei), clientseitig wenn möglich verkleinert, serverseitig immer validiert, gedreht, neu als WebP kodiert (max. 2048 px, Thumbnail 480 px) und von EXIF/GPS befreit. Kein SVG/GIF. Dateinamen sind zufällige UUIDs; Auslieferung ausschließlich authentifiziert über `/api/images/[id]`, nie als statische Datei. Erstes Foto wird automatisch Titelbild; nach Löschen rückt ein verbleibendes Foto nach.
- **Löschen:** Bestätigungsdialog mit Name und Fotoanzahl; blockiert bei vorhandenen Komponenten.

### Inventarliste, Suche & Filter

- Textsuche über alle relevanten Felder inkl. Orte, Kategorie und Parent.
- Filter: Status, Kategorie, Usage location, Storage location (jeweils inkl. Unterorte); Sortierung: Recently updated (Standard), Name A–Z, Status, Newest.
- URL-synchronisierte Filter (teilbare Links, Back-Button funktioniert), 24 Einträge pro Seite.
- Desktop: kompakte Tabelle/Liste mit Thumbnail, Name, Kategorie, Status, Usage/Storage location, Updated. Mobil: Karten mit großen Touch-Zielen, Filter als Bottom-Sheet.
- Mehrfachauswahl → „Print Labels“; leerer Zustand mit CTA „Add your first item“.
- CSV-Export exportiert die aktuell gefilterte Liste; JSON/ZIP exportieren immer den vollständigen Bestand.

### Orte

- `/locations`: Baum mit Ein-/Ausklappen, Pfadanzeige (z. B. `Home → Office → Rack 1`), Anlegen als Root oder Kind, Umbenennen, Verschieben (Zyklusprüfung), Löschen nur ohne Kinder/Referenzen.
- Keine festen Ebenen, kein Zwang zur Hierarchie. In Formularen werden Orte als Select mit Pfadanzeige gewählt; neue Orte über `/locations` (Link „Manage locations“).

### Scanner

- `/scan`: Vollbild-nahe Kameraansicht mit Permission-Erklärung, Torch-Button wenn unterstützt, Vibration bei Erfolg, Stop der Kameraspuren beim Verlassen.
- **Erkennung:** Native `BarcodeDetector`-API wo verfügbar (v. a. Android Chrome); sonst lazy geladenes `@zxing/browser` (lokal gebündelt, kein CDN). Formate: QR, EAN-13, EAN-8, UPC-A, UPC-E, Code 128, Code 39, ITF.
- **Fallback:** Foto aufnehmen (`accept="image/*" capture="environment"`) und lokal per ZXing auswerten; manuelle Code-Eingabe immer sichtbar.
- **Ablauf:** Scan → `/api/scan`:
  1. QR enthält `${PUBLIC_ORIGIN}/i/<id>` oder Roh-ID → Gegenstand öffnen.
  2. Exakter Barcode-Treffer (plus EAN-13/UPC-A-Äquivalenz mit führender Null) → 1 Treffer öffnen, mehrere Treffer als Liste.
  3. Kein Treffer → „Create item with this barcode“ (Formular mit vorbelegtem Barcode).
- Barcodes dürfen mehrfach vorkommen (z. B. identische Kabel); nur Gegenstands-IDs sind eindeutig.
- Im Gegenstandsformular füllt „Scan barcode“ nur das Barcode-Feld.
- Scannen passiert vollständig auf dem Gerät; Kamerabilder werden nicht hochgeladen.

### QR-Etiketten

- Einfache Druckansicht (kein Designer): A4, 3 Spalten × 8 Reihen (24 Labels/Seite), optionaler Startoffset pro Seite, `@media print`-Styles unabhängig vom Dark/Light-Theme (immer schwarzer QR auf weiß).
- Inhalt pro Label: QR-Code (`${PUBLIC_ORIGIN}/i/<id>`), Name (max. 2 Zeilen, Ellipsis), ID in Monospace.
- Erreichbar über „Print label“ in der Detailansicht und Mehrfachauswahl in der Liste. QR-Erzeugung lokal via `qrcode`; keine externen Dienste.

### Export

- **CSV:** aktuell gefilterte Liste, UTF-8 mit BOM, Semikolon als Trennzeichen (deutsches Excel), Spalten: ID, Name, Category, Status, Usage location, Storage location, Installed in, Manufacturer, Model, Serial number, Barcode, Notes, Image count, Created, Updated. Korrektes Quoting; Formel-Injection-Schutz (Zellen mit `= + - @` werden mit `'` präfixiert).
- **JSON:** vollständiger Datenexport (Items, Orte als Baum + Pfade, Kategorien, Bild-Metadaten, Schema-Version), **ohne** Passwort-/TOTP-/Recovery-/Session-Daten und ohne Bild-Binärdaten.
- **ZIP:** vollständiges Archiv mit `racktrack.json`, `items.csv`, `manifest.json` und allen Fotos (`full` + `thumb`) unter `photos/<itemId>/…`; serverseitig gestreamt, keine dauerhaften Exportdateien unter `/config`.
- Alle Exporte: `Content-Disposition: attachment`, `Cache-Control: no-store`, nur mit gültiger Session. CSV/JSON sind read-only; Downloads per GET sind unkritisch für CSRF, da Fremdseiten die Antwort nicht lesen können.

### Settings

- **Account:** Benutzername ändern (Passwortbestätigung), Passwort ändern (aktuelles Passwort + TOTP-Code; invalidiert alle anderen Sessions).
- **Two-factor authentication:** Status, TOTP neu einrichten (Passwort + aktueller TOTP-/Recovery-Code), Recovery-Codes neu erzeugen (alte werden ungültig), verbleibende Codes anzeigen.
- **Sessions:** Liste aktiver Sessions (erstellt, zuletzt gesehen, IP, User-Agent) mit „Sign out“ und „Sign out all other sessions“.
- **Categories:** hinzufügen, umbenennen, löschen (nur unbenutzt).
- **Export:** Buttons für Full JSON, Full ZIP, Filtered CSV (mit Hinweis auf Filter).

### PWA & Design

- Manifest: Name RackTrack, `display: standalone`, Theme-/Background-Farbe, Icons 192/512/maskable + Apple Touch Icon, Shortcuts „Scan“ (`/scan`) und „Add Item“ (`/items/new`).
- Service Worker: precacht nur statische, ungehashte/gehashte App-Assets, Icons und `/offline`; **keine** authentifizierten HTML-Seiten, JSON-Antworten oder Fotos im Cache. Navigationen network-only mit Offline-Fallback. Update-Hinweis „New version available – Reload“.
- Safe-Area-Unterstützung (Notch), `viewport-fit=cover`, Touch-Ziele ≥ 44 px, Eingabefelder ≥ 16 px auf Mobil (kein iOS-Zoom), `autocapitalize=off`/`autocorrect=off`/`spellcheck=false` für Barcode/Serie.
- Layout: Desktop mit linker Sidebar; Mobil mit Bottom-Nav (Dashboard, Inventory, zentraler Scan-Button, Locations, Settings). Header mit Theme-Umschalter.
- Look: Graphit/Slate-Basis im Dark-Theme, kräftige Cyan/Teal-Akzentfarbe, Amber/Red für Warnungen/Defekt, Monospace für IDs/Seriennummern; Light-Theme über CSS-Variablen. Fonts lokal via Fontsource (z. B. Space Grotesk für Headings, Inter für Fließtext, JetBrains Mono für IDs). Kein Standard-Admin-Template.
- Theme-Wahl in `localStorage`, Standard dunkel, kein Flash beim Laden; `prefers-reduced-motion` respektieren; Fokusringe, semantische Labels, WCAG-AA-Kontraste, native `<dialog>`-Elemente mit Fokus-Handling.

---

## 5. Sicherheit

### 5.1 Erststart & Konto

- Beim ersten Start (kein Admin in DB): 32-Byte-Zufallstoken, gespeichert in `/config/setup-token` (Modus `0600`, Besitzer 99:100) und im Container-Log ausgegeben. Bei Neustart vor Abschluss wird ein neuer Token erzeugt.
- `/setup` verlangt den Token (Rate-Limit, zeitkonstanter Vergleich). Schritte: Token → Admin-Benutzername + Passwort (min. 12 Zeichen, max. 128, Bestätigung) → TOTP-QR + Bestätigungscode → 10 Recovery-Codes (einmalig sichtbar, Download/Kopieren, Bestätigung) → fertig. Danach wird `/config/setup-token` gelöscht und `/setup` sowie `/api/setup` sind dauerhaft gesperrt.
- Es gibt keine Registrierung, keinen Passwort-Reset per E-Mail und keine Benutzereinladungen.

### 5.2 Passwörter, TOTP, Recovery-Codes

- Passwörter: Argon2id mit praxiserprobten Parametern (beim Bauen kalibriert, z. B. 64 MiB, t=3, p=1), pro Passwort zufälliger Salt. Bei unbekanntem Benutzernamen wird gegen einen Dummy-Hash geprüft (keine Timing-Unterscheidung), Fehlermeldungen sind generisch.
- TOTP: RFC 6238, SHA-1, 6 Stellen, 30 s, ±1 Schritt Toleranz; `totp_last_used_step` verhindert Replay desselben Codes. Secret 160 Bit zufällig, QR wird lokal erzeugt.
- Recovery-Codes: 10 Stück, je ~60 Bit Entropy im Format `XXXX-XXXX-XXXX` (Crockford Base32), Argon2id-gehasht, einmal verwendbar; Erzeugung nur nach erneuter Authentifizierung. Nach Login per Recovery-Code Hinweis, neue Codes zu erzeugen.
- Login ist zweistufig: Passwort korrekt → kurzlebige, einmalige Challenge (5 min, HttpOnly-Cookie, max. 5 Versuche) → TOTP oder Recovery-Code → erst dann Session. Kein Zugriff auf App-Daten vor abgeschlossener zweiter Stufe.
- **Notfall:** Mitgeliefertes CLI-Kommando im Container (`rack-track-reset-auth`, läuft als 99:100) setzt Passwort und TOTP zurück und invalidiert alle Sessions. Notwendig, wenn Handy **und** Recovery-Codes verloren sind; Container-Zugriff entspricht Host-Admin-Rechten.

### 5.3 Sessions & CSRF

- Session-Token: 256 Bit zufällig; in DB nur SHA-256-Hash. Cookie: `__Host-racktrack_session`, `HttpOnly`, `Secure`, `SameSite=Lax`, `Path=/`, kein `Domain`.
- Laufzeit: 30 Tage rollierend (Verlängerung höchstens einmal pro Tag); Logout löscht Session + Cookie; Passwort-/TOTP-Änderung invalidiert alle anderen Sessions; „Sign out everywhere“ verfügbar.
- Alle Cookies sind `Secure`; die App läuft ausschließlich über HTTPS (siehe 5.5).
- CSRF: SvelteKit-Origin-Prüfung für Form Actions plus eigene Prüfung für alle nicht-GET-Requests (Origin/Referer muss `PUBLIC_ORIGIN` entsprechen), JSON-Endpunkte sind read-only. Keine zustandsändernden GET-Requests.

### 5.4 Rate Limiting & Brute-Force-Schutz

- Persistente Zähler in SQLite (überleben Neustart), Schlüssel = aufgelöste Client-IP + Aktion; alte Einträge werden regelmäßig aufgeräumt.
- Login (Passwort, TOTP, Recovery): max. 10 Fehlversuche pro IP innerhalb 15 Minuten → `429` mit `Retry-After`; zusätzlich Challenge-max. 5 TOTP-Versuche; Setup-Token max. 5 Versuche pro IP/15 min. Generische Fehlermeldungen, keine Unterscheidung „Benutzer existiert nicht“ / „Passwort falsch“.
- Account-Lockout per se wird vermieden (DoS-Risiko bei Single-Admin); die IP-Drossel plus Challenge-Limit reichen für den privaten Betrieb. Werte sind zentral konfiguriert und testbar.

### 5.5 Trusted Proxies, Client-IP & HTTPS-Zwang

Topologie: **Cloudflare → nginx (eigene LAN-IP) → RackTrack**.

- Konfiguration (Produktion, Pflicht): `PUBLIC_ORIGIN=https://rack.example.tld`, `TRUSTED_PROXIES=192.168.x.y/32` (nginx-LAN-IP, mehrere per Komma/CIDR möglich), `CLIENT_IP_HEADER=x-real-ip` (Default; Alternativen `cf-connecting-ip`, `x-forwarded-for`).
- **Eigener Node-Entry-Wrapper** statt sich auf Adapter-Header zu verlassen: Bei jedem Request wird die echte Socket-Peer-IP erfasst und an einen zentralen `resolveClientIp(req)`-Helper übergeben.
- Weiterleitungsheader werden **nur** ausgewertet, wenn die Socket-Peer-IP in `TRUSTED_PROXIES` liegt. Sonst gilt die Socket-Peer-IP; alle Header werden ignoriert. Dadurch können direkte LAN-Clients keine IP/HTTPS-Header fälschen.
- `x-real-ip`: erste gültige IP aus dem Header (nginx überschreibt ihn immer mit `$remote_addr`). `x-forwarded-for`: von rechts nach links die erste IP, die nicht in `TRUSTED_PROXIES` liegt. `cf-connecting-ip`: nur wenn explizit gewählt und Peer vertraut; nginx überschreibt den Header in der Beispielkonfiguration ebenfalls mit der echten Client-IP. `Forwarded` wird nicht unterstützt. Ungültige Werte → Fallback auf Peer-IP. IPv4-gemappte IPv6-Adressen werden normalisiert.
- Validierung beim Start: In Produktion müssen `PUBLIC_ORIGIN` (https) und `TRUSTED_PROXIES` gesetzt und parsebar sein, sonst bricht der Container mit klarer Logmeldung ab.
- **HTTPS-Zwang:** Als HTTPS gilt ein Request nur, wenn die Socket-Peer-IP vertraut ist und `X-Forwarded-Proto: https` (von nginx) vorliegt. Direkte HTTP-Aufrufe (z. B. `http://unraid-ip:3000`) werden auf `PUBLIC_ORIGIN` umgeleitet (fester Host, kein Open Redirect). `/api/health` ist nur über Loopback erreichbar. In Entwicklung (`NODE_ENV=development`, `localhost`) ist HTTP erlaubt.
- Host-Validierung: Nur der Host aus `PUBLIC_ORIGIN` wird akzeptiert (nginx setzt `Host $host`).
- **nginx-Beispielkonfiguration im Repo:** Cloudflare-Real-IP (`set_real_ip_from` Cloudflare-Ranges, `real_ip_header CF-Connecting-IP`), TLS, HSTS, `proxy_set_header Host $host`, `X-Real-IP $remote_addr`, `X-Forwarded-For $proxy_add_x_forwarded_for`, `X-Forwarded-Proto $scheme`, `CF-Connecting-IP $remote_addr`, `client_max_body_size 15m`, Timeouts, ungepufferter Export-Stream. Cloudflare-IP-Liste als separate Include-Datei mit Quelle/Stand und Hinweis zum Aktualisieren (Änderungen der Cloudflare-Ranges beeinflussen den App-Trust nicht, weil die App nur nginx vertraut).
- Netzwerk: Host-Port 3000 bevorzugt an Unraid-LAN-IP binden und per Firewall/VLAN nur für die nginx-IP erreichbar machen. Auch bei Fehlkonfiguration bleibt die App durch Login und HTTPS-Zwang geschützt.

### 5.6 HTTP-Sicherheitsheader

- Strikte CSP (SvelteKit-CSP mit Hashes, `default-src 'self'`, `object-src 'none'`, `base-uri 'self'`, `form-action 'self'`, `frame-ancestors 'none'`, `img-src 'self' data: blob:`, `media-src 'self' blob:`, `connect-src 'self'`, `worker-src 'self'`; `unsafe-inline`/`unsafe-eval` nur falls technisch unvermeidbar und dokumentiert).
- `X-Content-Type-Options: nosniff`, `Referrer-Policy: same-origin`, `Permissions-Policy: camera=(self), microphone=(), geolocation=(), payment=(), usb=()`, `Cross-Origin-Opener-Policy: same-origin`, `X-Frame-Options: DENY` (Legacy).
- `Cache-Control: no-store` für authentifizierte HTML-Seiten und sensible API-Antworten; gehashte statische Assets immutable; Bilder `private, max-age=86400` mit ETag.
- `X-Robots-Tag: noindex, nofollow` + `robots.txt` mit `Disallow: /`.
- HSTS (`max-age=31536000; includeSubDomains`, kein `preload` per Default) setzt nginx an der TLS-Terminierung.
- Fehlerseiten in Produktion ohne Stacktraces; Logs enthalten niemals Passwörter, Tokens, TOTP-Codes, Cookies oder Bildinhalte. Auth-Events (Erfolg/Fehler, Setup, Passwort-/TOTP-Änderung, Reset) werden mit Zeit, Client-IP und Ereignis nach stdout geloggt.

### 5.7 Weitere Härtung

- XSS: Svelte-Auto-Escaping, kein `{@html}` mit Nutzerdaten, strikte CSP, kein SVG-Upload, Dateinamen nie aus Nutzereingaben.
- Uploads: Auth + Origin-Check, Größenlimit pro Datei und Request, Magic-Byte-Prüfung, `sharp`-Re-Encode (entfernt Polyglots/Metadaten, begrenzt Dimensionen/Pixel), Zufallsdateinamen, kein Pfadnutzeranteil, Auslieferung nur über Auth-Route mit `nosniff`.
- SQL-Injection: ausschließlich parametrisierte Drizzle-Queries; dynamische Sortierung nur über Whitelist-Enum.
- Open Redirects: `next`/`redirectTo` nur relative interne Pfade (`/…`, nicht `//…`).
- Abhängigkeiten: schlanke Dependency-Liste, `npm ci` im Build, Lockfile im Repo; `npm audit`/Dependabot optional als Entwickler-Check.
- **Daten at rest:** SQLite und Fotos liegen unverschlüsselt unter `/config` (Dateirechte 99:100, Verzeichnisse 0700/Dateien 0600). Verschlüsselung mit einem Schlüssel auf demselben NAS bringt wenig; Schutz erfolgt über Host-/NAS-Zugriffskontrolle und verschlüsselte/offsite Backups. Das wird in `docs/SECURITY.md` klar benannt.
- Keine Geheimnisse im Image oder Repo; `.env` ist ignoriert, `.env.example` enthält nur Platzhalter.

---

## 6. Deployment & Betrieb (Unraid)

### Container & Compose

- `Dockerfile`: Multi-Stage (Deps → Build → Runtime), Produktionsabhängigkeiten gepruned, `tini` + `gosu`, Entrypoint-Skript, `EXPOSE 3000`, `VOLUME /config`, `HEALTHCHECK` gegen `http://127.0.0.1:3000/api/health`.
- `compose.yaml` (Entwurf):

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

- `.env.example` mit dokumentierten Platzhaltern (`PUBLIC_ORIGIN=https://rack.example.tld`, `TRUSTED_PROXIES=192.168.1.10/32`, `RACK_TRACK_BIND_IP=<Unraid-LAN-IP>`).
- Build/Start durch den Betreiber: `docker compose up -d --build`; Update: `git pull && docker compose up -d --build`.
- Kein GHCR, keine Image-Pipeline, keine Secrets im Build-Kontext (`.dockerignore`).

### Unraid-Ablauf (Doku `docs/DEPLOY_UNRAID.md`)

1. Repo auf Unraid klonen (z. B. `/mnt/user/docker/rack-track` oder Quellordner nach Wahl) und `.env` anlegen.
2. nginx auf eigener LAN-IP: `deploy/nginx/rack-track.conf` + `cloudflare-real-ip.conf` einbinden, Upstream auf `<Unraid-IP>:3000`, TLS-Zertifikat (z. B. Cloudflare Origin Certificate) verwenden, `PUBLIC_ORIGIN` passend setzen.
3. `TRUSTED_PROXIES` = nginx-LAN-IP/32; Port 3000 nur für nginx erreichbar machen (Bind-IP in `.env`, Firewall/VLAN).
4. `docker compose up -d --build`; Container-Log öffnen, Setup-Code entnehmen; `https://rack.example.tld/setup` aufrufen und Admin + TOTP + Recovery-Codes einrichten.
5. Backup: `/mnt/user/appdata/rack-track` über Unraid `appdata.backup` (Container gestoppt oder konsistenter Snapshot); zusätzlich JSON/ZIP-Export in der App. Restore: Container stoppen, Appdata-Ordner zurückkopieren, starten. Setup-Token existiert nach Abschluss nicht mehr.
6. Auth-Reset: `docker compose exec rack-track rack-track-reset-auth` (genaue Syntax wird in README/Doku festgehalten).

---

## 7. Tests & Abnahmekriterien

### Automatisierte Tests

- **Unit (Vitest):** Client-IP-Auflösung inkl. Spoofing-Fällen (untrusted Peer mit `X-Real-IP`/`CF-Connecting-IP`/`XFF`, XFF-Ketten, CIDR-Grenzen, IPv4-gemapptes IPv6, kaputte Header); Rate-Limit-Fenster; Passwort-Hash/Verify; TOTP (RFC-Testvektoren, ±1 Schritt, Replay abgelehnt); Recovery-Codes (einmalig, Hash); Session-Ablauf/Revoke; Zyklusprüfung Orte & Gegenstände; Barcode-Normalisierung/Label-URL-Parsing; CSV-Escaping + Formel-Injection-Schutz; Suchnormalisierung; Export-Manifest; Bilddatei-Aufräumen.
- **Integration:** Setup → Login (Passwort + TOTP) → CRUD → Foto-Upload (Test-PNG mit EXIF/GPS → Ausgabe ohne Metadaten, WebP, Thumbnail) → Scan-Lookup → Export-ZIP-Inhalt → Auth-Reset; jeweils mit temporärer SQLite-DB und Temp-`/config`.
- **E2E (Playwright):** Setup-Assistent, Login inkl. TOTP-Berechnung, Item-Lebenszyklus, Foto-Upload, Ortsbaum, Suche/Filter, Export-Download, Etikettendruck-Ansicht, Theme-Umschalter, mobile Viewports, Logout/Session-Invalidierung; Kamera in CI gemockt (Foto-Fallback + manuelle Eingabe werden real getestet).
- **Container-Smoke-Test:** `docker build`, Start mit Temp-Volume und PUID/PGID, Healthcheck, Setup-Code im Log, Neustart-Persistenz, sauberer Stop (WAL-Checkpoint).
- **Manuell auf echten Geräten:** Kamera-Scan Android Chrome + iOS Safari (live und Foto-Fallback), PWA-Installation, Kamera-Berechtigung, Zwei-Faktor-Login, Etikettendruck auf A4.

### Abnahmekriterien (Definition of Done)

1. Frischer Container startet, Setup-Code steht im Log, ohne Token ist kein Admin anlegbar; nach Setup ist `/setup` gesperrt.
2. Login verlangt Passwort **und** TOTP (oder Recovery-Code); Fehlversuche werden limitiert; Sessions überleben Neustart; Logout/„Sign out everywhere“ funktionieren.
3. Gegenstand mit allen Feldern, zwei Ortsfeldern, Status, Kategorie, Parent, bis zu 8 Fotos + Titelbild ist anlegbar, bearbeitbar, löschbar; Löschschutz und Zyklusprüfung greifen.
4. Scanner findet Gegenstände per Barcode oder Etikett-QR, bietet bei unbekanntem Code „Create item“ an; Foto-Fallback und manuelle Eingabe funktionieren; Etiketten drucken sauber auf A4.
5. Dashboard, Suche, Filter, Sortierung und Pagination funktionieren auf Mobil und Desktop; UI ist englisch, Dark Default + Light-Umschalter.
6. CSV (gefiltert), JSON (vollständig) und ZIP (inkl. Fotos) exportieren korrekt und ohne Geheimnisse.
7. App ist als PWA installierbar, Offline-Seite erscheint ohne Netz, keine Inventardaten im Cache.
8. Direkter HTTP-Zugriff wird auf `PUBLIC_ORIGIN` umgeleitet; gefälschte Client-IP-Header von nicht vertrauten Peers werden ignoriert; Sicherheitsheader/CSP sind gesetzt.
9. Container läuft mit Prozess als `99:100`, schreibt nur unter `/config`, besteht Healthcheck und ist per `docker compose up -d --build` startbar.
10. README, `docs/DEPLOY_UNRAID.md`, `docs/SECURITY.md` und nginx-Beispiel sind vollständig und getestet.

---

## 8. Projektstruktur & Umsetzungsreihenfolge

```text
rack-track/
├─ src/
│  ├─ app.css, app.html, hooks.server.ts
│  ├─ lib/
│  │  ├─ server/      # db, auth, session, totp, rate-limit, proxy, images, export, labels, …
│  │  ├─ components/  # UI-Basis, ItemForm, PhotoManager, Scanner, LocationTree, …
│  │  ├─ schemas/     # Zod-Schemas (client+server teilbar)
│  │  └─ utils/       # Formatierung, Barcode-Normalisierung, Konstanten
│  └─ routes/         # (auth), (app), api/*
├─ static/            # Icons, manifest.webmanifest, robots.txt
├─ drizzle/           # SQL-Migrationen
├─ scripts/           # reset-auth, ggf. Cloudflare-IP-Liste aktualisieren
├─ deploy/nginx/      # rack-track.conf, cloudflare-real-ip.conf
├─ docs/              # PLAN.md, DEPLOY_UNRAID.md, SECURITY.md
├─ tests/             # unit, integration, e2e
├─ Dockerfile, docker-entrypoint.sh, compose.yaml, .dockerignore, .env.example
├─ package.json, svelte.config.js, vite.config.ts, tsconfig.json, eslint/prettier
└─ README.md
```

**Reihenfolge**

1. **Fundament:** SvelteKit-Scaffold (TS strict, Tailwind, Lint/Test), Dockerfile/Entrypoint/Compose, Konfigurationsvalidierung, DB-Schema + Migrationen, Healthcheck.
2. **Sicherheitskern:** Setup-Flow, Passwort/TOTP/Recovery, Sessions, CSRF/Origin, Rate-Limits, Trusted-Proxy-Resolver + Node-Wrapper, HTTPS-Zwang, Security-Header, Auth-Reset-CLI, Unit-Tests dafür.
3. **Inventar:** Kategorien, Orte (Baum), Gegenstände CRUD, Hierarchie, Löschregeln, Suche/Filter/Sortierung/Pagination, Dashboard.
4. **Fotos:** Upload-Pipeline, Titelbild, Galerie, Auth-Auslieferung, Cleanup.
5. **Scanner & Etiketten:** `/scan`, `/api/scan`, Formular-Scan, QR-Labels/Druckansicht, Deep-Link `/i/[id]`.
6. **Export, Settings, PWA & Design:** CSV/JSON/ZIP, Settings, Manifest/Service Worker/Offline, Theme, Feinschliff, Responsive/A11y.
7. **Härtung & Doku:** Integration-/E2E-Tests, Container-Smoke-Test, nginx-Konfiguration, README/Unraid-/Security-Doku, finaler Review.

---

## 9. Bewusste Grenzen & spätere Optionen

- **Kein Offline-Inventar:** PWA ist installierbar und zeigt offline eine Hinweisseite; Bestandsdaten werden nie im Service-Worker-Cache gespeichert.
- **Keine Verschlüsselung at rest** über Dateirechte/Host-Schutz hinaus (siehe 5.7); verschlüsselte Backups sind Betriebsaufgabe.
- **Kein Live-Scan auf jedem Gerät garantiert:** iOS-Safari-Unterstützung für `BarcodeDetector` ist eingeschränkt; ZXing-Fallback und Foto-Aufnahme decken das ab. Reale Gerätetests sind Pflicht.
- **SQLite** ist für einen Admin mit persönlichem Bestand ideal; keine horizontale Skalierung/Mehrbenutzer-Concurrency.
- **Später denkbar:** Verleihstatus, Etikettendesigner, CSV-Import, Passkeys/WebAuthn, weitere Benutzer/Rollen, Wartungshistorie, Anhänge, Preise/Garantie, Standort-QR-Labels, optionaler GitHub-Actions-Check (ohne Image-Publishing).

## 10. Freigabe

Dieser Plan ist die Grundlage für die Umsetzung. Nicht blockierende Feinheiten (exakte Bibliotheksversionen, Farbwerte, Label-Maße im Raster, Rate-Limit-Zahlen) werden beim Bauen konkretisiert und im Code dokumentiert. Größere Abweichungen werden vorher abgestimmt.
