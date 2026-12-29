# RackTrack MCP Server

RackTrack includes a built-in **MCP server (Model Context Protocol)** at:

```
https://<your-racktrack-domain>/mcp
```

This lets MCP-capable AI clients (Claude, VS Code, Cursor, custom agents …) **read and write** your hardware inventory. Access is enabled exclusively via **API keys**, which can be generated in the admin account and revoked at any time.

- **Transport:** Streamable HTTP (POST, stateless)
- **Protocol:** MCP `2026-07-28` (modern, `server/discover`) and 2025 revisions (`initialize`, e.g. `2025-11-25`) from the same instance
- **Authentication:** `Authorization: Bearer rtk_…`
- **Permissions:** Read **and write** inventory (items + locations); **no** access to admin settings, sessions, API key management, or category management
- **Local demo:** `http://localhost:3000/mcp` (same configuration, just without HTTPS)

---

## 1. Enabling in the Admin Account

1. Sign in to RackTrack as an admin (password + TOTP).
2. Open **Settings → MCP & API keys**.
3. Optionally enter a name (e.g. `Claude Desktop`) and click **Generate key**.
4. The full key (`rtk_…`) is shown **exactly once**. Copy it and store it securely now – RackTrack only stores a SHA-256 hash.
5. In the key list you can see the name, prefix, creation time, last use (including IP), and revoke the key immediately with **Revoke**.

Key properties:

| Property | Behavior |
|---|---|
| Format | `rtk_` + 43 Base64url characters (256-bit random) |
| Storage | only a SHA-256 hash in the SQLite DB, never plaintext |
| Display | full key shown only once after creation; afterwards only the prefix (`rtk_xxxxxxxx…`) |
| Count | max. 10 active keys |
| Revocation | effective immediately; further requests with the key receive `401 Unauthorized` |
| Permissions | Read + write items and locations |
| Logging | Creation/revocation and MCP write actions are logged to stdout with key ID/IP (without the key or contents) |

The MCP endpoint uses **no cookies** and is therefore not affected by CSRF. In production, HTTPS enforcement, host validation, and the existing nginx/Cloudflare setup still apply – `/mcp` simply passes through the existing reverse proxy. No additional nginx rules are required.

---

## 2. Client Setup

### Generic Streamable HTTP Configuration

Most MCP clients accept a JSON configuration like this:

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

### Claude Code (CLI)

```bash
claude mcp add --transport http racktrack https://rack.example.com/mcp \
  --header "Authorization: Bearer rtk_YOUR_API_KEY"
```

### Clients That Only Speak stdio

If a client has no native Streamable HTTP support with custom headers, it can be connected via a local stdio bridge process (example: `mcp-remote`; check the client documentation for the exact syntax if needed):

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
        "Authorization: Bearer rtk_YOUR_API_KEY"
      ]
    }
  }
}
```

### Local Test with curl

The endpoint accepts JSON-RPC 2.0. 2025 clients start with `initialize`; the modern 2026 client uses `server/discover` instead. Both paths work without a session cookie.

```bash
export RT_URL="https://rack.example.com/mcp"
export RT_KEY="rtk_YOUR_API_KEY"

# 1) initialize (2025-11-25)
curl -sS -N "$RT_URL" \
  -H "Authorization: Bearer $RT_KEY" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-11-25","capabilities":{},"clientInfo":{"name":"curl","version":"1.0"}}}'

# 2) List tools (stateless, no session header required)
curl -sS -N "$RT_URL" \
  -H "Authorization: Bearer $RT_KEY" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/list"}'

# 3) Call tool
curl -sS -N "$RT_URL" \
  -H "Authorization: Bearer $RT_KEY" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"search_items","arguments":{"query":"poweredge"}}}'
