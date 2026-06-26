# mmake Listener Protocol

This document is the authoritative wire reference for the mmake HTTP+SSE
listener introduced in Phase 2. It is intended for authors of external clients
(e.g. a Stream Deck plugin).

---

## 1. Overview

mmake exposes an **in-process HTTP control plane** while it is running. The
server binds to `127.0.0.1` on an OS-assigned ephemeral port. Connection
details are available through the **handshake file** written on startup and
removed on graceful exit.

---

## 2. Handshake File

### Location

```
~/.config/mmake/listener.json
```

Honors `$XDG_CONFIG_HOME`: if set, the path is `$XDG_CONFIG_HOME/mmake/listener.json`.

### File permissions

Written atomically at mode `0600` (owner read/write only).

### Shape

```json
{
  "protocol":  1,
  "pid":       12345,
  "url":       "http://127.0.0.1:54321",
  "token":     "a3f1c2...64-hex-chars...",
  "startedAt": "2026-06-25T10:00:00Z"
}
```

| Field       | JSON type | Description                                          |
|-------------|-----------|------------------------------------------------------|
| `protocol`  | number    | API version integer. Currently `1`.                  |
| `pid`       | number    | OS PID of the mmake process.                         |
| `url`       | string    | Base URL: always `http://127.0.0.1:<port>`.          |
| `token`     | string    | 64-character hex bearer token (32 random bytes).     |
| `startedAt` | string    | RFC 3339 UTC timestamp of when the listener started. |

### Lifecycle

- **Written** when the TUI initialises the listener (before accepting connections).
- **Removed** when the TUI exits gracefully. If mmake crashes, the file may
  linger; clients should treat a stale `pid` (process no longer running) as
  "not connected".

---

## 3. Authentication

Every request **must** include:

```
Authorization: Bearer <token>
```

where `<token>` is the value of the `token` field from the handshake file.

The comparison is performed in constant time to prevent timing attacks. A
missing or wrong token returns `401 Unauthorized`.

---

## 4. Identifiers

Understanding the two identifier types is essential for writing a correct
client.

### 4.1 cellId — the favorites key

Used **everywhere a client sends an identifier** (all verb endpoints accept
`cellId`). The format encodes both the repository and the target type:

| Target type | Format                          | Example                     |
|-------------|---------------------------------|-----------------------------|
| Make target | `<repoName>:<target>`           | `server:run-server`         |
| npm script  | `<repoName>:npm:<target>`       | `webapp:npm:build`          |

- `repoName` is path-derived and may contain `/` but never `:`.
- `target` for Make targets may not contain `:`.
- `target` for npm scripts **may** contain `:` (e.g. `test:unit`), making the
  full cellId `webapp:npm:test:unit`.
- The `npm:` infix is authoritative — the server splits on the **first** `:`
  to extract `repoName`, then checks for the `npm:` prefix on the remainder.

### 4.2 processId — the manager key

Used as the `id` field in `ProcessDTO` and in SSE `state` events. The format
is always:

```
<repoName>:<target>
```

There is **no** `npm:` infix in a processId, regardless of target type. For an
npm script `webapp:npm:build` the processId is `webapp:build`.

### 4.3 Why this matters for clients

`FavoriteDTO` carries **both** `cellId` and `processId`. A Stream Deck button
should:

1. Send `cellId` to `/v1/run`, `/v1/stop`, `/v1/dismiss`.
2. Correlate incoming SSE `state` events by matching `processId` — not `cellId`.

If you match on `cellId` against SSE events you will miss state updates for
npm script targets because the SSE payload uses `processId`.

---

## 5. Endpoints

Base URL is the `url` field from the handshake file.

### 5.1 `GET /v1/ping`

Health check.

**Response `200 OK`:**

```json
{
  "name":     "mmake",
  "version":  "v0.2.0",
  "pid":      12345,
  "protocol": 1
}
```

| Field      | Type   | Description                        |
|------------|--------|------------------------------------|
| `name`     | string | Always `"mmake"`                   |
| `version`  | string | mmake binary version string        |
| `pid`      | number | OS PID of the mmake process        |
| `protocol` | number | API version integer (currently `1`)|

---

### 5.2 `GET /v1/processes`

Returns a snapshot of all processes currently known to the manager.

**Response `200 OK`:**

```json
{
  "processes": [ /* ProcessDTO[] */ ],
  "running":   2,
  "failed":    0
}
```

| Field       | Type        | Description                                    |
|-------------|-------------|------------------------------------------------|
| `processes` | ProcessDTO[]| Array of process snapshots (may be empty)      |
| `running`   | number      | Count of processes in `running` state          |
| `failed`    | number      | Count of processes in `failed` state           |

**ProcessDTO fields:**

| Field       | JSON type | Description                                          |
|-------------|-----------|------------------------------------------------------|
| `id`        | string    | processId (`<repoName>:<target>`, no `npm:` infix)   |
| `repo`      | string    | Repository name                                      |
| `target`    | string    | Target name (no `npm:` infix)                        |
| `command`   | string    | Full command string that was executed                |
| `state`     | string    | One of: `"idle"`, `"running"`, `"exited"`, `"failed"`|
| `exitCode`  | number    | Exit code (meaningful when `state` is `"exited"` or `"failed"`) |
| `startedAt` | string    | RFC 3339 timestamp when the process was started      |

---

### 5.3 `GET /v1/favorites`

Returns the configured favorites list enriched with live state.

