# mmake Stream Deck Plugin

An Elgato Stream Deck plugin that gives you one-touch control of
[mmake](../README.md) targets from your Stream Deck hardware.

**Plugin UUID:** `com.calebroseland.mmake`

---

## Overview

The plugin connects to a running `mmake` instance through its loopback HTTP
listener (Phase 2). Each button maps to a favorite target and one of three
actions: **Run**, **Stop**, or **Dismiss**. Buttons reflect live process state
in real time via the listener's SSE stream.

When `mmake` is not running (no `~/.config/mmake/listener.json` or process
gone), every button silently falls back to an "mmake off" title and does
nothing — pressing a button shows a Stream Deck alert indicator. The plugin
reconnects automatically when `mmake` starts again.

---

## Prerequisites

| Requirement | Details |
|---|---|
| **mmake** | Must be running so the listener writes `~/.config/mmake/listener.json` |
| **Stream Deck app** | Version **7.1** or later (set in `manifest.json` `Software.MinimumVersion`) |
| **OS** | macOS 12+ or Windows 10+ |
| **Node.js runtime** | Version **24** — bundled by the Stream Deck host (`Nodejs.Version` in `manifest.json`) |

The plugin itself has no additional runtime dependencies: Node 24 is provided
automatically by the Stream Deck host.

---

## The Actions

Run, Stop, Dismiss, and Hybrid all share the same Property Inspector; you
configure one favorite (by `cellId`) per button. Stop All requires no target
configuration — it always stops every running process.

### Run (`com.calebroseland.mmake.run`)

Sends `POST /v1/run` with `{ "cellId": "<cellId>" }`.

- If the process starts: button transitions to the *Running* state via SSE.
- If the process is already running (HTTP 409): shows the SD "ok" checkmark.
- On any other failure or if `mmake` is not running: shows SD alert.

### Stop (`com.calebroseland.mmake.stop`)

Sends `POST /v1/stop` with `{ "cellId": "<cellId>" }`.

- On success the listener emits a `state` SSE event; the button updates
  automatically.
- On failure: shows SD alert.

### Dismiss (`com.calebroseland.mmake.dismiss`)

Sends `POST /v1/dismiss` with `{ "cellId": "<cellId>" }`.

- Removes the target from the listener's process manager (clears it from the
  list). The button returns to idle state.
- On failure: shows SD alert.

### Stop All (`com.calebroseland.mmake.stopall`)

Sends `POST /v1/stop-all` with no body.

- Stops **every** running mmake process in one press — the Stream Deck
  equivalent of Ctrl+X in the TUI.
- No target configuration required; drop it on any key.
- If mmake is not running or the call fails: shows SD alert.

---

## Live State Feedback

The plugin subscribes to `GET /v1/events` (SSE) from the listener. The stream
delivers:

- A `snapshot` frame on connect — initial state of all processes.
- `state` frames whenever a process changes state.

State strings map to button visuals:

| State | Visual |
|---|---|
| `running` | State index 1 (manifest `Running` state image) |
| `exited` | State index 0 + SD "ok" checkmark |
| `failed` | State index 0 + SD alert indicator |
| `idle` | State index 0 (default) |
| `unavailable` (mmake off) | State index 0, title set to `"mmake off"` |

> **Important:** SSE `state` frames carry `processId` (no `npm:` infix), not
> `cellId`. The plugin correlates events by `processId` internally — you do not
> need to worry about this distinction when configuring buttons.

---

## How Favorites Map to Buttons

The Property Inspector dropdown is populated from two sources:

1. **Offline** — reads `~/.config/mmake/config.json` directly. Works even when
   `mmake` is not running. This guarantees the dropdown is never empty for a
   configured machine.

2. **Live enrichment** — when `mmake` is running, `GET /v1/favorites` is called
   (best-effort, 3 s timeout). The response enriches each entry with:
   - `description` — appended to the label when present.
   - `resolves: false` — marks the entry as *(stale)* and disables it in the
     dropdown (the target no longer exists in the repo).

You select a favorite by its `cellId`. The `cellId` format is:

| Target type | Format |
|---|---|
| Make target | `<repoName>:<target>` — e.g. `server:run-server` |
| npm script | `<repoName>:npm:<target>` — e.g. `webapp:npm:build` |

The plugin sends the `cellId` as-is to the listener; the listener resolves it
to a process. You never deal with `processId`s directly.

---

## Wire Protocol

The listener's full HTTP+SSE API is documented in
[`../docs/listener-protocol.md`](../docs/listener-protocol.md). That document
is the authoritative wire contract — refer to it for endpoint shapes, error
envelopes, authentication, and identifier semantics.

**Summary of endpoints used by this plugin:**

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/v1/ping` | Reachability check on connect |
| `GET` | `/v1/favorites` | Live favorite enrichment |
| `POST` | `/v1/run` | Start a target |
| `POST` | `/v1/stop` | Stop a running target |
| `POST` | `/v1/stop-all` | Stop all running targets |
| `POST` | `/v1/dismiss` | Dismiss (remove) a target |
| `GET` | `/v1/events` | SSE stream for live state updates |

All requests require `Authorization: Bearer <token>` from
`~/.config/mmake/listener.json`.

---

## Development Install

Requirements: Node.js ≥20 on your local machine and the
[Elgato CLI](https://docs.elgato.com/sdk/plugins/getting-started) (`@elgato/cli`).

```bash
# Install the Elgato CLI globally (once)
npm install -g @elgato/cli

# Install dependencies and build
cd streamdeck-plugin
npm install
npm run build

# Link the plugin into Stream Deck
streamdeck link com.calebroseland.mmake.sdPlugin
```

For active development with auto-rebuild and auto-restart:

```bash
npm run watch
```

`npm run watch` runs Rollup in watch mode; you still need to `streamdeck link`
once, after which the plugin reloads automatically on rebuild.

---

## Packaging for Distribution

Build the distributable artifact:

```bash
streamdeck pack com.calebroseland.mmake.sdPlugin
```

This produces a `.streamDeckPlugin` file suitable for the Elgato Marketplace or
direct distribution.

> **Note:** This packaging step is completely independent of the Go binary's
> GoReleaser pipeline. The plugin ships on its own release cadence and must
> **not** be coupled to the Go `Makefile` or `goreleaser.yaml`. Do not add
> packaging steps to those files.

---

## Status and Known Limitations

- **Icons:** Current images are placeholder assets. Final icon art is a
  follow-up task.
- **Hardware E2E verification:** Performed manually on a physical Stream Deck
  device (Task 9). There are no automated hardware tests.
- **Supported controllers:** Keypad (standard keys) only. Dial/encoder actions
  are not implemented.
