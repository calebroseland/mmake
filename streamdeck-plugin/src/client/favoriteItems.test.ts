import { describe, it, expect, vi, afterEach } from "vitest";
import { buildFavoriteItems, defaultFetchLive, type FavoriteDTO } from "./favoriteItems.js";
import type { Favorite } from "./favorites.js";

const makeFav = (repo: string, target: string): Favorite => ({
  cellId: `${repo}:${target}`,
  processId: `${repo}:${target}`,
  path: repo,
  repo,
  target,
  isNpm: false,
  label: `${repo} › ${target}`,
});

// Mock readHandshake so defaultFetchLive can reach fetch
vi.mock("./handshake.js", () => ({
  readHandshake: async () => ({ url: "http://localhost:8765", token: "test-token" }),
}));

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("defaultFetchLive — wire-shape parsing", () => {
  it("unwraps {favorites:[...]} response (real wire format)", async () => {
    const wireResponse = {
      favorites: [{ cellId: "server:run-server", description: "Run it", resolves: true }],
    };
    vi.stubGlobal("fetch", async () => ({
      ok: true,
      json: async () => wireResponse,
    }));

    const result = await defaultFetchLive();
    expect(result).toHaveLength(1);
    expect(result[0]).toEqual({ cellId: "server:run-server", description: "Run it", resolves: true });
  });

  it("degrades gracefully when response is a bare array (wrong shape)", async () => {
    // Wrong shape: bare array instead of {favorites:[...]}
    vi.stubGlobal("fetch", async () => ({
      ok: true,
      json: async () => [{ cellId: "server:run-server" }],
    }));

    // Should return [] (bare array has no .favorites property)
    const result = await defaultFetchLive();
    expect(result).toEqual([]);
  });

  it("degrades gracefully when response is {} (missing favorites key)", async () => {
    vi.stubGlobal("fetch", async () => ({
      ok: true,
      json: async () => ({}),
    }));

    const result = await defaultFetchLive();
    expect(result).toEqual([]);
  });

  it("live enrichment works end-to-end with real wire shape via defaultFetchLive", async () => {
    const wireResponse = {
      favorites: [{ cellId: "server:run-server", description: "Run it", resolves: true }],
    };
    vi.stubGlobal("fetch", async () => ({
      ok: true,
      json: async () => wireResponse,
    }));

    const offline: Favorite[] = [makeFav("server", "run-server")];
    const items = await buildFavoriteItems({
      readFavs: async () => offline,
      // No fetchLive injected — uses defaultFetchLive with the stubbed global fetch
    });

    expect(items[0]?.label).toBe("server › run-server — Run it");
    expect(items[0]?.disabled).toBeUndefined();
  });
});

describe("buildFavoriteItems", () => {
  it("offline-only: returns spine from readFavorites when fetchLive returns empty", async () => {
    const offline: Favorite[] = [makeFav("server", "run-server"), makeFav("webapp", "build")];
    const items = await buildFavoriteItems({
      readFavs: async () => offline,
      fetchLive: async () => [],
    });
    expect(items).toHaveLength(2);
    expect(items[0]).toEqual({ value: "server:run-server", label: "server › run-server" });
    expect(items[1]).toEqual({ value: "webapp:build", label: "webapp › build" });
  });

  it("enriches label with description from live endpoint", async () => {
    const offline: Favorite[] = [makeFav("server", "run-server")];
    const live: FavoriteDTO[] = [{ cellId: "server:run-server", description: "Runs the server", resolves: true }];
    const items = await buildFavoriteItems({
      readFavs: async () => offline,
      fetchLive: async () => live,
    });
    expect(items[0]?.label).toBe("server › run-server — Runs the server");
    expect(items[0]?.disabled).toBeUndefined();
  });

  it("marks stale entry as disabled with (stale) suffix when resolves===false", async () => {
    const offline: Favorite[] = [makeFav("server", "run-server")];
    const live: FavoriteDTO[] = [{ cellId: "server:run-server", resolves: false }];
    const items = await buildFavoriteItems({
      readFavs: async () => offline,
      fetchLive: async () => live,
    });
    expect(items[0]?.disabled).toBe(true);
    expect(items[0]?.label).toContain("(stale)");
  });

  it("combines description + stale: enriches label and marks disabled", async () => {
    const offline: Favorite[] = [makeFav("webapp", "test:unit")];
    const live: FavoriteDTO[] = [{ cellId: "webapp:test:unit", description: "Unit tests", resolves: false }];
    const items = await buildFavoriteItems({
      readFavs: async () => offline,
      fetchLive: async () => live,
    });
    expect(items[0]?.label).toBe("webapp › test:unit — Unit tests (stale)");
    expect(items[0]?.disabled).toBe(true);
  });

  it("fetchLive throwing returns offline spine without throwing", async () => {
    const offline: Favorite[] = [makeFav("server", "run-server")];
    const items = await buildFavoriteItems({
      readFavs: async () => offline,
      fetchLive: async () => { throw new Error("network error"); },
    });
    expect(items).toHaveLength(1);
    expect(items[0]?.label).toBe("server › run-server");
  });

  it("sorts by repo then target", async () => {
    const offline: Favorite[] = [
      makeFav("webapp", "build"),
      makeFav("server", "run-server"),
      makeFav("server", "assets"),
    ];
    const items = await buildFavoriteItems({
      readFavs: async () => offline,
      fetchLive: async () => [],
    });
    expect(items.map((i) => i.value)).toEqual([
      "server:assets",
      "server:run-server",
      "webapp:build",
    ]);
  });
});
