import { describe, it, expect, beforeEach } from "vitest";
import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const validHandshake = {
  protocol: 1,
  pid: 12345,
  url: "http://127.0.0.1:8765",
  token: "secret-token",
  startedAt: "2024-01-01T00:00:00Z",
};

describe("readHandshake", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "mmake-hs-"));
    process.env.XDG_CONFIG_HOME = dir;
    mkdirSync(join(dir, "mmake"), { recursive: true });
  });

  it("returns handshake object for a valid loopback url (127.0.0.1)", async () => {
    writeFileSync(
      join(dir, "mmake", "listener.json"),
      JSON.stringify(validHandshake),
    );
    const { readHandshake } = await import("./handshake.js");
    const hs = await readHandshake();
    expect(hs).toEqual(validHandshake);
  });

  it("returns handshake object for a valid loopback url (localhost)", async () => {
    const localhostHandshake = { ...validHandshake, url: "http://localhost:8765" };
    writeFileSync(
      join(dir, "mmake", "listener.json"),
      JSON.stringify(localhostHandshake),
    );
    const { readHandshake } = await import("./handshake.js");
    const hs = await readHandshake();
    expect(hs).toEqual(localhostHandshake);
  });

  it("returns null when url host is not loopback", async () => {
    const remoteHandshake = { ...validHandshake, url: "http://example.com:8765" };
    writeFileSync(
      join(dir, "mmake", "listener.json"),
      JSON.stringify(remoteHandshake),
    );
    const { readHandshake } = await import("./handshake.js");
    const hs = await readHandshake();
    expect(hs).toBeNull();
  });

  it("returns null when file is absent", async () => {
    const { readHandshake } = await import("./handshake.js");
    const hs = await readHandshake();
    expect(hs).toBeNull();
  });

  it("returns null when file contains garbled JSON", async () => {
    writeFileSync(join(dir, "mmake", "listener.json"), "not-valid-json{{");
    const { readHandshake } = await import("./handshake.js");
    const hs = await readHandshake();
    expect(hs).toBeNull();
  });
});
