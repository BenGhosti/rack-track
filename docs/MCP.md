# RackTrack MCP-Server

RackTrack enthält einen eingebauten **MCP-Server (Model Context Protocol)** unter:

```
https://<deine-racktrack-domain>/mcp
```

Damit können MCP-fähige KI-Clients (Claude, VS Code, Cursor, eigene Agents …) dein Hardware-Inventar **lesen und schreiben**. Der Zugriff wird ausschließlich über **API-Keys** freigeschaltet, die im Admin-Konto erzeugt und jederzeit widerrufen werden können.

- **Transport:** Streamable HTTP (POST, zustandslos)
- **Protokoll:** MCP `2026-07-28` (modern, `server/discover`) und 2025er-Revisionen (`initialize`, z. B. `2025-11-25`) aus derselben Instanz
- **Authentifizierung:** `Authorization: Bearer rtk_…`
- **Rechte:** Inventar lesen **und schreiben** (Items + Locations); **kein** Zugriff auf Admin-Einstellungen, Sessions, API-Key-Verwaltung oder Kategorien-Verwaltung
- **Lokale Demo:** `http://localhost:3000/mcp` (gleiche Konfiguration, nur ohne HTTPS)

---

## 1. Freischaltung im Admin-Konto

1. Als Admin in RackTrack anmelden (Passwort + TOTP).
2. **Settings → MCP & API keys** öffnen.
3. Optional einen Namen vergeben (z. B. `Claude Desktop`) und **Generate key** klicken.
4. Der vollständige Key (`rtk_…`) wird **genau einmal** angezeigt. Jetzt kopieren und sicher speichern – RackTrack speichert nur einen SHA-256-Hash.
5. In der Key-Liste siehst du Name, Prefix, Erstellungszeit, letzte Nutzung (inkl. IP) und kannst den Key mit **Revoke** sofort ungültig machen.

Eigenschaften der Keys:

| Eigenschaft | Verhalten |
|---|---|
| Format | `rtk_` + 43 Zeichen Base64url (256 Bit Zufall) |
| Speicherung | nur SHA-256-Hash in der SQLite-DB, niemals Klartext |
| Anzeige | vollständiger Key nur einmal nach Erstellung; danach nur Prefix (`rtk_xxxxxxxx…`) |
| Anzahl | max. 10 aktive Keys |
| Widerruf | sofort wirksam; weitere Requests mit dem Key erhalten `401 Unauthorized` |
| Rechte | Lesen + Schreiben von Items und Locations |
| Logging | Erstellung/Widerruf und MCP-Schreibaktionen werden mit Key-ID/IP nach stdout geloggt (ohne Key oder Inhalte) |

Der MCP-Endpunkt verwendet **keine Cookies** und ist deshalb nicht von CSRF betroffen. In Produktion gelten weiterhin HTTPS-Zwang, Host-Prüfung und der bestehende nginx/Cloudflare-Aufbau – `/mcp` läuft einfach durch den vorhandenen Reverse Proxy. Zusätzliche nginx-Regeln sind nicht nötig.

---

## 2. Client einrichten

### Generische Streamable-HTTP-Konfiguration

Die meisten MCP-Clients akzeptieren eine JSON-Konfiguration wie diese:

```json
{
  "mcpServers": {
    "racktrack": {
      "type": "http",
      "url": "https://rack.example.com/mcp",
      "headers": {
        "Authorization": "Bearer rtk_DEIN_API_KEY"
      }
    }
  }
}
```

### Claude Code (CLI)

```bash
claude mcp add --transport http racktrack https://rack.example.com/mcp \
  --header "Authorization: Bearer rtk_DEIN_API_KEY"
```

### Clients, die nur stdio sprechen

Falls ein Client keinen nativen Streamable-HTTP-Support mit eigenen Headern hat, kann er über einen lokalen stdio-Bridge-Prozess angebunden werden (Beispiel `mcp-remote`; Syntax ggf. in der Client-Doku prüfen):

```json
{
  "mcpServers": {
    "racktrack": {
      "command": "npx",
      "args": [
        "-y",
        "mcp-remote",
        "https://rack.example.com/mcp",
        "--header",
        "Authorization: Bearer rtk_DEIN_API_KEY"
      ]
    }
  }
}
```

### Lokaler Test mit curl

