import { homedir } from "node:os";
import { join } from "node:path";

export function configDir(env: NodeJS.ProcessEnv = process.env): string {
  const xdg = env["XDG_CONFIG_HOME"];
  const base = xdg ? xdg : join(homedir(), ".config");
  return join(base, "mmake");
}

export const favoritesPath = (): string => join(configDir(), "config.json");

export const handshakePath = (): string => join(configDir(), "listener.json");
