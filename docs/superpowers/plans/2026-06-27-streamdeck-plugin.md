# mmake Stream Deck Plugin (Phase 3) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. Use TDD (Vitest) for the pure client/state modules; use scaffolding steps for the SDK/manifest/UI pieces.

**Goal:** Ship an Elgato Stream Deck plugin (TypeScript) with **Run / Stop / Dismiss** actions that drive the Phase 2 `mmake` listener, populate button targets from the favorites JSON, reflect live process state, and clearly show "mmake not running."

**Architecture:** A `streamdeck-plugin/` subdirectory inside the `mmake` repo. Three `SingletonAction` classes (`@elgato/streamdeck` v2). A shared `ListenerClient` (discovery via `~/.config/mmake/listener.json`, HTTP via global `fetch`, live state via one SSE connection). Favorites read directly from `~/.config/mmake/config.json` and enriched via `GET /v1/favorites`. Property Inspector uses sdpi-components with the datasource pattern. See spec.

**Tech Stack:** Node.js 24 (dev) / runtime `Nodejs.Version` `"20"`; TypeScript; `@elgato/streamdeck` `^2.0.0`; `@elgato/cli`; Vitest; rollup (CLI default). No browser framework — PI is static HTML + sdpi-components CDN/bundle.

**Spec:** `docs/superpowers/specs/2026-06-25-streamdeck-plugin-design.md` (and the Phase 2 protocol it depends on).

## Global Constraints

