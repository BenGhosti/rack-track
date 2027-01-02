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

---

## 7. In-App AI Assistant (optional)

RackTrack includes an optional built-in chat page (`/chat`) for a single admin account. It is **disabled by default** and uses the same MCP tools in-process, so no MCP API key is required or exposed to the assistant.

### Configuration (server-side `.env`)

| Variable | Required | Description |
|---|---|---|
| `AI_API_URL` | yes (to enable) | OpenAI-compatible API base URL or full `/chat/completions` endpoint. `http://` and `https://` only; credentials in the URL are rejected |
| `AI_MODEL` | no | Model name. Omit for providers with a default; for `generativelanguage.googleapis.com` it defaults to the stable alias `gemini-flash-lite-latest` (other Gemini aliases: `gemini-flash-latest`, `gemini-pro-latest`) |
| `AI_API_KEY` | no | Bearer token sent from the server to the provider. Never sent to the browser, logs or chat history. Omit for local providers without auth |

Examples:

```dotenv
# Google Gemini (OpenAI-compatible endpoint)
AI_API_URL=https://generativelanguage.googleapis.com/v1beta/openai
AI_API_KEY=your-gemini-api-key
AI_MODEL=gemini-flash-lite-latest

# OpenAI or another compatible provider
AI_API_URL=https://api.openai.com/v1
AI_API_KEY=sk-...
AI_MODEL=gpt-4.1-mini
```

`compose.yaml` passes `AI_API_URL`, `AI_MODEL` and `AI_API_KEY` into the container. After editing `.env`, restart with `docker compose up -d`.

### Enabling and using

1. Sign in as admin, open **Settings → AI assistant**. The card shows the configured endpoint and model (never the key) and lets you switch the assistant on or off. The toggle is only available when `AI_API_URL` is configured.
2. When enabled, **AI Chat** appears in the desktop sidebar and mobile bottom navigation.
3. Chat with inventory commands or questions. The assistant replies in the language of your message and can call `get_inventory_overview`, `search_items`, `get_item`, `find_by_code`, `list_locations`, `create_item`, `update_item`, `create_location` and `delete_item`. It also has the chat-only `attach_photos_to_item` tool.
4. Attach up to 4 photos per message (JPEG/PNG/WebP/HEIC/AVIF, max. 6 MB each before normalization; the browser keeps original JPEG/PNG/WebP up to 2560 px when possible and otherwise re-encodes to JPEG at up to 2560 px before upload). On your instruction, the assistant can attach photos from the **current message** to a newly created item or an existing item entry using `attach_photos_to_item` (optionally selecting photo numbers). Photos are not saved to items unless the tool succeeds; each item can hold up to 8 photos (re-encoded to WebP up to 2560 px). Photos from earlier messages remain visible to the assistant as conversation context but cannot be newly attached to an item. The assistant transcribes serial numbers visible on item labels or supplied by the user into the dedicated `serialNumber` field via `create_item`/`update_item`.
5. Deletion always requires explicit confirmation. If you ask the assistant to delete an item, it pauses the turn and shows a **Confirm delete / Cancel** card under its reply. Only clicking **Confirm delete** calls the authenticated `/api/chat/confirm` endpoint, which executes `delete_item` on the server and posts the result back to the conversation. Prompts are one-time use, expire after 24 hours, and supersede earlier pending prompts for the same item.
6. History is kept per conversation in SQLite and can be reopened or deleted from the chat page. Deleting a conversation also removes its stored chat photos.

### Behavior and limits

- **Confirmation-gated deletion:** the model's `delete_item` call does not execute directly. It is intercepted, validated and stored as a pending confirmation in SQLite (`chat_confirmations`); the in-process MCP client rejects `delete_item` unless the call comes from the confirmation endpoint. The confirmation endpoint requires the admin session, passes CSRF/origin checks, verifies the pending prompt is live and one-time, and reports failures (for example items that still have installed components) as an assistant message.
- **Gemini tool-round compatibility:** current Gemini models require thought signatures to be returned during function calling. RackTrack preserves the provider's `tool_calls[].extra_content.google.thought_signature` values and sends them back unchanged on the next tool round, so multi-step tool use works with the OpenAI-compatible Gemini endpoint. Provider HTTP 400 responses include a redacted provider detail in the chat error message.
- **Photos:** chat photos are stored under `/config/uploads/chat/<conversationId>/<imageId>.webp` (up to 2560 px, quality 90; mode 0600/0700) and served only after login via `/api/chat/images/[id]`. They are included in the provider context for recent messages (capped) so follow-up questions work. The `attach_photos_to_item` tool only reads photos from the current user message and stores copies on the target item.
- **Context:** the most recent 20 messages / 60,000 characters of a conversation (with up to 6 recent photos) are sent to the provider. The provider's privacy policy applies to that data.
- **Markdown:** assistant replies are rendered as Markdown with raw HTML escaped, remote images disabled and external links opened with `noopener noreferrer`.
- **Retry after provider errors:** if the provider fails after the user message was saved, the chat keeps the message (and its photos) and shows a **Retry** button. Retrying reuses the saved user message via `POST /api/chat` with `{"conversationId": "...", "retry": true}` and does not duplicate it in the conversation.
- **Loop limits:** up to 16 provider/tool rounds per message, 60 s timeout per provider request, 40 chat requests per 10 minutes per IP.
- **Errors:** provider HTTP errors are shown as short messages; API keys are redacted and never written to logs. Error responses are not stored as assistant messages, while your user message is kept and can be retried.
- **Disabling:** switching the assistant off hides the navigation entry and rejects new chat and confirmation requests, but keeps existing conversations and photos until deleted.
