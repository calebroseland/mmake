# mmake Stream Deck Plugin — Design Spec (Phase 3)

**Date:** 2026-06-25
**Status:** Proposed design, pending implementation plan
**Scope:** Phase 3 only (the Elgato Stream Deck plugin). It drives the Phase 2 listener.
**Depends on:**
- Phase 1 extraction spec `docs/superpowers/specs/2026-06-25-mmake-extraction-design.md` (config dir `~/.config/mmake`, frozen favorites format `path::cellID`).
- Phase 2 listener spec `docs/superpowers/specs/2026-06-25-mmake-listener-design.md` (HTTP+SSE transport, `listener.json` handshake, `/v1/run|stop|dismiss|processes|favorites|events|ping`, `FavoriteDTO`/`ProcessDTO`).

---

## 1. Context & Goal

**Goal:** ship an Elgato Stream Deck plugin (TypeScript/Node, on the official `@elgato/streamdeck` SDK) that lets a developer trigger `mmake`'s **Run / Stop / Dismiss** verbs from physical Stream Deck keys, with each key reflecting the live running/exited/failed state of its target and clearly showing when `mmake` isn't running.

The plugin is a thin client: it **reads the favorites JSON** (`~/.config/mmake/config.json`) to enumerate buttonable targets, **reads `listener.json`** to find the running listener, and **calls the Phase 2 HTTP API** to execute and to stream state.

### Non-goals (Phase 3)