```

Note: Depending on the protocol version, responses may be plain JSON or an SSE stream (`event: message` / `data: {...}`). MCP clients handle both automatically; with curl you may see the `data:` line.

`GET /mcp` and `DELETE /mcp` are not part of this stateless server and respond with `405 Method Not Allowed`.

---

## 3. Available Tools

All tools return JSON as text content. Write tools are annotated with `readOnlyHint=false`; `delete_item` additionally with `destructiveHint=true`. Final confirmation/authorization of tool calls is up to the MCP client.

### Read

| Tool | Parameters | Description |
|---|---|---|
| `get_inventory_overview` | – | Metrics: total item count, total unit quantity (`totalQuantity`), status distribution, categories (with count), location count, items with photos |
| `search_items` | `query?`, `status?`, `category?`, `location?`, `limit?` | Search/filter across name, manufacturer, model, serial number, barcode, notes, category, location. Returns item summaries including `quantity`. `location` matches usage **or** storage location path fragments. Default limit 25 (max. 100) |
| `get_item` | `id` | Full details of an item: all fields (including `quantity`), notes, parent (`installedIn`), components (with their quantities), photo metadata (without binary images) |
| `find_by_code` | `code` | Lookup by barcode (including EAN-13/UPC-A equivalence), RackTrack label URL (`.../i/<id>`), or item ID |
| `list_locations` | – | All locations as full paths (`Home / Office / Rack 1`) with counts of items in use/stored and sublocations |

Item IDs are output as `XXXX-XXXX-XXXX`; hyphens are optional on input.

### Write

| Tool | Parameters | Description |
|---|---|---|
| `create_item` | `name`, `category`, `status?`, `quantity?`, `usageLocation?`, `storageLocation?`, `installedIn?`, `manufacturer?`, `model?`, `serialNumber?`, `barcode?`, `notes?` | Create a new item. `category` must exist; locations are resolved via full path or unique name and are **not** created automatically. Default status: `stored`; default quantity: `1`. Photos can still only be uploaded in the web UI |
| `update_item` | `id` + any fields to change | Only provided fields are changed. Set `quantity` to a positive integer to change it (omit to keep it; `null` is rejected). Clear optional fields (`usageLocation`, `storageLocation`, `installedIn`, `manufacturer`, `model`, `serialNumber`, `barcode`, `notes`) with `null`. Cyclic component relationships are rejected |
| `delete_item` | `id` | Deletes an item along with its photos. Fails as long as components are still installed in it. Not reversible |
| `create_location` | `name`, `parent?` | Create a new location, optionally under an existing parent (path or unique name). Names must be unique among siblings |

Status values: `in_use`, `stored`, `defective`, `retired`.

Quantity values: whole number from `1` to `999999` (default `1`).

### Tool Call Examples

```json
{
  "name": "create_item",
  "arguments": {
    "name": "TP-Link TL-SG108E",
    "category": "Networking",
    "status": "stored",
    "quantity": 2,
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
    "quantity": 3,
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

## 4. Behavior, Errors, and Limits

- **Stateless:** Every request is answered independently; there are no sessions, no subscriptions, and no server-side SSE streams. Ideal for single-container operation.
- **Validation:** Arguments are validated by the MCP SDK against JSON Schema/Zod. Domain errors (unknown category, unknown/ambiguous location, parent with components, cycle) are returned as a tool result with `isError: true` and a human-readable message.
- **Immediately visible:** Changes via MCP go directly into the same SQLite DB and are immediately visible in the web UI (updated time, search, dashboard, etc. are refreshed).
- **No key access to admin functions:** API keys, password/TOTP/sessions/categories cannot be managed via MCP. The admin web UI is always required for this.
- **No separate key scope:** Every key can read and write. Issue a separate key per client so you can revoke it specifically if lost.
- **No photo upload / no category creation via MCP:** Use the web UI for this; `create_item` and `create_location` are the write tools.
- **No per-key rate limit:** Keys are 256-bit random; if misuse is suspected, revoke the key and generate a new one.

---

## 5. Security Recommendations

- Transmit keys only over HTTPS and in the `Authorization` header, never in URLs, query parameters, or logs.
- Do not commit keys to Git; embed them in client configurations via environment variables/secret stores, for example.
- After loss or a client change, immediately **Revoke** in Settings; rejection takes effect without a restart.
- Do not share API keys with your admin password or TOTP secret.
- For production, leave `PUBLIC_ORIGIN=https://…`, `TRUSTED_PROXIES` (nginx IP), and the existing HTTPS enforcement enabled.
- Backups of `/config` contain the hashed keys (no plaintext keys), but the inventory itself – protect backups just as carefully as the app.

---

## 6. Troubleshooting

| Symptom | Cause / Solution |
|---|---|
| `401 Unauthorized` | Key missing, mistyped, or revoked. Generate a new key in Settings |
| `403 Setup required` | RackTrack has not been set up yet; complete `/setup` first |
| `405 Method not allowed` | `GET`/`DELETE` on `/mcp` are not supported – only `POST` |
| Client tries OAuth | The client must be able to send a static bearer header (see client configuration). The `401` challenge deliberately contains no OAuth metadata |
| Location not found | Call `list_locations` and use the full path or unique name |
| Category unknown | `get_inventory_overview` shows all existing categories; create new categories in the web UI under Settings |
| Deleting item fails | Delete components first or detach them via `update_item` with `installedIn: null` |
