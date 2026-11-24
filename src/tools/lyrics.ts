import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { spotify } from "../spotify/client.js";
import { analyzeTrack, saveCache, THEMES } from "../discovery/lyrics.js";
import { wrap } from "./util.js";

const idOf = (uri: string) => uri.split(/[:/]/).pop()!.split("?")[0];

// Sequential on purpose: LRCLIB is a free community service — be polite.
async function vibeCheck(uris: string[]) {
  const out = [];
  for (const uri of uris) {
    const t = await spotify("GET", `/tracks/${idOf(uri)}`);
    const m = await analyzeTrack(t);
    out.push({
      uri: t.uri, name: t.name, artists: t.artists?.map((a: any) => a.name).join(", "),
      lyrics_found: m.lyrics_found, language_guess: m.language_guess,
      themes: m.themes, top_theme: m.top_theme,
    });
  }
  await saveCache(); // write once per call, not per track
  return out;
}

export function registerLyricsTools(server: McpServer) {
  server.registerTool(
    "lyrics_vibe_check",
    {
      description:
        "Score tracks by lyrical theme (attitude, heartbreak, love, party, motivation, desi_pride, gangster) " +
        "using lyrics from LRCLIB. Returns only scores 0-1 and labels — never lyric text.",
      inputSchema: { track_uris: z.array(z.string()).min(1).max(50) },
    },
    wrap(async ({ track_uris }) => ({ tracks: await vibeCheck(track_uris) })),
  );

  server.registerTool(
    "filter_by_theme",
    {
      description:
        "Keep only tracks whose lyrics match a theme (score >= min_score). Pass track_uris OR playlist_id. " +
        "Tracks with no lyrics found are reported as unknown, not matched.",
      inputSchema: {
        theme: z.enum(THEMES),
        min_score: z.number().min(0).max(1).default(0.2),
        track_uris: z.array(z.string()).min(1).max(50).optional(),
        playlist_id: z.string().optional().describe("Spotify playlist id/uri; first 50 tracks are checked"),
      },
    },
    wrap(async ({ theme, min_score, track_uris, playlist_id }) => {
      let uris = track_uris ?? [];
      if (!uris.length && playlist_id) {
        const page = await spotify("GET", `/playlists/${idOf(playlist_id)}/items`, { query: { limit: 50 } });
        // Newer API nests the track under `item`, older under `track`.
        uris = page.items.map((i: any) => (i.item ?? i.track)?.uri).filter((u: any) => u?.startsWith("spotify:track:"));
      }
      if (!uris.length) throw new Error("Pass track_uris or playlist_id.");
      const rows = await vibeCheck(uris);
      const matches = rows.filter((r) => (r.themes[theme] ?? 0) >= min_score);
      return {
        theme, min_score,
        matching_uris: matches.map((r) => r.uri),
        matches: matches.map((r) => ({ name: r.name, artists: r.artists, score: r.themes[theme] })),
        summary: { checked: rows.length, matched: matches.length, unknown_no_lyrics: rows.filter((r) => !r.lyrics_found).length },
      };
    }),
  );
}
