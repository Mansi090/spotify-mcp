import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { spotify } from "../spotify/client.js";
import { getHeard, isHeard } from "../discovery/history.js";
import { similarArtists } from "../discovery/lastfm.js";
import { buildTrackList, createPlaylistWith } from "../discovery/builder.js";
import { MOODS, type Mood } from "../discovery/moods.js";
import { slimTrack, wrap } from "./util.js";

export function registerDiscoveryTools(server: McpServer) {
  // ---- 4. No-repeat discovery -------------------------------------------
  server.registerTool(
    "get_my_taste",
    {
      description:
        "The user's listening profile: top artists, top tracks and recently played. " +
        "Call this FIRST before discovery so you know their taste and what to avoid.",
      inputSchema: {
        time_range: z.enum(["short_term", "medium_term", "long_term"]).default("medium_term")
          .describe("short=~4 weeks, medium=~6 months, long=~1 year"),
      },
    },
    wrap(async ({ time_range }) => {
      const [artists, tracks, recent] = await Promise.all([
        spotify("GET", "/me/top/artists", { query: { limit: 20, time_range } }),
        spotify("GET", "/me/top/tracks", { query: { limit: 20, time_range } }),
        spotify("GET", "/me/player/recently-played", { query: { limit: 20 } }),
      ]);
      return {
        top_artists: artists.items.map((a: any) => ({ name: a.name, genres: a.genres })),
        top_tracks: tracks.items.map(slimTrack),
        recently_played: recent.items.map((i: any) => slimTrack(i.track)),
      };
    }),
  );

  server.registerTool(
    "filter_unheard",
    {
      description:
        "Given track URIs, return only those the user has NOT heard (checks recent plays, " +
        "top tracks, their playlists and a local history log). Use before adding songs anywhere.",
      inputSchema: { track_uris: z.array(z.string()).min(1).max(200) },
    },
    wrap(async ({ track_uris }) => {
      const heard = await getHeard();
      // Name+artist matters for matching other releases of the same song, so fetch details.
      const out: string[] = [];
      for (const uri of track_uris) {
        const id = uri.split(":").pop()!;
        const t = await spotify("GET", `/tracks/${id}`);
        if (!isHeard(heard, t)) out.push(uri);
      }
      return { unheard: out, removed: track_uris.length - out.length };
    }),
  );

  // ---- 5. Vibe playlist builder ------------------------------------------
  server.registerTool(
    "build_vibe_playlist",
    {
      description:
        "Build a playlist from a vibe like 'loud Haryanvi gym mix' or 'truck playlist'. YOU (Claude) " +
        "turn the vibe into 4-8 VARIED Spotify search queries (mix languages, artists you know fit, " +
        "words like 'bass', 'drill', 'gym', genre:/year: filters). The server searches, removes songs " +
        "the user already heard, limits songs per artist, and interleaves results. " +
        "Set dry_run=true to preview without creating.",
      inputSchema: {
        name: z.string().min(1).max(100),
        queries: z.array(z.string().min(1)).min(1).max(12),
        size: z.number().int().min(5).max(100).default(25),
        exclude_heard: z.boolean().default(true),
        max_per_artist: z.number().int().min(1).max(10).default(2),
        dry_run: z.boolean().default(false),
      },
    },
    wrap(async ({ name, queries, size, exclude_heard, max_per_artist, dry_run }) => {
      const { tracks, skippedHeard } = await buildTrackList({
        queries, size, excludeHeard: exclude_heard, maxPerArtist: max_per_artist, pagesPerQuery: 3,
      });
      const summary = { found: tracks.length, skipped_already_heard: skippedHeard, tracks: tracks.map(slimTrack) };
      if (dry_run || tracks.length === 0) return summary;
      const playlist = await createPlaylistWith(name, `Vibe: ${queries.join(" · ")}`.slice(0, 300), tracks.map((t) => t.uri));
      return { playlist, ...summary };
    }),
  );

  // ---- 6. Artist digging ---------------------------------------------------
  server.registerTool(
    "dig_artist",
    {
      description:
        "Start from an artist the user likes, find SIMILAR artists they haven't been listening to " +
        "(via Last.fm), and pull a few tracks from each. Optionally save as a playlist.",
      inputSchema: {
        artist: z.string().min(1),
        artists_to_find: z.number().int().min(1).max(15).default(6),
        tracks_per_artist: z.number().int().min(1).max(5).default(3),
        create_playlist: z.boolean().default(false),
      },
    },
    wrap(async ({ artist, artists_to_find, tracks_per_artist, create_playlist }) => {
      const [similar, heard] = await Promise.all([similarArtists(artist, 40), getHeard()]);
      // "New to you" = artist barely appears in your history (0-1 times).
      const fresh = similar.filter((a) => (heard.artists.get(a.name.toLowerCase()) ?? 0) <= 1);

      const results: { artist: string; similarity: number; tracks: any[] }[] = [];
      for (const a of fresh) {
        if (results.length >= artists_to_find) break;
        // /artists/{id}/top-tracks is removed for dev apps, so search by artist
        // and keep only tracks where they're the main artist.
        const r = await spotify("GET", "/search", { query: { q: `artist:"${a.name}"`, type: "track", limit: 10 } });
        const tracks = (r.tracks?.items ?? [])
          .filter((t: any) => t.artists?.[0]?.name.toLowerCase() === a.name.toLowerCase() && !isHeard(heard, t))
          .slice(0, tracks_per_artist);
        if (tracks.length) results.push({ artist: a.name, similarity: Math.round(a.match * 100), tracks });
      }

      const out = {
        seed: artist,
        new_artists: results.map((r) => ({ ...r, tracks: r.tracks.map(slimTrack) })),
      };
      if (!create_playlist || !results.length) return out;
      const playlist = await createPlaylistWith(
        `Digging: ${artist}`,
        `Artists like ${artist} you haven't heard — ${results.map((r) => r.artist).join(", ")}`.slice(0, 300),
        results.flatMap((r) => r.tracks.map((t) => t.uri)),
      );
      return { playlist, ...out };
    }),
  );

  // ---- 7. Mood / time mixes ------------------------------------------------
  server.registerTool(
    "mood_mix",
    {
      description:
        "One-call playlists for a moment: gym, commute, focus (work), party (weekend), " +
        "driving_calm (driving practice), driving_confident (loud). Uses tuned search presets; " +
        "pass extra_queries to steer (e.g. a favourite artist). Skips songs already heard.",
      inputSchema: {
        mood: z.enum(Object.keys(MOODS) as [Mood, ...Mood[]]),
        extra_queries: z.array(z.string()).max(6).default([]),
        size: z.number().int().min(5).max(100).optional(),
        dry_run: z.boolean().default(false),
      },
    },
    wrap(async ({ mood, extra_queries, size, dry_run }) => {
      const m = MOODS[mood];
      const n = size ?? m.size;
      const { tracks, skippedHeard } = await buildTrackList({
        queries: [...extra_queries, ...m.queries], size: n, excludeHeard: true, maxPerArtist: 2, pagesPerQuery: 3,
      });
      const summary = { mood: m.label, found: tracks.length, skipped_already_heard: skippedHeard, tracks: tracks.map(slimTrack) };
      if (dry_run || !tracks.length) return summary;
      const date = new Date().toLocaleDateString("en-IN", { day: "numeric", month: "short" });
      const playlist = await createPlaylistWith(`${m.label} mix · ${date}`, `Fresh ${m.label.toLowerCase()} mix, no repeats`, tracks.map((t) => t.uri));
      return { playlist, ...summary };
    }),
  );
}