Der Endpunkt akzeptiert JSON-RPC 2.0. 2025er-Clients starten mit `initialize`; der moderne 2026er-Client nutzt stattdessen `server/discover`. Beide Wege funktionieren ohne Session-Cookie.

```bash
export RT_URL="https://rack.example.com/mcp"
export RT_KEY="rtk_DEIN_API_KEY"

# 1) initialize (2025-11-25)
curl -sS -N "$RT_URL" \
  -H "Authorization: Bearer $RT_KEY" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-11-25","capabilities":{},"clientInfo":{"name":"curl","version":"1.0"}}}'

# 2) Tools auflisten (zustandslos, kein Session-Header nötig)
curl -sS -N "$RT_URL" \
  -H "Authorization: Bearer $RT_KEY" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/list"}'

# 3) Tool aufrufen
curl -sS -N "$RT_URL" \
  -H "Authorization: Bearer $RT_KEY" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"search_items","arguments":{"query":"poweredge"}}}'
```

Hinweis: Antworten können je nach Protokoll-Version als reines JSON oder als SSE-Stream (`event: message` / `data: {...}`) kommen. MCP-Clients verarbeiten beides automatisch; bei curl siehst du ggf. die `data:`-Zeile.

`GET /mcp` und `DELETE /mcp` sind nicht Teil dieses zustandslosen Servers und antworten mit `405 Method Not Allowed`.

---

## 3. Verfügbare Tools

Alle Tools liefern JSON als Text-Content. Schreib-Tools sind mit `readOnlyHint=false` annotiert; `delete_item` zusätzlich mit `destructiveHint=true`. Die endgültige Bestätigung/Berechtigung von Tool-Aufrufen liegt beim MCP-Client.

### Lesen

| Tool | Parameter | Beschreibung |
|---|---|---|
| `get_inventory_overview` | – | Kennzahlen: Gesamtanzahl, Status-Verteilung, Kategorien (mit Anzahl), Ortsanzahl, Items mit Fotos |
| `search_items` | `query?`, `status?`, `category?`, `location?`, `limit?` | Suche/Filter über Name, Hersteller, Modell, Seriennummer, Barcode, Notizen, Kategorie, Ort. `location` matcht Einsatz- **oder** Lagerort-Pfadfragmente. Standard-Limit 25 (max. 100) |
| `get_item` | `id` | Vollständige Details eines Items: alle Felder, Notizen, Parent (`installedIn`), Komponenten, Foto-Metadaten (ohne Binärbilder) |
| `find_by_code` | `code` | Suche per Barcode (inkl. EAN-13/UPC-A-Äquivalenz), RackTrack-Label-URL (`.../i/<id>`) oder Item-ID |
| `list_locations` | – | Alle Orte als vollständige Pfade (`Home / Office / Rack 1`) mit Anzahl genutzter/gelagerter Items und Unterorten |

Item-IDs werden als `XXXX-XXXX-XXXX` ausgegeben; Bindestriche sind bei der Eingabe optional.

### Schreiben

| Tool | Parameter | Beschreibung |
|---|---|---|
| `create_item` | `name`, `category`, `status?`, `usageLocation?`, `storageLocation?`, `installedIn?`, `manufacturer?`, `model?`, `serialNumber?`, `barcode?`, `notes?` | Neues Item anlegen. `category` muss existieren; Orte werden über vollen Pfad oder eindeutigen Namen aufgelöst und **nicht** automatisch angelegt. Standard-Status: `stored`. Fotos können weiterhin nur in der Web-UI hochgeladen werden |
| `update_item` | `id` + beliebige zu ändernde Felder | Nur übergebene Felder werden geändert. Optionale Felder (`usageLocation`, `storageLocation`, `installedIn`, `manufacturer`, `model`, `serialNumber`, `barcode`, `notes`) mit `null` leeren. Zyklische Komponenten-Beziehungen werden abgelehnt |
| `delete_item` | `id` | Löscht ein Item samt Fotos. Schlägt fehl, solange noch Komponenten darin verbaut sind. Nicht umkehrbar |
| `create_location` | `name`, `parent?` | Neuen Ort anlegen, optional unter einem existierenden Parent (Pfad oder eindeutiger Name). Namen müssen unter Geschwistern eindeutig sein |

Statuswerte: `in_use`, `stored`, `defective`, `retired`.

### Beispiele für Tool-Aufrufe

