import { readHandshake } from "./handshake.js";
import { readFavorites, type Favorite } from "./favorites.js";

export type DataSourceItem = {
  value: string;
  label: string;
  disabled?: boolean;
};

export type FavoriteDTO = {
  cellId: string;
  description?: string;
  resolves?: boolean;
};

// Injectable deps for testing
export type FavoriteItemsDeps = {
  readFavs?: () => Promise<Favorite[]>;
  fetchLive?: () => Promise<FavoriteDTO[]>;
};

export async function defaultFetchLive(): Promise<FavoriteDTO[]> {
  try {
    const handshake = await readHandshake();
    if (!handshake) return [];
    const res = await fetch(`${handshake.url}/v1/favorites`, {
      headers: { Authorization: `Bearer ${handshake.token}` },
      signal: AbortSignal.timeout(3000),
    });
    if (!res.ok) return [];
    const body = (await res.json()) as { favorites?: FavoriteDTO[] };
    return body.favorites ?? [];
  } catch {
    return [];
  }
}

export async function buildFavoriteItems(
  deps?: FavoriteItemsDeps,
): Promise<DataSourceItem[]> {
  const readFavs = deps?.readFavs ?? readFavorites;
  const fetchLive = deps?.fetchLive ?? defaultFetchLive;

  const offline = await readFavs();

  // Build spine (offline guaranteed)
  const items = new Map<string, DataSourceItem>(
    offline.map((f) => [f.cellId, { value: f.cellId, label: f.label }]),
  );

  // Enrich from live endpoint (best-effort)
  try {
    const live = await fetchLive();
    for (const dto of live) {
      const existing = items.get(dto.cellId);
      if (!existing) continue;

      // Find the offline favorite for repo/target
      const fav = offline.find((f) => f.cellId === dto.cellId);
      if (!fav) continue;

      // Upgrade label when description available
      let label = existing.label;
      if (dto.description) {
        const base = fav.isNpm
          ? `${fav.repo} › ${fav.target} (npm)`
          : `${fav.repo} › ${fav.target}`;
        label = `${base} — ${dto.description}`;
      }

      // Mark stale when resolves === false
      const stale = dto.resolves === false;
      if (stale) label = `${label} (stale)`;

      const item: DataSourceItem = { value: dto.cellId, label };
      if (stale) item.disabled = true;
      items.set(dto.cellId, item);
    }
  } catch {
    // Best-effort: fall back to offline spine
  }

  // Sort by repo then target (stable)
  return Array.from(items.values()).sort((a, b) => {
    const fa = offline.find((f) => f.cellId === a.value);
    const fb = offline.find((f) => f.cellId === b.value);
    if (!fa || !fb) return 0;
    return fa.repo !== fb.repo
      ? fa.repo.localeCompare(fb.repo)
      : fa.target.localeCompare(fb.target);
  });
}
