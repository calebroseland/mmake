import { describe, it, expect, vi, beforeEach } from "vitest";

// vi.mock is hoisted to the top by Vitest; we use a variable so individual tests
// can swap the implementation before importing the module under test.
let mockReadHandshake: () => Promise<unknown> = async () => null;

vi.mock("./handshake.js", () => ({
  readHandshake: () => mockReadHandshake(),
}));

const MOCK_HANDSHAKE = {
  protocol: 1,
  pid: 42,
  url: "http://127.0.0.1:9999",
  token: "test-token-abc",
  startedAt: "2026-01-01T00:00:00Z",
};

function pingOk() {
  return { ok: true, status: 200, json: async () => ({ protocol: 1, name: "mmake" }) };
}

function makeResponse(status: number, body: unknown) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

describe("ListenerClient", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    // Default: no handshake
    mockReadHandshake = async () => null;
  });

  it("reports not-running when handshake absent", async () => {
    mockReadHandshake = async () => null;
    const { ListenerClient } = await import("./listener.js");
    const result = await new ListenerClient().resolve();
    expect(result.status).toBe("not-running");
  });

  it("reports available when ping returns protocol 1", async () => {
    mockReadHandshake = async () => ({ ...MOCK_HANDSHAKE });
    const fetchMock = vi.fn().mockResolvedValueOnce(pingOk());
    vi.stubGlobal("fetch", fetchMock);

    const { ListenerClient } = await import("./listener.js");
    const result = await new ListenerClient().resolve();
    expect(result.status).toBe("available");
  });

  it("reports version-mismatch when ping returns protocol !== 1", async () => {
    mockReadHandshake = async () => ({ ...MOCK_HANDSHAKE });
    const fetchMock = vi.fn().mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({ protocol: 2, name: "mmake" }),
    });
    vi.stubGlobal("fetch", fetchMock);

    const { ListenerClient } = await import("./listener.js");
    const result = await new ListenerClient().resolve();
    expect(result.status).toBe("version-mismatch");
    if (result.status === "version-mismatch") {
      expect(result.got).toBe(2);
    }
  });

  it("reports not-running when ping fails (connection refused)", async () => {
    mockReadHandshake = async () => ({ ...MOCK_HANDSHAKE });
    const fetchMock = vi.fn().mockRejectedValueOnce(new Error("ECONNREFUSED"));
    vi.stubGlobal("fetch", fetchMock);

    const { ListenerClient } = await import("./listener.js");
    const result = await new ListenerClient().resolve();
    expect(result.status).toBe("not-running");
  });

  it("reports not-running when ping returns non-200", async () => {
    mockReadHandshake = async () => ({ ...MOCK_HANDSHAKE });
    const fetchMock = vi.fn().mockResolvedValueOnce(makeResponse(401, { error: "unauthorized" }));
    vi.stubGlobal("fetch", fetchMock);

    const { ListenerClient } = await import("./listener.js");
    const result = await new ListenerClient().resolve();
    expect(result.status).toBe("not-running");
  });

  it("run: sends Bearer token and {cellId} body when available", async () => {
    mockReadHandshake = async () => ({ ...MOCK_HANDSHAKE });
    // resolve() calls ping, then run() calls resolve() again (second ping), then the verb
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(pingOk()) // run's inner resolve() ping
      .mockResolvedValueOnce(makeResponse(200, { ok: true })); // run verb
    vi.stubGlobal("fetch", fetchMock);

    const { ListenerClient } = await import("./listener.js");
    const res = await new ListenerClient().run("server:run-server");
    expect(res.ok).toBe(true);

    const calls = fetchMock.mock.calls;
    const runCall = calls[calls.length - 1] as [string, RequestInit];
    const [url, init] = runCall;
    expect(url).toBe("http://127.0.0.1:9999/v1/run");
    const headers = init.headers as Record<string, string>;
    expect(headers["Authorization"]).toBe("Bearer test-token-abc");
    const parsedBody = JSON.parse(init.body as string) as { cellId: string };
    expect(parsedBody).toEqual({ cellId: "server:run-server" });
  });

  it("run: maps 409 → {ok:false, alreadyRunning:true}", async () => {
    mockReadHandshake = async () => ({ ...MOCK_HANDSHAKE });
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(pingOk())
      .mockResolvedValueOnce(makeResponse(409, { error: { code: "already_running" } }));
    vi.stubGlobal("fetch", fetchMock);

    const { ListenerClient } = await import("./listener.js");
    const res = await new ListenerClient().run("server:run-server");
    expect(res.ok).toBe(false);
    expect(res.alreadyRunning).toBe(true);
  });

  it("run: returns {ok:false, unavailable:true} when not-running; fetch never called", async () => {
    mockReadHandshake = async () => null;
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const { ListenerClient } = await import("./listener.js");
    const res = await new ListenerClient().run("server:run-server");
    expect(res.ok).toBe(false);
    expect(res.unavailable).toBe(true);
    // handshake was null so ping was never attempted
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("stop: sends {cellId} body and gates on availability", async () => {
    mockReadHandshake = async () => ({ ...MOCK_HANDSHAKE });
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(pingOk())
      .mockResolvedValueOnce(makeResponse(200, { ok: true }));
    vi.stubGlobal("fetch", fetchMock);

    const { ListenerClient } = await import("./listener.js");
    const res = await new ListenerClient().stop("server:run-server");
    expect(res.ok).toBe(true);

    const calls = fetchMock.mock.calls;
    const stopCall = calls[calls.length - 1] as [string, RequestInit];
    const [url, init] = stopCall;
    expect(url).toBe("http://127.0.0.1:9999/v1/stop");
    const parsedBody = JSON.parse(init.body as string) as { cellId: string };
    expect(parsedBody).toEqual({ cellId: "server:run-server" });
  });

  it("stop: returns {ok:false, unavailable:true} when not-running", async () => {
    mockReadHandshake = async () => null;
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const { ListenerClient } = await import("./listener.js");
    const res = await new ListenerClient().stop("server:run-server");
    expect(res.ok).toBe(false);
    expect(res.unavailable).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("dismiss: sends {cellId} body (including npm cellId) and gates on availability", async () => {
    mockReadHandshake = async () => ({ ...MOCK_HANDSHAKE });
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(pingOk())
      .mockResolvedValueOnce(makeResponse(200, { ok: true }));
    vi.stubGlobal("fetch", fetchMock);

    const { ListenerClient } = await import("./listener.js");
    const res = await new ListenerClient().dismiss("webapp:npm:build");
    expect(res.ok).toBe(true);

    const calls = fetchMock.mock.calls;
    const dismissCall = calls[calls.length - 1] as [string, RequestInit];
    const [url, init] = dismissCall;
    expect(url).toBe("http://127.0.0.1:9999/v1/dismiss");
    const parsedBody = JSON.parse(init.body as string) as { cellId: string };
    expect(parsedBody).toEqual({ cellId: "webapp:npm:build" });
  });

  it("dismiss: returns {ok:false, unavailable:true} when not-running", async () => {
    mockReadHandshake = async () => null;
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const { ListenerClient } = await import("./listener.js");
    const res = await new ListenerClient().dismiss("webapp:npm:build");
    expect(res.ok).toBe(false);
    expect(res.unavailable).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("stopAll: POSTs with Bearer token and returns {ok:true} when available", async () => {
    mockReadHandshake = async () => ({ ...MOCK_HANDSHAKE });
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(pingOk())
      .mockResolvedValueOnce(makeResponse(200, { ok: true }));
    vi.stubGlobal("fetch", fetchMock);

    const { ListenerClient } = await import("./listener.js");
    const res = await new ListenerClient().stopAll();
    expect(res.ok).toBe(true);

    const calls = fetchMock.mock.calls;
    const stopAllCall = calls[calls.length - 1] as [string, RequestInit];
    const [url, init] = stopAllCall;
    expect(url).toBe("http://127.0.0.1:9999/v1/stop-all");
    const headers = init.headers as Record<string, string>;
    expect(headers["Authorization"]).toBe("Bearer test-token-abc");
  });

  it("stopAll: returns {ok:false, unavailable:true} when not-running and does NOT fetch", async () => {
    mockReadHandshake = async () => null;
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const { ListenerClient } = await import("./listener.js");
    const res = await new ListenerClient().stopAll();
    expect(res.ok).toBe(false);
    expect(res.unavailable).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
