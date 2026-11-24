import { spotify } from "../spotify/client.js";
import { getHeard, isHeard, songKey } from "./history.js";

export interface BuildOpts {
  queries: string[];
  size: number;
  excludeHeard: boolean;
  maxPerArtist: number;
  pagesPerQuery?: number; // search returns max 10/call, so we page to get more candidates
}

/**
 * The core discovery engine (no Spotify recommendations API needed):
 * Claude writes varied search queries -> we search each (several pages) ->
 * dedupe -> drop songs you've heard -> cap songs per artist -> interleave so
 * the playlist doesn't play 3 songs from one query in a row.
 */
export async function buildTrackList(o: BuildOpts) {
  const heard = o.excludeHeard ? await getHeard() : null;
  const pages = o.pagesPerQuery ?? 2;
  const perQuery: any[][] = [];

  for (const q of o.queries) {
    const bucket: any[] = [];
    for (let p = 0; p < pages; p++) {
      const r = await spotify("GET", "/search", { query: { q, type: "track", limit: 10, offset: p * 10 } });
      bucket.push(...(r.tracks?.items ?? []));
      if (!r.tracks?.next) break;
    }
    perQuery.push(bucket);
  }

  const seen = new Set<string>();
  const perArtist = new Map<string, number>();
  const out: any[] = [];
  let skippedHeard = 0;

  // Round-robin across queries for variety.
  for (let i = 0; out.length < o.size && perQuery.some((b) => i < b.length); i++) {
    for (const b of perQuery) {
      const t = b[i];
      if (!t || out.length >= o.size) continue;
      const artist = t.artists?.[0]?.name ?? "";
      const key = songKey(t.name, artist);
      if (seen.has(key)) continue;
      seen.add(key);
      if (heard && isHeard(heard, t)) { skippedHeard++; continue; }
      const n = perArtist.get(artist) ?? 0;
      if (n >= o.maxPerArtist) continue;
      perArtist.set(artist, n + 1);
      out.push(t);
    }
  }
  return { tracks: out, skippedHeard };
}

export async function createPlaylistWith(name: string, description: string, uris: string[]) {
  const p = await spotify("POST", "/me/playlists", { body: { name, description, public: false } });
  for (let i = 0; i < uris.length; i += 100) {
    await spotify("POST", `/playlists/${p.id}/items`, { body: { uris: uris.slice(i, i + 100) } });
  }
  return { id: p.id, name: p.name, url: p.external_urls?.spotify };
}
