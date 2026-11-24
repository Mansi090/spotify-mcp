import { z } from "zod";
import fs from "node:fs/promises";
import path from "node:path";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { spotify } from "../spotify/client.js";
import { ROOT } from "../config.js";
import { BUCKETS, classifyArtist, type Bucket } from "../discovery/tasteDnaBuckets.js";
import { wrap } from "./util.js";

// Snapshots live in a local JSON file (gitignored) — a tiny "database" so we
// can compare this week vs last week without any real DB.
const HISTORY_PATH = path.join(ROOT, ".taste-history.json");

interface Snapshot {
  date: string;
  time_range: string;
  buckets: Record<string, number>; // bucket -> percent
  artists: string[]; // artist ids seen this report
}

async function loadHistory(): Promise<Snapshot[]> {
  try {
    return JSON.parse(await fs.readFile(HISTORY_PATH, "utf8"));
  } catch {
    return []; // first run: file doesn't exist yet
  }
}

const pct = (n: number, total: number) => (total ? Math.round((n / total) * 100) : 0);

export function registerTasteDnaTools(server: McpServer) {
  server.registerTool(
    "taste_dna_report",
    {
      description:
        "Weekly 'Taste DNA' report: % breakdown of listening by scene (Punjabi, Haryanvi, " +
        "Hindi/Bollywood, Desi hip hop, English, Other), top artists/tracks, top new find, " +
        "diversity, and changes since the last saved report.",
      inputSchema: {
        time_range: z.enum(["short_term", "medium_term", "long_term"]).default("short_term")
          .describe("short=~4 weeks, medium=~6 months, long=~1 year"),
        save_snapshot: z.boolean().default(true)
          .describe("Append this report to local history so next report can show changes"),
      },
    },
    wrap(async ({ time_range, save_snapshot }) => {
      // Fire all requests in parallel — they don't depend on each other.
      // long_term top artists = "what you already love", used to spot new finds.
      const [artists, tracks, recent, longTerm] = await Promise.all([
        spotify("GET", "/me/top/artists", { query: { limit: 50, time_range } }),
        spotify("GET", "/me/top/tracks", { query: { limit: 50, time_range } }),
        spotify("GET", "/me/player/recently-played", { query: { limit: 50 } }),
        spotify("GET", "/me/top/artists", { query: { limit: 50, time_range: "long_term" } }),
      ]);

      // Lookup table: artist id -> genres. Track objects only carry a slim
      // artist (no genres), so we borrow genres from the top-artists payload.
      const genresById = new Map<string, string[]>();
      for (const a of [...artists.items, ...longTerm.items]) genresById.set(a.id, a.genres ?? []);

      // Weight = how many times an artist appears across top tracks + recent
      // plays (+1 for being a top artist). More plays => bigger slice of the pie.
      const weight = new Map<string, { name: string; n: number }>();
      const bump = (a: any, n = 1) => {
        const cur = weight.get(a.id) ?? { name: a.name, n: 0 };
        cur.n += n;
        weight.set(a.id, cur);
      };
      for (const a of artists.items) bump(a);
      for (const t of tracks.items) t.artists?.forEach((a: any) => bump(a));
      for (const i of recent.items) i.track?.artists?.forEach((a: any) => bump(a));

      const counts = Object.fromEntries(BUCKETS.map((b) => [b, 0])) as Record<Bucket, number>;
      let total = 0;
      for (const [id, { name, n }] of weight) {
        counts[classifyArtist(name, genresById.get(id))] += n;
        total += n;
      }
      const breakdown: Record<string, number> = {};
      for (const b of BUCKETS) if (counts[b]) breakdown[b] = pct(counts[b], total);

      // "New find" = in your current top/recent but NOT in your long-term top
      // and NOT in the previous snapshot. Pick the heaviest one.
      const history = await loadHistory();
      const prev = history.at(-1);
      const known = new Set<string>([...longTerm.items.map((a: any) => a.id), ...(prev?.artists ?? [])]);
      const newOnes = [...weight.entries()]
        .filter(([id]) => !known.has(id))
        .sort((a, b) => b[1].n - a[1].n);
      const topNew = newOnes[0];

      const report: any = {
        time_range,
        breakdown_pct: breakdown,
        top_artists: artists.items.slice(0, 5).map((a: any) => `${a.name} (${classifyArtist(a.name, a.genres)})`),
        top_tracks: tracks.items.slice(0, 5).map((t: any) => `${t.name} — ${t.artists.map((a: any) => a.name).join(", ")}`),
        top_new_find: topNew
          ? { artist: topNew[1].name, bucket: classifyArtist(topNew[1].name, genresById.get(topNew[0])), plays_weight: topNew[1].n }
          : null,
        diversity: { unique_artists: weight.size, recent_plays: recent.items.length },
      };

      if (prev) {
        const delta: Record<string, number> = {};
        for (const b of BUCKETS) {
          const d = (breakdown[b] ?? 0) - (prev.buckets[b] ?? 0);
          if (d) delta[b] = d;
        }
        const prevSet = new Set(prev.artists);
        report.changes_since_last = {
          last_date: prev.date,
          bucket_delta_pct: delta,
          new_artists: [...weight.entries()].filter(([id]) => !prevSet.has(id)).slice(0, 10).map(([, v]) => v.name),
        };
      }

      if (save_snapshot) {
        history.push({ date: new Date().toISOString().slice(0, 10), time_range, buckets: breakdown, artists: [...weight.keys()] });
        await fs.writeFile(HISTORY_PATH, JSON.stringify(history, null, 2));
      }
      return report;
    }),
  );
}
