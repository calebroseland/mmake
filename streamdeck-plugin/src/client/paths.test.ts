import { describe, it, expect, afterEach } from "vitest";
import { join } from "node:path";
import { homedir } from "node:os";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";

describe("configDir", () => {
  const originalXDG = process.env.XDG_CONFIG_HOME;

  afterEach(() => {
    if (originalXDG === undefined) {
      delete process.env.XDG_CONFIG_HOME;
    } else {
      process.env.XDG_CONFIG_HOME = originalXDG;
    }
  });

  it("uses XDG_CONFIG_HOME when set", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mmake-xdg-"));
    const { configDir } = await import("./paths.js");
    const result = configDir({ XDG_CONFIG_HOME: dir });
    expect(result).toBe(join(dir, "mmake"));
  });

  it("falls back to ~/.config/mmake when XDG_CONFIG_HOME is not set", async () => {
    const { configDir } = await import("./paths.js");
    const result = configDir({});
    expect(result).toBe(join(homedir(), ".config", "mmake"));
  });
});

describe("favoritesPath and handshakePath", () => {
  it("favoritesPath returns configDir/config.json", async () => {
    const { favoritesPath, configDir } = await import("./paths.js");
    const result = favoritesPath();
    expect(result).toBe(join(configDir(), "config.json"));
  });

  it("handshakePath returns configDir/listener.json", async () => {
    const { handshakePath, configDir } = await import("./paths.js");
    const result = handshakePath();
    expect(result).toBe(join(configDir(), "listener.json"));
  });
});
