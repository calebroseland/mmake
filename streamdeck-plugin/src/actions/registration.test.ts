/**
 * Unit tests for registration.ts
 *
 * Verifies:
 *   - syncRegistration registers the first cellId
 *   - syncRegistration(a, fn, "y") after "x" unregisters x AND registers y (Bug 2 fix)
 *   - syncRegistration(a, fn, undefined) unregisters without registering
 *   - Repeated same cellId is a no-op (no extra register/unregister calls)
 *   - clearRegistration unregisters and forgets
 *   - currentCellId reflects the current registered cellId
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

// ── Mock service ──────────────────────────────────────────────────────────────

// We must mock the module BEFORE importing registration so that registration.ts
// picks up the mock when it does `import { service } from "../state/service.js"`.

vi.mock("../state/service.js", () => {
  const register = vi.fn();
  const unregister = vi.fn();
  const ensureConnected = vi.fn().mockResolvedValue(undefined);
  const service = { register, unregister, ensureConnected };
  return { service, MmakeService: vi.fn() };
});

// ── Import after mocking ──────────────────────────────────────────────────────

import { service } from "../state/service.js";
import { clearRegistration, currentCellId, syncRegistration } from "./registration.js";

// ── Helpers ───────────────────────────────────────────────────────────────────

function makeAction(id: string) {
  return { id } as { id: string };
}

// Reset mock call history AND the module-level `registered` map between tests.
// We reset the map by calling clearRegistration for every known id; alternatively
// we reset via the module itself. The simplest approach: use a fresh module
// import per test suite isn't feasible with Vitest module caching, so instead
// we reset the service mocks and call clearRegistration for all ids used.

beforeEach(() => {
  vi.mocked(service.register).mockClear();
  vi.mocked(service.unregister).mockClear();
  vi.mocked(service.ensureConnected).mockClear();
});

// ── Tests ─────────────────────────────────────────────────────────────────────

describe("syncRegistration", () => {
  it("registers the first cellId for an action", () => {
    const action = makeAction("ctx-reg-first");
    const applyVisual = vi.fn();

    syncRegistration(action, applyVisual, "repo:build");

    expect(service.register).toHaveBeenCalledOnce();
    expect(service.register).toHaveBeenCalledWith("repo:build", {
      context: "ctx-reg-first",
      applyVisual,
    });
    expect(service.unregister).not.toHaveBeenCalled();
    expect(service.ensureConnected).toHaveBeenCalledOnce();

    // Cleanup
    clearRegistration(action.id);
  });

  it("unregisters old cellId AND registers new when cellId changes (Bug 2 fix)", () => {
    const action = makeAction("ctx-reg-change");
    const applyVisual = vi.fn();

    syncRegistration(action, applyVisual, "repo:build");
    vi.mocked(service.register).mockClear();
    vi.mocked(service.unregister).mockClear();
    vi.mocked(service.ensureConnected).mockClear();

    syncRegistration(action, applyVisual, "repo:test");

    expect(service.unregister).toHaveBeenCalledOnce();
    expect(service.unregister).toHaveBeenCalledWith("repo:build", "ctx-reg-change");

    expect(service.register).toHaveBeenCalledOnce();
    expect(service.register).toHaveBeenCalledWith("repo:test", {
      context: "ctx-reg-change",
      applyVisual,
    });

    expect(service.ensureConnected).toHaveBeenCalledOnce();

    // Cleanup
    clearRegistration(action.id);
  });

  it("unregisters without registering when nextCellId is undefined", () => {
    const action = makeAction("ctx-reg-clear");
    const applyVisual = vi.fn();

    syncRegistration(action, applyVisual, "repo:build");
    vi.mocked(service.register).mockClear();
    vi.mocked(service.unregister).mockClear();
    vi.mocked(service.ensureConnected).mockClear();

    syncRegistration(action, applyVisual, undefined);

    expect(service.unregister).toHaveBeenCalledOnce();
    expect(service.unregister).toHaveBeenCalledWith("repo:build", "ctx-reg-clear");
    expect(service.register).not.toHaveBeenCalled();
    expect(service.ensureConnected).not.toHaveBeenCalled();
  });

  it("is a no-op when the cellId does not change", () => {
    const action = makeAction("ctx-reg-noop");
    const applyVisual = vi.fn();

    syncRegistration(action, applyVisual, "repo:build");
    vi.mocked(service.register).mockClear();
    vi.mocked(service.unregister).mockClear();
    vi.mocked(service.ensureConnected).mockClear();

    syncRegistration(action, applyVisual, "repo:build");

    expect(service.register).not.toHaveBeenCalled();
    expect(service.unregister).not.toHaveBeenCalled();
    expect(service.ensureConnected).not.toHaveBeenCalled();

    // Cleanup
    clearRegistration(action.id);
  });

  it("no-op when both prev and next are undefined", () => {
    const action = makeAction("ctx-reg-undef");
    const applyVisual = vi.fn();

    syncRegistration(action, applyVisual, undefined);

    expect(service.register).not.toHaveBeenCalled();
    expect(service.unregister).not.toHaveBeenCalled();
  });
});

describe("clearRegistration", () => {
  it("unregisters the tracked cellId and removes it from the map", () => {
    const action = makeAction("ctx-clear");
    const applyVisual = vi.fn();

    syncRegistration(action, applyVisual, "repo:build");
    vi.mocked(service.register).mockClear();
    vi.mocked(service.unregister).mockClear();

    clearRegistration(action.id);

    expect(service.unregister).toHaveBeenCalledOnce();
    expect(service.unregister).toHaveBeenCalledWith("repo:build", "ctx-clear");
    expect(currentCellId(action.id)).toBeUndefined();
  });

  it("is a no-op when nothing is tracked", () => {
    clearRegistration("ctx-unknown");
    expect(service.unregister).not.toHaveBeenCalled();
  });
});

describe("currentCellId", () => {
  it("returns undefined before any registration", () => {
    expect(currentCellId("ctx-fresh-unregistered")).toBeUndefined();
  });

  it("returns the cellId after registration", () => {
    const action = makeAction("ctx-current");
    const applyVisual = vi.fn();

    syncRegistration(action, applyVisual, "repo:build");
    expect(currentCellId(action.id)).toBe("repo:build");

    clearRegistration(action.id);
  });

  it("reflects the updated cellId after a change", () => {
    const action = makeAction("ctx-current-change");
    const applyVisual = vi.fn();

    syncRegistration(action, applyVisual, "repo:build");
    syncRegistration(action, applyVisual, "repo:test");

    expect(currentCellId(action.id)).toBe("repo:test");

    clearRegistration(action.id);
  });

  it("returns undefined after clearRegistration", () => {
    const action = makeAction("ctx-current-cleared");
    const applyVisual = vi.fn();

    syncRegistration(action, applyVisual, "repo:build");
    clearRegistration(action.id);

    expect(currentCellId(action.id)).toBeUndefined();
  });

  it("returns undefined after syncing to undefined", () => {
    const action = makeAction("ctx-current-synced-undef");
    const applyVisual = vi.fn();

    syncRegistration(action, applyVisual, "repo:build");
    syncRegistration(action, applyVisual, undefined);

    expect(currentCellId(action.id)).toBeUndefined();
  });
});