```json
{
  "name": "create_item",
  "arguments": {
    "name": "TP-Link TL-SG108E",
    "category": "Networking",
    "status": "stored",
    "storageLocation": "Home / Basement / Boxes / Box 2",
    "manufacturer": "TP-Link",
    "model": "TL-SG108E",
    "notes": "Spare switch"
  }
}
```

```json
{
  "name": "update_item",
  "arguments": {
    "id": "7K3M-9QX2-AB4C",
    "status": "in_use",
    "usageLocation": "Home / Office / Rack 1",
    "storageLocation": null,
    "notes": "Now in use as access switch"
  }
}
```

```json
{
  "name": "delete_item",
  "arguments": { "id": "7K3M-9QX2-AB4C" }
}
```

---

## 4. Verhalten, Fehler und Grenzen

- **Zustandslos:** Jeder Request wird unabhängig beantwortet; es gibt keine Sessions, keine Abonnements und keine serverseitigen SSE-Streams. Ideal für den Single-Container-Betrieb.
- **Validierung:** Argumente werden vom MCP-SDK gegen JSON-Schema/Zod geprüft. Fachliche Fehler (unbekannte Kategorie, unbekannter/mehrdeutiger Ort, Parent mit Komponenten, Zyklus) kommen als Tool-Ergebnis mit `isError: true` und verständlicher Meldung zurück.
- **Sofort sichtbar:** Änderungen via MCP landen direkt in derselben SQLite-DB und sind in der Web-UI sofort sichtbar (Updated-Zeit, Suche, Dashboard etc. werden aktualisiert).
- **Kein Key-Zugriff auf Admin-Funktionen:** Über MCP lassen sich weder API-Keys noch Passwort/TOTP/Sessions/Kategorien verwalten. Dafür ist immer die Admin-Web-UI nötig.
- **Kein separater Key-Scope:** Jeder Key darf lesen und schreiben. Vergib pro Client einen eigenen Key, damit du bei Verlust gezielt widerrufen kannst.
- **Kein Foto-Upload / keine Kategorien-Erstellung via MCP:** Dafür die Web-UI nutzen; `create_item` und `create_location` sind die Schreibwerkzeuge.
- **Kein Rate-Limit pro Key:** Die Keys sind 256 Bit zufällig; bei Verdacht auf Missbrauch Key widerrufen und neu erzeugen.

---

## 5. Sicherheitsempfehlungen

- Keys nur über HTTPS und im `Authorization`-Header übertragen, nie in URLs, Query-Parametern oder Logs.
- Keys nicht in Git committen; in Client-Konfigurationen z. B. über Umgebungsvariablen/Secret-Stores einbinden.
- Nach Verlust oder Client-Wechsel sofort **Revoke** in den Settings; die Ablehnung erfolgt ohne Neustart.
- API-Keys nicht mit deinem Admin-Passwort oder TOTP-Secret teilen.
- Für Produktion `PUBLIC_ORIGIN=https://…`, `TRUSTED_PROXIES` (nginx-IP) und den vorhandenen HTTPS-Zwang aktiv lassen.
- Backups von `/config` enthalten die gehashten Keys (keine Klartext-Keys), aber das Inventar selbst – Backups genauso schützen wie die App.

---

## 6. Fehlerbehebung

| Symptom | Ursache / Lösung |
|---|---|
| `401 Unauthorized` | Key fehlt, falsch abgeschrieben oder widerrufen. Neuen Key in den Settings erzeugen |
| `403 Setup required` | RackTrack wurde noch nicht eingerichtet; zuerst `/setup` abschließen |
| `405 Method not allowed` | `GET`/`DELETE` auf `/mcp` werden nicht unterstützt – nur `POST` |
| Client probiert OAuth | Der Client muss einen statischen Bearer-Header senden können (siehe Client-Konfiguration). Der `401`-Challenge enthält bewusst keine OAuth-Metadaten |
| Ort wird nicht gefunden | `list_locations` aufrufen und vollen Pfad oder eindeutigen Namen verwenden |
| Kategorie unbekannt | `get_inventory_overview` zeigt alle vorhandenen Kategorien; neue Kategorien in der Web-UI unter Settings anlegen |
| Item löschen schlägt fehl | Erst Komponenten löschen oder per `update_item` mit `installedIn: null` lösen |
