import { readFile } from "node:fs/promises";
import { favoritesPath } from "./paths.js";

export type Favorite = {
  cellId: string;
  processId: string;
  path: string;
  repo: string;
  target: string;
  isNpm: boolean;
  label: string;
};

export function parseCellId(cellId: string): {
  repo: string;
  target: string;
  isNpm: boolean;
  processId: string;
} {
  // Split on the FIRST colon only
  const firstColon = cellId.indexOf(":");
  const repo = firstColon === -1 ? cellId : cellId.slice(0, firstColon);
  const remainder = firstColon === -1 ? "" : cellId.slice(firstColon + 1);

  const isNpm = remainder.startsWith("npm:");
  const target = isNpm ? remainder.slice(4) : remainder;
  const processId = `${repo}:${target}`;

  return { repo, target, isNpm, processId };
}

export function processIdForCell(cellId: string): string {
  return parseCellId(cellId).processId;
}

/**
 * Derive a concise Stream Deck key title from a cellId.
 * Strips the repository prefix (first segment before ":") so only the
 * target name is shown on the key face.
 *
 * Examples:
 *   "server:run-server"     → "run-server"
 *   "webapp:npm:test:unit"  → "test:unit"  (npm infix also stripped)
 */
export function titleForCell(cellId: string): string {
  return parseCellId(cellId).target;
}

export async function readFavorites(): Promise<Favorite[]> {
  try {
    const raw = await readFile(favoritesPath(), "utf-8");
    const parsed: unknown = JSON.parse(raw);
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      !Array.isArray((parsed as Record<string, unknown>)["favorites"])
    ) {
      return [];
    }
    const entries: unknown[] = (parsed as Record<string, unknown[]>)["favorites"];
    const result: Favorite[] = [];
    for (const entry of entries) {
      if (typeof entry !== "string") continue;
      // Split on the FIRST "::" to get path and cellId
      const sepIdx = entry.indexOf("::");
      if (sepIdx === -1) continue;
      const path = entry.slice(0, sepIdx);
      const cellId = entry.slice(sepIdx + 2);
      const { repo, target, isNpm, processId } = parseCellId(cellId);
      const label = isNpm ? `${repo} › ${target} (npm)` : `${repo} › ${target}`;
      result.push({ cellId, processId, path, repo, target, isNpm, label });
    }
    return result;
  } catch {
    return [];
  }
}