- No process execution in the plugin — it never spawns Make/npm/tmux itself; it only calls the listener (single source of truth = the running `mmake`'s `Manager`).
- No starting/daemonizing `mmake` from the plugin (the listener is in-process and ephemeral by Phase 2 design; the plugin surfaces "not running," it does not launch it). *Optionally* a future "launch mmake" could be added; out of scope.
- No editing of the favorites file from the plugin.
- No Stream Deck **dial/encoder** (Encoder) actions in v1 — keypad actions only (additive later).

---

## 2. SDK baseline (verified June 2026)

- **`@elgato/streamdeck`** Node SDK — current release **2.0.0** ([npm](https://www.npmjs.com/package/@elgato/streamdeck), [GitHub](https://github.com/elgatosf/streamdeck)).
- **CLI:** `@elgato/cli`, installed `npm install -g @elgato/cli`; scaffold with `streamdeck create`; `npm run build` / `npm run watch` (watch auto-restarts the plugin in Stream Deck) ([Getting Started](https://docs.elgato.com/streamdeck/sdk/introduction/getting-started/)).
- **Node.js:** v24+ for the dev toolchain; `manifest.json` `Nodejs.Version` accepts `"20"` or `"24"` ([Manifest](https://docs.elgato.com/streamdeck/sdk/references/manifest/)). We target **`"20"`** for the shipped runtime (broad compatibility) and develop on Node 24.
- **Manifest:** `SDKVersion` 2, `Software.MinimumVersion` `"6.6"` ([Manifest](https://docs.elgato.com/streamdeck/sdk/references/manifest/)).
- **Actions** are classes extending `SingletonAction`, decorated `@action({ UUID })`, with lifecycle handlers `onWillAppear`, `onWillDisappear`, `onKeyDown`, `onDidReceiveSettings`, `onSendToPlugin`, `onPropertyInspectorDidAppear`/`DidDisappear` ([Actions](https://docs.elgato.com/streamdeck/sdk/guides/actions/)). Register all actions, then call `streamDeck.connect()` last.
- **Button updates:** `ev.action.setTitle()`, `setImage()`, `setState()`, `showAlert()`, `showOk()` ([Actions](https://docs.elgato.com/streamdeck/sdk/guides/actions/)).
- **Property Inspector:** HTML using **sdpi-components**; dynamic dropdowns via the **datasource** pattern — `<sdpi-select datasource="getFavorites">` causes the plugin's `onSendToPlugin` to fire, and the plugin replies with `streamDeck.ui.current?.sendToPropertyInspector(...)` carrying a `DataSourceResult` ([UI guide](https://docs.elgato.com/streamdeck/sdk/guides/ui/), [sdpi datasource](https://sdpi-components.dev/docs/helpers/data-source)).
- **Process nature:** a Stream Deck Node plugin is a full Node process — it can `fs.readFile` local files (the two mmake JSONs), use global `fetch` for HTTP, read an SSE stream via `fetch` body, and run `setInterval` timers. (Confirmed by SDK arch + community plugins doing HTTP/WebSocket I/O; [SDK](https://github.com/elgatosf/streamdeck).)

---

## 3. Where the plugin lives (directory decision)

**Recommendation: a `streamdeck-plugin/` subdirectory inside the `mmake` repo** (not a sibling repo).

Rationale:
- **Co-versioning.** The plugin's wire contract is the Phase 2 listener API. Keeping them in one repo means a protocol change (e.g. `protocol: 2`) lands as one atomic change across Go listener + TS plugin, with one source of truth for the DTO shapes.
- **Shared docs.** These four specs/plans already live in `mmake/docs/`. The plugin's README and the protocol reference sit naturally beside them.
- **Independent toolchains coexist fine.** Go tooling ignores a `streamdeck-plugin/` Node subtree (it has no `.go` files); the Node toolchain is scoped to that dir (its own `package.json`, `tsconfig`, `node_modules`). GoReleaser/`go build ./...` won't touch it. We add `streamdeck-plugin/node_modules`, build output, and `*.sdPlugin/bin` to `.gitignore`.
- **Distribution stays separable.** The plugin ships as an Elgato `.streamDeckPlugin` artifact via the Stream Deck Marketplace / `streamdeck pack`, independent of the Go binary's GoReleaser flow. Living in a subdir doesn't couple their release cadences.

The built plugin bundle directory follows Elgato convention: `streamdeck-plugin/com.calebroseland.mmake.sdPlugin/` (UUID-named).

A sibling repo was considered and rejected: it would split the protocol contract across two repos and two issue trackers for no benefit, since the plugin is meaningless without this exact listener.

---

## 4. Plugin architecture

```
streamdeck-plugin/
  com.calebroseland.mmake.sdPlugin/      # the bundle (built output + static assets)
    manifest.json
    bin/plugin.js                        # rollup/tsup output, entry = CodePath
    ui/inspector.html                    # Property Inspector (sdpi-components)
    imgs/                                 # action + state icons
  src/
    plugin.ts                            # registers actions, streamDeck.connect()
    actions/run.ts                       # RunAction (SingletonAction)
    actions/stop.ts                      # StopAction
    actions/dismiss.ts                   # DismissAction
    client/listener.ts                   # ListenerClient: discovery + HTTP + SSE
    client/favorites.ts                  # reads ~/.config/mmake/config.json
    client/paths.ts                      # XDG/config-dir resolution (mirrors Go)
    state/registry.ts                    # cellId → set of action contexts; applies state→visual
  package.json  tsconfig.json  rollup.config.mjs
```

Three **action types**, three manifest UUIDs:

| Action | UUID | keyDown → | Button reflects |
|---|---|---|---|
| Run | `com.calebroseland.mmake.run` | `POST /v1/run {cellId}` | idle / running / exited(✓) / failed(✗) / unavailable |
| Stop | `com.calebroseland.mmake.stop` | `POST /v1/stop {id:cellId}` | enabled-while-running hint / unavailable |
| Dismiss | `com.calebroseland.mmake.dismiss` | `POST /v1/dismiss {id:cellId}` | present/absent hint / unavailable |

Each instance's **settings** = `{ cellId: string, label?: string }`, chosen in the Property Inspector. `cellId` is the only thing the plugin sends to the listener (the listener resolves repo/target/isNpm — Phase 2 §4.1–4.2).

### 4.1 Two-state manifest model for visuals

Stream Deck keys have discrete `States`. We use a **2-state** action (`States[0]`=neutral/idle, `States[1]`=active/running) and additionally override the **image/title** at runtime via `setImage`/`setTitle` for the richer exited/failed/unavailable cases (the SDK allows per-instance overrides on top of the manifest state). So:

- `running` → `setState(1)` + green play glyph
- `idle` (never run / dismissed) → `setState(0)` + neutral glyph
- `exited` (code 0) → `setState(0)` + a transient ✓ (`showOk()`), settling to neutral
- `failed` → `setState(0)` + ✗ overlay (`setImage` red) + `showAlert()`
- `unavailable` (mmake not running / unknown cellId) → `setImage` dimmed + title "mmake off"

The exact glyph set is an asset/design detail for the plan; the state→visual mapping above is the contract.

---

## 5. Listener discovery & "mmake not running" (client side of Phase 2 §6)

`client/paths.ts` resolves the config dir exactly like the Go side: `$XDG_CONFIG_HOME/mmake` if set, else `~/.config/mmake`. From there:

- **Favorites:** `config.json` → `favorites: string[]` (the frozen `path::cellID` format).
- **Handshake:** `listener.json` → `{ protocol, pid, url, token, startedAt }`.

`ListenerClient.resolve()` returns one of:
- `available` — `listener.json` parsed **and** `GET /v1/ping` (with `Authorization: Bearer <token>`) returns `200` with `protocol === 1`.
- `not-running` — `listener.json` absent, **or** present but `pid` dead / `fetch` `ECONNREFUSED` / ping non-200 (stale file from a crash; Phase 2 §6.1).
- `version-mismatch` — ping OK but `protocol` differs from what this plugin speaks → render "update mmake."

Every Run/Stop/Dismiss `keyDown` first ensures availability; if not `available`, the button shows `unavailable` and `showAlert()`s instead of calling the API. This is exactly how the user requirement "design how the plugin surfaces mmake not running" is met: a dimmed icon + "mmake off" title at rest, and an alert if pressed while off.

The client caches the resolved handshake and re-resolves on: PI open, first `onWillAppear`, SSE disconnect, and a low-frequency `setInterval` heartbeat (e.g. 5s) while any action is visible.

---

## 6. Favorites in the Property Inspector (the datasource flow)

The PI (`ui/inspector.html`) uses sdpi-components with a `cellId` select bound to a datasource:

```html
<sdpi-item label="Target">
  <sdpi-select setting="cellId" datasource="getFavorites" loading="Loading favorites…"></sdpi-select>
</sdpi-item>
```

When the select needs data it sends a `getFavorites` payload to the plugin → the plugin's `onSendToPlugin` handler builds the list and replies via `sendToPropertyInspector` with a `DataSourceResult` ([sdpi datasource](https://sdpi-components.dev/docs/helpers/data-source)). The plugin builds the list by **merging** (Phase 2 §5):

1. **File spine (always available):** read `config.json` favorites; for each `path::cellID`, parse → `{ value: cellId, label: "<repo> › <target>" }`. Works even when `mmake` is **off**, so the developer can configure buttons anytime.
2. **Listener enrichment (when on):** if `available`, `GET /v1/favorites` → for each matching `cellId`, upgrade `label` (use `description` when present), and tag stale ones. Items where `resolves === false` are shown disabled with a "(stale)" suffix (`disabled: true` in the `DataSourceItem`).

```ts
// onSendToPlugin (excerpt)
if (ev.payload?.event === "getFavorites") {
  const items = await buildFavoriteItems();      // file ∪ listener
  streamDeck.ui.current?.sendToPropertyInspector({
    event: "getFavorites",
    items, // DataSourceResult: [{ value, label, disabled? } | { label, children:[…] }]
  });
}
```

Optionally items are grouped by repo using sdpi `ItemGroup` (`{ label: repo, children: [...] }`) for long lists.

---

## 7. Live button state (SSE push + reconcile)

A single shared `ListenerClient` owns **one** SSE connection to `GET /v1/events` (not one per button — many actions can target the same `cellId`). `state/registry.ts` maps `cellId → Set<actionContext>`; on each SSE `state`/`snapshot` event the registry applies the visual mapping (§4.1) to every action instance bound to that `cellId`.

- **On `onWillAppear`:** register the instance's `(context, cellId)`; ensure the SSE connection (open it if first visible action); immediately paint from the last-known snapshot (or `unavailable` if off).
- **On `snapshot` event:** repaint all registered instances from authoritative state (handles missed events / reconnect — Phase 2 events are best-effort).
- **On `state` event:** repaint the instances bound to that `cellId`.
- **On SSE disconnect / keep-alive timeout:** mark everything `unavailable`, attempt re-resolve + reconnect with backoff.
- **On `onWillDisappear`:** unregister; if no actions remain visible, close the SSE connection (the listener unsubscribes its channel per Phase 2 §4.3).

This is **push-primary with snapshot-reconcile**, chosen over pure polling because Phase 2 already provides SSE and it gives instant button feedback; the periodic re-resolve heartbeat (§5) is the only polling and exists solely for liveness/"is mmake still up."

---

## 8. manifest.json (shape)

```json
{
  "$schema": "https://schemas.elgato.com/streamdeck/plugins/manifest.json",
  "UUID": "com.calebroseland.mmake",
  "Name": "mmake",
  "Version": "1.0.0.0",
  "Author": "calebroseland",
  "Description": "Run, stop, and dismiss mmake targets from your Stream Deck.",
  "Icon": "imgs/plugin/marketplace",
  "SDKVersion": 2,
  "Software": { "MinimumVersion": "6.6" },
  "Nodejs": { "Version": "20" },
  "CodePath": "bin/plugin.js",
  "OS": [
    { "Platform": "mac", "MinimumVersion": "12" },
    { "Platform": "windows", "MinimumVersion": "10" }
  ],
  "Actions": [
    {
      "UUID": "com.calebroseland.mmake.run",
      "Name": "Run target",
      "Tooltip": "Run an mmake favorite",
      "Icon": "imgs/actions/run/icon",
      "Controllers": ["Keypad"],
      "PropertyInspectorPath": "ui/inspector.html",
      "States": [
        { "Image": "imgs/actions/run/idle", "TitleAlignment": "bottom" },
        { "Image": "imgs/actions/run/running", "TitleAlignment": "bottom" }
      ]
    },
    {
      "UUID": "com.calebroseland.mmake.stop",
      "Name": "Stop target",
      "Icon": "imgs/actions/stop/icon",
      "Controllers": ["Keypad"],
      "PropertyInspectorPath": "ui/inspector.html",
      "States": [{ "Image": "imgs/actions/stop/idle" }, { "Image": "imgs/actions/stop/running" }]
    },
    {
      "UUID": "com.calebroseland.mmake.dismiss",
      "Name": "Dismiss target",
      "Icon": "imgs/actions/dismiss/icon",
      "Controllers": ["Keypad"],
      "PropertyInspectorPath": "ui/inspector.html",
      "States": [{ "Image": "imgs/actions/dismiss/idle" }, { "Image": "imgs/actions/dismiss/present" }]
    }
  ]
}
```

Field names per the [Manifest reference](https://docs.elgato.com/streamdeck/sdk/references/manifest/). `Version` is the 4-part Elgato format (`major.minor.patch.build`) and is plugin-owned (this is NOT the mmake Go binary version, and is unrelated to the project's "never hand-bump plugin.json version" rule which concerns *Mattermost server plugins*, not Elgato plugins — noted to avoid confusion).

---

## 9. End-to-end flow (Run)

```
PI open ─► read config.json favorites ─► (if listener available) GET /v1/favorites ─► populate <sdpi-select>
user picks cellId ─► setSettings({cellId}) ─► plugin onDidReceiveSettings ─► register, paint state
keyDown on Run ─► ListenerClient.resolve()
                  ├─ not available ─► setImage(dimmed)+showAlert("mmake off")
                  └─ available ─► POST /v1/run {cellId} (Bearer token)
                                   ├─ 200 {state:"running"} ─► (SSE will also push) setState(1)+green
                                   └─ 409 already_running ─► showAlert (already up)
SSE event: state {cellId, "exited", 0} ─► registry repaints ─► showOk()/setState(0)
SSE event: state {cellId, "failed"} ─► setImage(red ✗)+showAlert()
mmake quits ─► SSE drops + listener.json removed ─► all buttons ─► unavailable
```

---

## 10. Security & robustness (client side)

- Reads `token` from `listener.json` (0600, owned by the user) and sends it as `Authorization: Bearer` on every request including the SSE `GET`. Never logs the token.
- Talks only to `127.0.0.1` from `listener.json`'s `url`; rejects any non-loopback host in the handshake file (defensive — refuse to send the token off-box).
- All `fetch` calls time-bounded (`AbortController`, ~3s) so a wedged listener can't hang the plugin; failures → `unavailable`, never an unhandled rejection.
- Tolerates missing/garbled `config.json` and `listener.json` (empty favorites / `not-running`), never throwing out of an action handler.

---

## 11. Phase 1 / Phase 2 dependency flags (for the human)

1. **Hard dependency on Phase 2 being built first** — the plugin is inert without `/v1/*` and `listener.json`. Sequence: Phase 2 → Phase 3.
2. **Frozen favorites format is sufficient for offline enumeration** — labels are derived from `path::cellID`; npm-ness/descriptions/staleness come from the live `/v1/favorites`. **No Phase 1 favorites-format change is required.** (The only thing that would force one is wanting npm/labels offline — explicitly deferred, see Phase 2 §5/§10.)
3. **Config-dir contract** — the plugin hardcodes the same XDG resolution as Go (`$XDG_CONFIG_HOME/mmake` → `~/.config/mmake`). If Phase 1's config-dir decision ever changes, both sides change together (another reason for the one-repo layout, §3).
4. **No Phase 1 source edits** from Phase 3.
