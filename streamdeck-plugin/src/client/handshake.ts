import { readFile } from "node:fs/promises";
import { handshakePath } from "./paths.js";

export type Handshake = {
  protocol: number;
  pid: number;
  url: string;
  token: string;
  startedAt: string;
};

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost"]);

export async function readHandshake(): Promise<Handshake | null> {
  try {
    const raw = await readFile(handshakePath(), "utf-8");
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return null;

    const obj = parsed as Record<string, unknown>;
    const url = obj["url"];
    if (typeof url !== "string") return null;

    let hostname: string;
    try {
      hostname = new URL(url).hostname;
    } catch {
      return null;
    }

    if (!LOOPBACK_HOSTS.has(hostname)) return null;

    // Validate required fields exist with correct types
    if (
      typeof obj["protocol"] !== "number" ||
      typeof obj["pid"] !== "number" ||
      typeof obj["token"] !== "string" ||
      typeof obj["startedAt"] !== "string"
    ) {
      return null;
    }

    return {
      protocol: obj["protocol"] as number,
      pid: obj["pid"] as number,
      url,
      token: obj["token"] as string,
      startedAt: obj["startedAt"] as string,
    };
  } catch {
    return null;
  }
}