- **Prerequisite: Phase 2 is implemented and runnable** (`mmake` writes `~/.config/mmake/listener.json` and serves `/v1/*`). The plugin is inert without it. Verify by running `mmake` and `curl`ing `/v1/ping` before integration testing.
- Plugin lives in `streamdeck-plugin/` inside `/Users/calebroseland/Sources/github-mattermost/mmake`. The Go toolchain must remain unaffected (no `.go` files here; add Node artifacts to `.gitignore`).
- Plugin UUID: `com.calebroseland.mmake`; action UUIDs `com.calebroseland.mmake.{run,stop,dismiss}`. The built bundle dir is `com.calebroseland.mmake.sdPlugin/`.
- Manifest (CORRECTED from the actual scaffolded template in Task 1 — the planner's "SDKVersion 2 / 6.6 / Node 20" was stale): `SDKVersion` **3**, `Software.MinimumVersion` **`"7.1"`**, `Nodejs.Version` **`"24"`**, OS `MinimumVersion` mac `"12"` / windows `"10"`. The npm lib `@elgato/streamdeck` resolves to `2.1.0` (a different version scheme from the manifest `SDKVersion`). Do NOT downgrade these to the stale values; the template is authoritative.
- The plugin **never** spawns Make/npm/tmux and never starts `mmake`; it only calls the listener.
- The plugin **never writes** `config.json`; it only reads favorites.
- Config-dir resolution must mirror the Go side exactly: `$XDG_CONFIG_HOME/mmake` if set, else `~/.config/mmake` (and on Windows match wherever Phase 2 writes — confirm with Phase 2's `config.Dir()` before assuming; if Phase 2 is POSIX-only for now, document Windows as unsupported in v1).
- The bearer token is read from `listener.json` and sent on every request (including SSE); never logged.
- All `fetch` calls are time-bounded via `AbortController` (~3s); handlers never throw uncaught.
- **Identifier model (verified against the shipped Phase 2 listener — overrides any inline text below that says otherwise):**
  - **cellID** (the favorites key, also a button's `settings.cellId`): make → `"<repoName>:<target>"`; npm → `"<repoName>:npm:<target>"` (note the `npm:` infix). `repoName` is path-derived (`/`-separated, no colons); npm targets MAY contain colons (`test:unit`). Parse a cellID by splitting on the **FIRST** `:` → repoName + remainder; if remainder starts with `npm:` it is npm (target = remainder after `npm:`), else make (target = remainder). NEVER split on the last `:`.
  - **processID** (the manager key, and `ProcessDTO.id`, and the `processId` field in SSE `state` events + `FavoriteDTO`): always `"<repoName>:<target>"`, no `npm:` infix. For npm, `processId != cellId`.
  - **Verb requests:** ALL three verbs (`/v1/run`, `/v1/stop`, `/v1/dismiss`) take the body `{"cellId": "<cellID>"}`. There is NO `{"id":...}` body — the listener maps cellID→processID server-side. The client sends the button's cellId for run, stop, AND dismiss.
  - **State correlation:** SSE `snapshot` (array of `ProcessDTO`, keyed by `.id` = processID) and SSE `state` events (`{processId, state, exitCode}`) are keyed by **processID**, NOT cellID. The state registry MUST be keyed by processID. A button registers under `processIdForCell(cellId)` (compute: first-colon split, drop a leading `npm:` from the remainder, rejoin `repoName + ":" + target`) so its visual updates when state arrives. The button still uses its cellId for the verb calls. (Equivalently, the plugin may read `processId` from `GET /v1/favorites`, but computing it locally works offline and is required for buttons whose favorite isn't in the live list.)
- Conventional commits; no AI attribution; one-line context footer. Commit inside the mmake repo.

---

### Task 1: Scaffold the plugin with the Elgato CLI

**Files:** creates `streamdeck-plugin/` tree (manifest, `src/plugin.ts`, sample action, `package.json`, `tsconfig.json`, rollup config, `*.sdPlugin/`).

- [ ] **Step 1: Scaffold the project.** `streamdeck create` is an INTERACTIVE wizard and cannot be driven non-interactively by an automated agent. First check whether the CLI supports non-interactive flags: `npx @elgato/cli@latest create --help` (and `npx @elgato/cli@latest --help`). If non-interactive flags exist (e.g. name/author/uuid), use them. **Otherwise scaffold manually** (deterministic, no wizard):
  - `mkdir -p streamdeck-plugin && cd streamdeck-plugin`
  - `npm init -y`, then `npm install @elgato/streamdeck@^2.0.0` and devDeps `typescript`, `vitest`, `rollup`, `@rollup/plugin-typescript`, `@rollup/plugin-node-resolve`, `@rollup/plugin-commonjs`, `tslib`, `@tsconfig/node20` (or set `target`/`module` manually).
  - Create `tsconfig.json` (ESNext modules, `moduleResolution: "Bundler"` or `"NodeNext"`, `strict: true`, `outDir` unused since rollup bundles, `target: "es2022"`).
  - Create `rollup.config.mjs` bundling `src/plugin.ts` → `com.calebroseland.mmake.sdPlugin/bin/plugin.js` (format `cjs` or `esm` per what the manifest's `Nodejs` runtime expects — SDK v2 plugins run under Node; use the format the `@elgato/streamdeck` docs/examples use; node-resolve + commonjs + typescript plugins).
  - Create `com.calebroseland.mmake.sdPlugin/manifest.json` (minimal stub now; finalized in Task 8), `src/plugin.ts` (a minimal `streamDeck.connect()` for now), and a placeholder action to be replaced in Task 6.
  - Add npm scripts: `"build": "rollup -c"`, `"watch": "rollup -c -w"`, `"test": "vitest run"`.
  Cross-check the exact toolchain/format against the live SDK docs (https://docs.elgato.com/streamdeck/sdk/introduction/getting-started/) and the `@elgato/streamdeck` package's own README/examples (you have npm registry access — `npm view @elgato/streamdeck`), since the template's bundler config is the source of truth. If you cannot produce a working bundle config after a reasonable attempt, STOP and report BLOCKED with what you tried — do not ship a broken build.

- [ ] **Step 2: Pin versions.** In `streamdeck-plugin/package.json` ensure `"@elgato/streamdeck": "^2.0.0"`; add devDeps `vitest`, `typescript`, and the rollup toolchain the template uses. Add scripts: `"build"`, `"watch"` (from template), and `"test": "vitest run"`.

- [ ] **Step 3: gitignore Node artifacts.** Append to the repo-root `.gitignore`:

```
streamdeck-plugin/node_modules/
streamdeck-plugin/*.sdPlugin/bin/
streamdeck-plugin/*.sdPlugin/logs/
```

- [ ] **Step 4: Build the scaffold to confirm toolchain.**

```bash
cd streamdeck-plugin && npm install && npm run build
```
Expected: `com.calebroseland.mmake.sdPlugin/bin/plugin.js` produced, no errors. Confirm `go build ./...` from the repo root still works (Node subtree is invisible to Go).

- [ ] **Step 5: Commit.**

```bash
cd /Users/calebroseland/Sources/github-mattermost/mmake
git add -A && git commit -m "feat(streamdeck): scaffold mmake Stream Deck plugin

Generated with @elgato/cli (SDK 2.0.0). Adds streamdeck-plugin/ subtree;
Node artifacts gitignored.

Context: phase 3 plugin, task 1."
```

---

### Task 2: Config-dir + favorites + handshake readers (TDD, Vitest)

Pure file/parse modules, fully unit-testable with temp dirs.

**Files:**
- Create: `src/client/paths.ts`, `src/client/favorites.ts`, `src/client/handshake.ts`
- Create tests: `src/client/paths.test.ts`, `src/client/favorites.test.ts`, `src/client/handshake.test.ts`

**Interfaces:**
- `paths.ts`: `export function configDir(env = process.env): string` → `$XDG_CONFIG_HOME/mmake` or `~/.config/mmake`; `export const favoritesPath = () => join(configDir(), "config.json")`; `export const handshakePath = () => join(configDir(), "listener.json")`.
- `favorites.ts`: `export type Favorite = { cellId: string; processId: string; path: string; repo: string; target: string; isNpm: boolean; label: string }`; `export async function readFavorites(): Promise<Favorite[]>` — read `config.json`, parse `favorites: string[]`, split each on the FIRST `"::"` → `path` + `cellId`, then parse the cellId per the Identifier model (split on the FIRST `:` → `repo` + remainder; if remainder starts with `npm:` then `isNpm=true`, `target = remainder.slice(4)`, else `isNpm=false`, `target = remainder`); `processId = \`${repo}:${target}\``; `label = isNpm ? \`${repo} › ${target} (npm)\` : \`${repo} › ${target}\``. Missing/garbled file → `[]`. Also export `export function parseCellId(cellId: string): { repo: string; target: string; isNpm: boolean; processId: string }` and `export function processIdForCell(cellId: string): string` for reuse by the registry/service.
- `handshake.ts`: `export type Handshake = { protocol: number; pid: number; url: string; token: string; startedAt: string }`; `export async function readHandshake(): Promise<Handshake | null>` — read+parse `listener.json`, return `null` if absent/garbled or if `url` host isn't loopback (`127.0.0.1`/`localhost`).

- [ ] **Step 1: Failing tests.** `favorites.test.ts`:

```ts
import { describe, it, expect, beforeEach } from "vitest";
import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

describe("readFavorites", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "mmake-"));
    process.env.XDG_CONFIG_HOME = dir;
    mkdirSync(join(dir, "mmake"), { recursive: true });
  });

  it("parses a make favorite into repo/target/processId/label", async () => {
    writeFileSync(
      join(dir, "mmake", "config.json"),
      JSON.stringify({ favorites: ["server::server:run-server"] }),
    );
    const { readFavorites } = await import("./favorites.js");
    const favs = await readFavorites();
    expect(favs).toEqual([
      { cellId: "server:run-server", processId: "server:run-server", path: "server", repo: "server", target: "run-server", isNpm: false, label: "server › run-server" },
    ]);
  });

  it("parses an npm favorite: processId drops the npm: infix, target may contain colons", async () => {
    writeFileSync(
      join(dir, "mmake", "config.json"),
      JSON.stringify({ favorites: ["webapp::webapp:npm:test:unit"] }),
    );
    const { readFavorites } = await import("./favorites.js");
    const favs = await readFavorites();
    expect(favs).toEqual([
      { cellId: "webapp:npm:test:unit", processId: "webapp:test:unit", path: "webapp", repo: "webapp", target: "test:unit", isNpm: true, label: "webapp › test:unit (npm)" },
    ]);
  });

  it("returns [] when file missing", async () => {
    const { readFavorites } = await import("./favorites.js");
    expect(await readFavorites()).toEqual([]);
  });
});
```

Add `handshake.test.ts` (loopback url returns object; non-loopback returns null; absent returns null) and `paths.test.ts` (XDG override; HOME fallback).

Run: `cd streamdeck-plugin && npx vitest run` → red.

- [ ] **Step 2: Implement** the three modules. Use `node:fs/promises`, `node:os.homedir()`, `node:path.join`. For favorites, split on the **first** `"::"` (`indexOf`) for `path` vs `cellId`, then parse the cellId per the Identifier model: split on the **first** `:` (`cellId.indexOf(":")`) for `repo` + remainder; `isNpm = remainder.startsWith("npm:")`; `target = isNpm ? remainder.slice(4) : remainder`; `processId = \`${repo}:${target}\``. This matches the corrected Phase 2 §4.1 (first-colon + `npm:` prefix), so npm labels and the processId mapping are correct. `parseCellId`/`processIdForCell` are small pure exports used here and by Task 4/5.

- [ ] **Step 3:** `npx vitest run` green. Commit:

```bash
git add -A && git commit -m "feat(streamdeck): config-dir, favorites and handshake readers

Context: phase 3 plugin, task 2."
```

---

### Task 3: ListenerClient — discovery, availability, HTTP verbs (TDD)

**Files:**
- Create: `src/client/listener.ts`
- Create test: `src/client/listener.test.ts` (mock `fetch`)

**Interfaces:**
- `export type Availability = { status: "available"; handshake: Handshake } | { status: "not-running" } | { status: "version-mismatch"; got: number }`
- `class ListenerClient`:
  - `async resolve(): Promise<Availability>` — `readHandshake()`; null → `not-running`; else `GET {url}/v1/ping` with Bearer token (3s timeout) → 200 & `protocol===1` → `available`; protocol differs → `version-mismatch`; connect-refused/non-200 → `not-running`.
  - `async run(cellId): Promise<{ ok: boolean; alreadyRunning?: boolean }>` — `POST /v1/run` with body `{"cellId": cellId}`; success is HTTP 200 (`{"ok":true}`); map 409→`alreadyRunning`.
  - `async stop(cellId)` / `async dismiss(cellId)` — `POST /v1/stop|dismiss` with body `{"cellId": cellId}`. NOTE: all three verbs take the **cellId** (NOT a processId or an `{"id":...}` body); the listener resolves cellId→processID server-side. Returning `{ ok: boolean }`.
  - All verbs call `resolve()` first; if not `available`, return a sentinel `{ ok: false, unavailable: true }` and do **not** fetch the verb.
  - Private `authedFetch(path, init)` adds `Authorization: Bearer <token>` + `AbortController` timeout.

- [ ] **Step 1: Failing tests** with `vi.fn()` mocking global `fetch`:

```ts
import { describe, it, expect, vi, beforeEach } from "vitest";

describe("ListenerClient", () => {
  beforeEach(() => vi.restoreAllMocks());

  it("reports not-running when handshake absent", async () => {
    vi.mock("./handshake.js", () => ({ readHandshake: async () => null }));
    const { ListenerClient } = await import("./listener.js");
    expect((await new ListenerClient().resolve()).status).toBe("not-running");
  });

  it("runs with bearer token when available", async () => {
    vi.mock("./handshake.js", () => ({
      readHandshake: async () => ({ protocol: 1, pid: 1, url: "http://127.0.0.1:9", token: "T", startedAt: "" }),
    }));
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ protocol: 1, name: "mmake" }) }) // ping
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ ok: true }) }); // run (listener returns {"ok":true})
    vi.stubGlobal("fetch", fetchMock);
    const { ListenerClient } = await import("./listener.js");
    const res = await new ListenerClient().run("a:b");
    expect(res.ok).toBe(true);
    const runCall = fetchMock.mock.calls[1];
    expect(runCall[1].headers.Authorization).toBe("Bearer T");
  });
});
```

(Adjust `vi.mock` ordering per Vitest hoisting; the assertions on token + availability are the contract.)

Run → red.

- [ ] **Step 2: Implement `listener.ts`.** Use global `fetch`; `AbortController` with `setTimeout(…, 3000)`; clear the timer in `finally`. Treat any thrown fetch error as `not-running`/unavailable.

- [ ] **Step 3:** `npx vitest run` green. Commit:

```bash
git add -A && git commit -m "feat(streamdeck): ListenerClient discovery and Run/Stop/Dismiss verbs

Context: phase 3 plugin, task 3."
```

---

### Task 4: State registry + SSE consumer (TDD for registry; manual for SSE wiring)

**Files:**
- Create: `src/state/registry.ts`, `src/client/events.ts`
- Create test: `src/state/registry.test.ts`

**Interfaces:**
- `registry.ts`: maps **`processId` → Set<{ context, applyVisual(state) }>`** (keyed by processID, because SSE `state`/`snapshot` are keyed by processID — see Identifier model). `register(processId, instance)`, `unregister(processId, context)`, `applyState(processId, state)`, `applyAll(snapshot: {id,state}[])` (iterate, `applyState(p.id, p.state)`), `markAllUnavailable()`. The "visual" is injected (so it's testable without the SDK). NOTE: callers (the service) translate a button's cellId to its processId via `processIdForCell(cellId)` BEFORE calling register/unregister — the registry never sees a cellId.
- `events.ts`: `class EventStream { start(handshake, onSnapshot, onState, onClosed): void; stop(): void }` — opens `GET {url}/v1/events` via `fetch` with Bearer token and a streamed body reader; parses SSE frames (`event:`/`data:` lines, blank-line dispatch); `onSnapshot(processes: {id,state}[])` from the `snapshot` event's `processes` array; `onState({processId, state, exitCode})` from each `state` event; on read error / stream end calls `onClosed`. Reconnect/backoff lives in the caller (the shared client in Task 5).

- [ ] **Step 1: Failing test** for the registry only (pure):

```ts
import { describe, it, expect, vi } from "vitest";
import { Registry } from "./registry.js";

it("applies state to all instances bound to a processId", () => {
  const r = new Registry();
  const a = { context: "a", applyVisual: vi.fn() };
  const b = { context: "b", applyVisual: vi.fn() };
  // Both buttons target the same processId (e.g. an npm favorite whose
  // cellId is "webapp:npm:build" registers under processId "webapp:build").
  r.register("webapp:build", a);
  r.register("webapp:build", b);
  r.applyState("webapp:build", "running");
  expect(a.applyVisual).toHaveBeenCalledWith("running");
  expect(b.applyVisual).toHaveBeenCalledWith("running");
});
```

- [ ] **Step 2: Implement** `registry.ts` (Map of Sets) and `events.ts` (SSE parser over `response.body!.getReader()` + `TextDecoder`, line-buffered). For SSE parsing, accumulate until a blank line, then dispatch the `event:`/`data:` pair.

- [ ] **Step 3:** `npx vitest run` green (registry). SSE parser may have a small unit test feeding it synthetic chunks. Commit:

```bash
git add -A && git commit -m "feat(streamdeck): state registry and SSE event consumer

Context: phase 3 plugin, task 4."
```

---

### Task 5: Shared client singleton (discovery heartbeat + SSE lifecycle)

Glue: one `MmakeService` that owns the `ListenerClient`, the `Registry`, the `EventStream`, the availability heartbeat, and reconnect/backoff. Actions use this singleton.

**Files:**
- Create: `src/state/service.ts`

**Interfaces:**
- `class MmakeService` (module-level singleton `export const service = new MmakeService()`):
  - `ensureConnected()` — idempotent; resolves availability, opens SSE if available and not already open.
  - `register(cellId, instance)` / `unregister(cellId, context)` → translate via `processIdForCell(cellId)` and delegate to `Registry.register(processId, instance)` / `unregister(processId, context)`; opens SSE on first registration, closes when last unregisters. (The button keeps its cellId for verb calls; the registry is keyed by processId for state correlation.)
  - SSE `onSnapshot` → `registry.applyAll`; `onState` → `registry.applyState`; `onClosed` → `registry.markAllUnavailable()` + schedule reconnect (exponential backoff, cap ~10s).
  - A `setInterval` heartbeat (5s) while ≥1 instance is registered: re-`resolve()`; on transition off→on, (re)open SSE; on on→off, `markAllUnavailable`.
  - `run/stop/dismiss(cellId)` → delegate to `ListenerClient`.

- [ ] **Step 1: Implement** `service.ts`. Keep it thin; the testable logic already lives in Tasks 3–4. A light Vitest test can assert "register opens SSE once; second register reuses it" by injecting a fake `EventStream`.

- [ ] **Step 2:** `npm run build` to typecheck. Commit:

```bash
git add -A && git commit -m "feat(streamdeck): shared service with heartbeat and SSE lifecycle

Context: phase 3 plugin, task 5."
```

---

### Task 6: The three actions (Run / Stop / Dismiss)

**Files:**
- Create: `src/actions/run.ts`, `src/actions/stop.ts`, `src/actions/dismiss.ts`
- Modify: `src/plugin.ts` (register all three, then `streamDeck.connect()`)
- Create: `src/visual.ts` (state → `setState/setImage/setTitle/showOk/showAlert` mapping, shared by all actions)

**Interfaces (SDK v2):** each action extends `SingletonAction<Settings>`, decorated `@action({ UUID: "com.calebroseland.mmake.run" })` etc. `type Settings = { cellId?: string; label?: string }`.

`run.ts` skeleton (the others mirror it with their verb):

```ts
import { action, SingletonAction, type KeyDownEvent, type WillAppearEvent, type WillDisappearEvent } from "@elgato/streamdeck";
import { service } from "../state/service.js";
import { applyVisual } from "../visual.js";

type Settings = { cellId?: string; label?: string };

@action({ UUID: "com.calebroseland.mmake.run" })
export class RunAction extends SingletonAction<Settings> {
  override async onWillAppear(ev: WillAppearEvent<Settings>): Promise<void> {
    const cellId = ev.payload.settings.cellId;
    if (!cellId) { await ev.action.setTitle("Pick target"); return; }
    service.register(cellId, { context: ev.action.id, applyVisual: (s) => applyVisual(ev.action, s) });
    await service.ensureConnected();
  }
  override onWillDisappear(ev: WillDisappearEvent<Settings>): void {
    const cellId = ev.payload.settings.cellId;
    if (cellId) service.unregister(cellId, ev.action.id);
  }
  override async onKeyDown(ev: KeyDownEvent<Settings>): Promise<void> {
    const cellId = ev.payload.settings.cellId;
    if (!cellId) { await ev.action.showAlert(); return; }
    const res = await service.run(cellId);
    if (!res.ok) await ev.action.showAlert();         // unavailable → "mmake off"
    else if (res.alreadyRunning) await ev.action.showOk();
    // running visual will also arrive via SSE state event
  }
}
```

`visual.ts` implements the spec §4.1 mapping using `setState(0|1)`, `setImage(dataUriOrPath)`, `setTitle`, `showOk`, `showAlert`. (Method names per https://docs.elgato.com/streamdeck/sdk/guides/actions/ .)

- [ ] **Step 1:** Implement the three actions, `visual.ts`, and register in `plugin.ts`:

```ts
import streamDeck from "@elgato/streamdeck";
import { RunAction } from "./actions/run.js";
import { StopAction } from "./actions/stop.js";
import { DismissAction } from "./actions/dismiss.js";

streamDeck.actions.registerAction(new RunAction());
streamDeck.actions.registerAction(new StopAction());
streamDeck.actions.registerAction(new DismissAction());
streamDeck.connect(); // MUST be last
```

- [ ] **Step 2:** `npm run build` — typecheck clean. Commit:

```bash
git add -A && git commit -m "feat(streamdeck): Run/Stop/Dismiss actions with live visual state

Context: phase 3 plugin, task 6."
```

---

### Task 7: Property Inspector (favorites datasource)

**Files:**
- Create: `com.calebroseland.mmake.sdPlugin/ui/inspector.html`
- Modify: each action — add `onSendToPlugin` to serve the `getFavorites` datasource.

- [ ] **Step 1: Inspector HTML** using sdpi-components (template includes the script tag). The select binds to the datasource:

```html
<!DOCTYPE html>
<html><head>
  <script src="https://cdn.jsdelivr.net/npm/@sdpi/components"></script>
</head><body>
  <sdpi-item label="Target">
    <sdpi-select setting="cellId" datasource="getFavorites" loading="Loading favorites…"></sdpi-select>
  </sdpi-item>
</body></html>
```

Set `PropertyInspectorPath: "ui/inspector.html"` in each action in `manifest.json` (Task 8). (Datasource pattern: https://sdpi-components.dev/docs/helpers/data-source , https://docs.elgato.com/streamdeck/sdk/guides/ui/ .)

- [ ] **Step 2: Datasource handler** — add to a shared base or each action's `onSendToPlugin`:

```ts
override async onSendToPlugin(ev): Promise<void> {
  if (ev.payload?.event !== "getFavorites") return;
  const items = await buildFavoriteItems();   // file favorites ∪ listener enrichment
  await streamDeck.ui.current?.sendToPropertyInspector({ event: "getFavorites", items });
}
```

`buildFavoriteItems()` (new `src/client/favoriteItems.ts`): `readFavorites()` for the spine; if `service` resolves `available`, `GET /v1/favorites` and merge by `cellId` — upgrade `label` to include `description`, set `disabled: true` + `(stale)` suffix when `resolves === false`. Returns `{ value: cellId, label, disabled? }[]` (a `DataSourceResult`; optionally grouped by repo as `{ label, children }`).

- [ ] **Step 3:** Unit-test `buildFavoriteItems` merge logic (Vitest, mock readFavorites + fetch). `npm run build`. Commit:

```bash
git add -A && git commit -m "feat(streamdeck): property inspector with favorites datasource

Reads config.json favorites (offline) and enriches via GET /v1/favorites
when mmake is running.

Context: phase 3 plugin, task 7."
```

---

### Task 8: Manifest finalization + assets

**Files:**
- Modify: `com.calebroseland.mmake.sdPlugin/manifest.json`
- Create: `imgs/` icons (plugin marketplace icon, per-action idle/running/present icons; provide simple placeholder SVG→PNG if final art isn't ready, sized per Elgato spec: 20x20@2x action list icons, 72x72@2x key images, 28x28 category).

- [ ] **Step 1:** Replace the manifest `Actions` with the three actions (UUIDs `com.calebroseland.mmake.{run,stop,dismiss}`, `Controllers: ["Keypad"]`, `States` with idle/running images, `PropertyInspectorPath: "ui/inspector.html"`, `Tooltip`s). KEEP the scaffolded top-level values from Task 1: `SDKVersion: 3`, `Software.MinimumVersion: "7.1"`, `Nodejs.Version: "24"`, `CodePath: "bin/plugin.js"`, OS mac `"12"` (+ windows `"10"` if supported), and a `Version` (`"1.0.0.0"`). Do NOT change SDKVersion/MinimumVersion/Nodejs to older values.

- [ ] **Step 2:** Add the icon assets referenced by the manifest and `visual.ts`. Validate paths exist (Stream Deck fails silently on missing images).

- [ ] **Step 3:** `streamdeck validate` (CLI lints the manifest) if available; else `npm run build` and confirm no schema complaints. Commit:

```bash
git add -A && git commit -m "feat(streamdeck): finalize manifest and action assets

Context: phase 3 plugin, task 8."
```

---

### Task 9: End-to-end manual verification on hardware/emulator

> **This task CANNOT be run by an automated agent — it requires the Stream Deck desktop app + a physical/virtual device and an interactive `mmake` TUI.** It is the USER's manual verification step. The automated pipeline ends at Task 8 (build + manifest validate) and Task 11's non-hardware gate. Leave this task's steps as a documented checklist for the user to execute on their machine; record results in the PR.

**Prerequisite:** Stream Deck app 6.6+ installed; Phase 2 `mmake` runnable.

- [ ] **Step 1: Link + run the plugin in dev.**

```bash
cd streamdeck-plugin
npm run watch         # builds, links into Stream Deck, auto-restarts on change
# or: streamdeck link com.calebroseland.mmake.sdPlugin  (then npm run build)
```

- [ ] **Step 2: Start mmake** in a real project (so `listener.json` exists and favorites are populated). Add at least one favorite in the TUI first if none exist.

- [ ] **Step 3: Configure a Run button.** Drag the Run action onto a key, open the PI → the `getFavorites` dropdown lists your favorites (verify offline-capability by also opening the PI with `mmake` **stopped** — the list still populates from `config.json`). Pick a target.

- [ ] **Step 4: Verify the loop.**
  - With mmake running: press Run → button goes running (green/state 1); the **TUI grid shows the same process start** (validates the single shared `Manager` and the `StartedMsg` nudge from Phase 2 Task 1); on completion the button shows ✓/idle, on failure ✗ + alert.
  - Press Stop / Dismiss buttons targeting the same cellId → process stops / disappears, reflected on buttons and in the TUI.
  - Quit mmake (q) → within the heartbeat interval all buttons flip to "mmake off"; pressing one shows an alert and does nothing.
  - Restart mmake → buttons recover to live state via re-resolve + SSE snapshot.

- [ ] **Step 5: Record results** in the PR description (what was tested, on what hardware/emulator). Commit any fixes:

```bash
git add -A && git commit -m "fix(streamdeck): address issues found in hardware verification

Context: phase 3 plugin, task 9."
```

---

### Task 10: Plugin README + packaging notes

**Files:**
- Create: `streamdeck-plugin/README.md`

- [ ] **Step 1:** Document: prerequisites (mmake running, Stream Deck 6.6+), install (`streamdeck install` of the packed plugin, or dev `npm run watch`), how favorites map to buttons, the three actions, the "mmake not running" behavior, and the dependency on the Phase 2 listener protocol (`docs/listener-protocol.md`).
- [ ] **Step 2: Packaging.** Note the distribution path: `streamdeck pack com.calebroseland.mmake.sdPlugin` → `.streamDeckPlugin` artifact for the Marketplace; this is **independent** of the Go binary's GoReleaser flow (different release cadence; see spec §3). Do not couple to the Go `Makefile`.
- [ ] **Step 3:** Commit:

```bash
git add -A && git commit -m "docs(streamdeck): plugin README and packaging notes

Context: phase 3 plugin, task 10."
```

---

### Task 11: Verification gate

- [ ] `cd streamdeck-plugin && npm run build` — clean typecheck + bundle.
- [ ] `npx vitest run` — all unit tests green (paths, favorites, handshake, listener, registry, favoriteItems).
- [ ] Manifest validates (`streamdeck validate` or schema check).
- [ ] Repo-root `go build ./...` still clean (Node subtree did not affect Go).
- [ ] Manual E2E (Task 9) passed and recorded.

---

## Sequencing & dependencies

Task 1 (scaffold) → 2 (readers) → 3 (client) → 4 (registry/SSE) → 5 (service) → 6 (actions) → 7 (PI) → 8 (manifest/assets) → 9 (E2E) → 10 (docs) → 11 (gate). Tasks 2–5,7 are Vitest-testable in isolation; 6,8,9 require the SDK/Stream Deck app. **Phase 2 must be merged and runnable before Task 9** (and before any meaningful manual test from Task 6 onward).

## Cross-phase dependency flags (for the human)

- **Build order is Phase 2 → Phase 3** (hard). The plugin is inert without the listener.
- **No Phase 1 favorites-format change required** — labels derive from the frozen `path::cellID`; npm/description/staleness come from the live `/v1/favorites`. (Deferred option only: offline npm/labels would need a Phase 1 additive field — not needed here.)
- **Windows support is gated on Phase 2's config-dir behavior** — confirm `config.Dir()` resolves correctly on Windows (or scope v1 to macOS) before claiming cross-platform.