**Response `200 OK`:**

```json
{
  "favorites": [ /* FavoriteDTO[] */ ]
}
```

**FavoriteDTO fields:**

| Field         | JSON type | Description                                                      |
|---------------|-----------|------------------------------------------------------------------|
| `cellId`      | string    | The favorites key — send this to verb endpoints                  |
| `processId`   | string    | Manager key — use this to correlate SSE `state` events           |
| `path`        | string    | Filesystem path to the repository                                |
| `repo`        | string    | Repository name component of the cellId                          |
| `target`      | string    | Target name (no `npm:` infix)                                    |
| `label`       | string    | Display label (populated when `resolves` is `true`)              |
| `description` | string    | Make target description (populated for Make targets only)        |
| `isNpm`       | boolean   | `true` for npm scripts, `false` for Make targets                 |
| `category`    | string    | Make target category (populated for Make targets only)           |
| `resolves`    | boolean   | `true` if the target was found in the discovered repo            |
| `state`       | string    | Live state string (same values as `ProcessDTO.state`)            |

---

### 5.4 `POST /v1/run`

Start a target. If the process is already running, returns `409 Conflict`.

**Request body:**

```json
{ "cellId": "<repoName>:<target>" }
```

For npm scripts: `{ "cellId": "<repoName>:npm:<target>" }`

**Response `200 OK`:**

```json
{ "ok": true }
```

**Error responses:** `400`, `404`, `409`, `500` (see §6).

---

### 5.5 `POST /v1/stop`

Stop a running target. No-op if the process is not running.

**Request body:** same shape as `/v1/run`.

**Response `200 OK`:**

```json
{ "ok": true }
```

**Error responses:** `400`, `404`, `500`.

---

### 5.6 `POST /v1/dismiss`

Remove a target from the manager entirely (clears it from the process list).

**Request body:** same shape as `/v1/run`.

**Response `200 OK`:**

```json
{ "ok": true }
```

**Error responses:** `400`, `404`, `500`.

---

### 5.7 `POST /v1/stop-all`

Stop all currently running processes at once. Equivalent to pressing Ctrl+X in
the TUI. The request body must be empty (or omitted); no `cellId` is required.

**Request body:** empty (no body required).

**Response `200 OK`:**

```json
{ "ok": true }
```

This endpoint always returns `200 OK` as long as the bearer token is valid — it
is a best-effort broadcast stop with no per-process error reporting.

**Error responses:** `401` (missing/invalid bearer token only).

---

### 5.8 `GET /v1/events`

Server-Sent Events stream. The connection stays open until the client
disconnects or mmake exits.

**Response headers:**

```
Content-Type: text/event-stream
Cache-Control: no-cache
Connection: keep-alive
```

#### Event: `snapshot`

Sent **once**, immediately after the connection is established. The data
payload is identical in shape to the `200 OK` body of `/v1/processes`.

```
event: snapshot
data: {"processes":[...],"running":2,"failed":0}

```

#### Event: `state`

Sent whenever a process changes state. The data payload is a `StateEventDTO`
JSON object — camelCase keys and a string state, consistent with all other
endpoints:

```
event: state
data: {"processId":"server:run-server","state":"running","exitCode":0}

```

| Field       | JSON type | Description                                                      |
|-------------|-----------|------------------------------------------------------------------|
| `processId` | string    | processId of the changed process (no `npm:` infix)               |
| `state`     | string    | One of: `"idle"`, `"running"`, `"exited"`, `"failed"`           |
| `exitCode`  | number    | Exit code (meaningful when state is `"exited"` or `"failed"`)   |

> **Note:** SSE `state` events carry `processId` (camelCase) — the manager key
> — not the cellId. Match it against `FavoriteDTO.processId`.

#### Keep-alive comment

A comment line is sent every 15 seconds to prevent proxies from closing idle
connections:

```
: keep-alive

```

---

## 6. Error Envelope

All error responses use this envelope:

```json
{
  "error": {
    "code":    "<code>",
    "message": "<human-readable message>"
  }
}
```

| HTTP status | `code`            | Condition                                      |
|-------------|-------------------|------------------------------------------------|
| 401         | `unauthorized`    | Missing or invalid bearer token                |
| 400         | `bad_request`     | Malformed JSON body or missing required field  |
| 404         | `not_found`       | cellId does not resolve to a known target      |
| 409         | `already_running` | `/v1/run` called for a process already running |
| 500         | `internal`        | Unexpected server error                        |

---

## 7. Full curl Example

```bash
#!/usr/bin/env bash
set -euo pipefail

HANDSHAKE=~/.config/mmake/listener.json
TOKEN=$(jq -r .token "$HANDSHAKE")
URL=$(jq -r .url   "$HANDSHAKE")

AUTH="Authorization: Bearer $TOKEN"

echo "=== ping ==="
curl -sf -H "$AUTH" "$URL/v1/ping" | jq .

echo "=== favorites ==="
curl -sf -H "$AUTH" "$URL/v1/favorites" | jq .

echo "=== run server:run-server ==="
curl -sf -X POST \
  -H "$AUTH" \
  -H "Content-Type: application/json" \
  -d '{"cellId":"server:run-server"}' \
  "$URL/v1/run" | jq .

echo "=== streaming events (5s) ==="
curl -sN -H "$AUTH" -H "Accept: text/event-stream" "$URL/v1/events" &
PID=$!
sleep 5
kill "$PID" 2>/dev/null
```
