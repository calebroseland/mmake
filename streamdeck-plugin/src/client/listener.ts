import { readHandshake, type Handshake } from "./handshake.js";

export type Availability =
  | { status: "available"; handshake: Handshake }
  | { status: "not-running" }
  | { status: "version-mismatch"; got: number };

const VERB_TIMEOUT_MS = 3000;
const EXPECTED_PROTOCOL = 1;

export class ListenerClient {
  async resolve(): Promise<Availability> {
    const handshake = await readHandshake();
    if (handshake === null) {
      return { status: "not-running" };
    }

    try {
      const res = await this.authedFetch(handshake.url, "/v1/ping", handshake.token, {
        method: "GET",
      });

      if (!res.ok) {
        return { status: "not-running" };
      }

      const body = (await res.json()) as { protocol?: number };
      const proto = body.protocol;

      if (typeof proto !== "number") {
        return { status: "not-running" };
      }

      if (proto !== EXPECTED_PROTOCOL) {
        return { status: "version-mismatch", got: proto };
      }

      return { status: "available", handshake };
    } catch {
      return { status: "not-running" };
    }
  }

  async run(
    cellId: string,
  ): Promise<{ ok: boolean; alreadyRunning?: boolean; unavailable?: boolean }> {
    const avail = await this.resolve();
    if (avail.status !== "available") {
      return { ok: false, unavailable: true };
    }

    const { url, token } = avail.handshake;
    try {
      const res = await this.authedFetch(url, "/v1/run", token, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cellId }),
      });

      if (res.status === 200) return { ok: true };
      if (res.status === 409) return { ok: false, alreadyRunning: true };
      return { ok: false };
    } catch {
      return { ok: false };
    }
  }

  async stop(cellId: string): Promise<{ ok: boolean; unavailable?: boolean }> {
    return this.postVerb("/v1/stop", cellId);
  }

  async stopAll(): Promise<{ ok: boolean; unavailable?: boolean }> {
    const avail = await this.resolve();
    if (avail.status !== "available") {
      return { ok: false, unavailable: true };
    }

    const { url, token } = avail.handshake;
    try {
      const res = await this.authedFetch(url, "/v1/stop-all", token, {
        method: "POST",
      });
      return { ok: res.status === 200 };
    } catch {
      return { ok: false };
    }
  }

  async dismiss(cellId: string): Promise<{ ok: boolean; unavailable?: boolean }> {
    return this.postVerb("/v1/dismiss", cellId);
  }

  private async postVerb(
    path: string,
    cellId: string,
  ): Promise<{ ok: boolean; unavailable?: boolean }> {
    const avail = await this.resolve();
    if (avail.status !== "available") {
      return { ok: false, unavailable: true };
    }

    const { url, token } = avail.handshake;
    try {
      const res = await this.authedFetch(url, path, token, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cellId }),
      });

      return { ok: res.status === 200 };
    } catch {
      return { ok: false };
    }
  }

  private async authedFetch(
    base: string,
    path: string,
    token: string,
    init: RequestInit,
  ): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), VERB_TIMEOUT_MS);

    try {
      return await fetch(`${base}${path}`, {
        ...init,
        headers: {
          ...(init.headers as Record<string, string> | undefined),
          Authorization: `Bearer ${token}`,
        },
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }
  }
}
