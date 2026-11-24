import fs from "node:fs";
import path from "node:path";
import { ROOT } from "../config.js";
import { spotify } from "../spotify/client.js";

// "Have I heard this?" — Spotify only gives the LAST 50 plays, so every time we
// look we append them to a local file. The history grows over time, and
// no-repeat gets smarter the more you use it.
const HISTORY_PATH = path.join(ROOT, ".history.json");

// Same song often exists as several releases (single, album, remix upload),
// each with a different id. So we also match on normalized "title|artist".
export const songKey = (name: string, artist: string) =>
  `${name.toLowerCase().replace(/\(.*?\)|\[.*?\]|-.*$/g, "").replace(/[^\p{L}\p{N}]/gu, "")}|${artist
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, "")}`;

export interface Heard {
  ids: Set<string>;
  keys: Set<string>;
  artists: Map<string, number>; // artist name (lowercase) -> times seen
}

type Stored = { ids: string[]; keys: string[]; artists: Record<string, number> };

function loadStored(): Stored {
  try {
    return JSON.parse(fs.readFileSync(HISTORY_PATH, "utf8"));
  } catch {
    return { ids: [], keys: [], artists: {} };
  }
}

let cache: { at: number; heard: Heard } | null = null;

/** Everything the user has (probably) heard: recent plays, top tracks, own playlists, local log. */
export async function getHeard(fresh = false): Promise<Heard> {
  if (!fresh && cache && Date.now() - cache.at < 10 * 60_000) return cache.heard;

  const stored = loadStored();
  const heard: Heard = {
    ids: new Set(stored.ids),
    keys: new Set(stored.keys),
    artists: new Map(Object.entries(stored.artists)),
  };
  const add = (t: any) => {
    if (!t?.id) return;
    heard.ids.add(t.id);
    const a = t.artists?.[0]?.name ?? "";
    heard.keys.add(songKey(t.name, a));
    for (const ar of t.artists ?? []) {
      const k = ar.name.toLowerCase();
      heard.artists.set(k, (heard.artists.get(k) ?? 0) + 1);
    }
  };

  const recent = await spotify("GET", "/me/player/recently-played", { query: { limit: 50 } });
  recent.items.forEach((i: any) => add(i.track));

  for (const range of ["short_term", "medium_term", "long_term"]) {
    const top = await spotify("GET", "/me/top/tracks", { query: { limit: 50, time_range: range } });
    top.items.forEach(add);
  }

  // Tracks already in your own playlists count as "heard" too (first 100 each, max 20 playlists).
  const pls = await spotify("GET", "/me/playlists", { query: { limit: 20 } });
  for (const p of pls.items) {
    try {
      const r = await spotify("GET", `/playlists/${p.id}/items`, { query: { limit: 100 } });
      r.items.forEach((i: any) => add(i.item ?? i.track));
    } catch {
      /* playlists you only follow can't be read in dev mode — skip */
    }
  }

  fs.writeFileSync(
    HISTORY_PATH,
    JSON.stringify({ ids: [...heard.ids], keys: [...heard.keys], artists: Object.fromEntries(heard.artists) }),
  );
  cache = { at: Date.now(), heard };
  return heard;
}

export const isHeard = (h: Heard, t: any) =>
  h.ids.has(t.id) || h.keys.has(songKey(t.name, t.artists?.[0]?.name ?? ""));
