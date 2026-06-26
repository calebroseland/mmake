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

describe("parseCellId", () => {
  it("parses a make cellId", async () => {
    const { parseCellId } = await import("./favorites.js");
    expect(parseCellId("server:run-server")).toEqual({
      repo: "server",
      target: "run-server",
      isNpm: false,
      processId: "server:run-server",
    });
  });

  it("parses an npm cellId with colon-containing target", async () => {
    const { parseCellId } = await import("./favorites.js");
    expect(parseCellId("webapp:npm:test:unit")).toEqual({
      repo: "webapp",
      target: "test:unit",
      isNpm: true,
      processId: "webapp:test:unit",
    });
  });
});

describe("processIdForCell", () => {
  it("returns the processId for a make cellId", async () => {
    const { processIdForCell } = await import("./favorites.js");
    expect(processIdForCell("server:run-server")).toBe("server:run-server");
  });

  it("returns processId without npm infix for npm cellId", async () => {
    const { processIdForCell } = await import("./favorites.js");
    expect(processIdForCell("webapp:npm:test:unit")).toBe("webapp:test:unit");
  });
});

describe("titleForCell", () => {
  it("strips repo prefix for a make cellId", async () => {
    const { titleForCell } = await import("./favorites.js");
    expect(titleForCell("server:run-server")).toBe("run-server");
  });

  it("strips repo prefix and npm infix for an npm cellId with colon-containing target", async () => {
    const { titleForCell } = await import("./favorites.js");
    expect(titleForCell("webapp:npm:test:unit")).toBe("test:unit");
  });
});
