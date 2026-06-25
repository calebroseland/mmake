# mmake

An interactive terminal dashboard for running Make targets and npm scripts
across one or many repos. Each target runs in an isolated tmux session with a
live, filterable log panel and persistable favorites.

> Extracted from the Mattermost monorepo. Originally introduced as DevDash in
> [mattermost/mattermost#35380](https://github.com/mattermost/mattermost/pull/35380).

## Install

```bash
go install github.com/calebroseland/mmake@latest
```

Or download a prebuilt binary from the Releases page (macOS/Linux, amd64/arm64).

**Runtime dependency:** [tmux](https://github.com/tmux/tmux). Run `make init-cli-tools`
to install tmux + mise on macOS/Linux.

## Usage

```bash
mmake                 # scan the current directory
mmake --root ~/a --root ~/b   # scan multiple roots
mmake --preset mattermost     # Mattermost monorepo layout (server/+webapp/ + sibling plugins)
mmake --depth 2       # discover nested sub-packages 2 levels deep
mmake --version       # print version and exit
mmake --help          # show all flags and exit
```

## Configuration

Config lives at `~/.config/mmake/config.json` (honors `$XDG_CONFIG_HOME`). On
first run it migrates from the legacy `~/.config/devdash/config.json` if present.

```json
{
  "depth": 1,
  "preset": "",
  "roots": [
    { "path": "/Users/me/work/service-a", "kind": "internal" },
    { "path": "/Users/me/work/plugin-x", "kind": "plugin" }
  ],
  "favorites": ["service-a::service-a:build"]
}
```

Scan-root precedence: `--preset` flag > config `preset` > `--root` flags >
config `roots` > current working directory.

## Listener

When mmake runs, it starts an **in-process HTTP+SSE control plane** on a
loopback-only, ephemeral port. It is designed as the integration point for
external clients such as a Stream Deck plugin — they can query current process
state, read the favorites list, start/stop/dismiss targets, and stream
real-time state changes, all without touching the TUI.

### Lifecycle

The listener starts with the TUI and stops when the TUI exits. On startup it
writes a **handshake file** at:

```
~/.config/mmake/listener.json   # ($XDG_CONFIG_HOME/mmake/listener.json)
```

The file is removed on graceful shutdown. Its shape:

```json
{
  "protocol":  1,
  "pid":       12345,
  "url":       "http://127.0.0.1:54321",
  "token":     "a3f1...64-hex-chars...",
  "startedAt": "2026-06-25T10:00:00Z"
}
```

| Field       | Type   | Description                                   |
|-------------|--------|-----------------------------------------------|
| `protocol`  | int    | API version (currently `1`)                   |
| `pid`       | int    | mmake process ID                              |
| `url`       | string | Base URL, always `http://127.0.0.1:<port>`    |
| `token`     | string | 32-byte random bearer token (64 hex chars)    |
| `startedAt` | string | ISO 8601 / RFC 3339 UTC timestamp             |

### Endpoints

Every request requires `Authorization: Bearer <token>` (read from
`listener.json`).

| Method | Path           | Description                                         |
|--------|----------------|-----------------------------------------------------|
| GET    | `/v1/ping`     | Health check; returns name, version, pid, protocol  |
| GET    | `/v1/processes`| Snapshot of all managed processes                   |
| GET    | `/v1/favorites`| Favorites list enriched with live state             |
| POST   | `/v1/run`      | Start a target by cellId                            |
| POST   | `/v1/stop`     | Stop a running target by cellId                     |
| POST   | `/v1/dismiss`  | Remove a target from the process manager by cellId  |
| GET    | `/v1/events`   | SSE stream of process state changes                 |

Verb endpoints (`/v1/run`, `/v1/stop`, `/v1/dismiss`) accept:

```json
{ "cellId": "<repoName>:<target>" }
```

For npm scripts use the `npm:` infix: `{ "cellId": "<repoName>:npm:<target>" }`.

See [docs/listener-protocol.md](./docs/listener-protocol.md) for the full wire
reference including DTOs, SSE framing, and error codes.

### Security posture

- Bound to `127.0.0.1` only — never `0.0.0.0`.
- Port is ephemeral (assigned by the OS); no fixed port is used.
- Every request is authenticated with a 32-byte random bearer token generated
  at startup and stored in the handshake file at mode `0600`.
- The handshake file itself is written at mode `0600` (owner read/write only).

### Quick example

```bash
# Read the handshake file
TOKEN=$(jq -r .token ~/.config/mmake/listener.json)
URL=$(jq -r .url   ~/.config/mmake/listener.json)

# Health check
curl -s -H "Authorization: Bearer $TOKEN" "$URL/v1/ping" | jq .

# List favorites
curl -s -H "Authorization: Bearer $TOKEN" "$URL/v1/favorites" | jq .

# Start a target
curl -s -X POST \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"cellId":"server:run-server"}' \
  "$URL/v1/run" | jq .

# Stream events (Ctrl-C to stop)
curl -s -N \
  -H "Authorization: Bearer $TOKEN" \
  -H "Accept: text/event-stream" \
  "$URL/v1/events"
```

## License

MIT — see [LICENSE](./LICENSE).
