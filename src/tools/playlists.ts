import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { spotify } from "../spotify/client.js";
import { slimTrack, wrap } from "./util.js";

// Spotify URIs look like "spotify:track:4uLU6hMCjMI75M1A2tKUQC".
const trackUri = z.string().regex(/^spotify:(track|episode):[A-Za-z0-9]+$/, "Expected a spotify:track:... URI");

// Spotify accepts max 100 items per add/remove request, so we batch.
const chunks = <T>(arr: T[], n = 100) =>
  Array.from({ length: Math.ceil(arr.length / n) }, (_, i) => arr.slice(i * n, i * n + n));

export function registerPlaylistTools(server: McpServer) {
  server.registerTool(
    "get_my_playlists",
    {
      description: "List the user's playlists (name, id, item count, owner).",
      inputSchema: {
        limit: z.number().int().min(1).max(50).default(50),
        offset: z.number().int().min(0).default(0),
      },
    },
    wrap(async ({ limit, offset }) => {
      const r = await spotify("GET", "/me/playlists", { query: { limit, offset } });
      return {
        total: r.total,
        playlists: r.items.map((p: any) => ({
          id: p.id,
          name: p.name,
          // Feb 2026 rename: playlist "tracks" field became "items"; support both.
          count: (p.items ?? p.tracks)?.total,
          owner: p.owner?.display_name,
          public: p.public,
        })),
      };
    }),
  );

  server.registerTool(
    "get_playlist_tracks",
    {
      description: "List tracks in a playlist the user owns or collaborates on.",
      inputSchema: {
        playlist_id: z.string(),
        limit: z.number().int().min(1).max(50).default(50),
        offset: z.number().int().min(0).default(0),
      },
    },
    wrap(async ({ playlist_id, limit, offset }) => {
      const r = await spotify("GET", `/playlists/${playlist_id}/items`, { query: { limit, offset } });
      return {
        total: r.total,
        tracks: r.items.map((i: any) => slimTrack(i.item ?? i.track)).filter(Boolean),
      };
    }),
  );

  server.registerTool(
    "create_playlist",
    {
      description: "Create a new playlist for the user. Optionally add tracks right away.",
      inputSchema: {
        name: z.string().min(1).max(100),
        description: z.string().max(300).optional(),
        public: z.boolean().default(false),
        track_uris: z.array(trackUri).optional(),
      },
    },
    wrap(async ({ name, description, public: isPublic, track_uris }) => {
      const p = await spotify("POST", "/me/playlists", {
        body: { name, description, public: isPublic },
      });
      for (const batch of chunks(track_uris ?? [])) {
        await spotify("POST", `/playlists/${p.id}/items`, { body: { uris: batch } });
      }
      return { id: p.id, name: p.name, url: p.external_urls?.spotify, added: track_uris?.length ?? 0 };
    }),
  );

  server.registerTool(
    "add_tracks_to_playlist",
    {
      description: "Add tracks to a playlist (appends unless position is given).",
      inputSchema: {
        playlist_id: z.string(),
        track_uris: z.array(trackUri).min(1),
        position: z.number().int().min(0).optional(),
      },
    },
    wrap(async ({ playlist_id, track_uris, position }) => {
      let pos = position;
      for (const batch of chunks(track_uris)) {
        await spotify("POST", `/playlists/${playlist_id}/items`, { body: { uris: batch, position: pos } });
        if (pos !== undefined) pos += batch.length;
      }
      return `Added ${track_uris.length} track(s).`;
    }),
  );

  server.registerTool(
    "remove_tracks_from_playlist",
    {
      description: "Remove all occurrences of the given tracks from a playlist.",
      inputSchema: { playlist_id: z.string(), track_uris: z.array(trackUri).min(1) },
    },
    wrap(async ({ playlist_id, track_uris }) => {
      for (const batch of chunks(track_uris)) {
        // Body key renamed "tracks" -> "items" in the Feb 2026 API migration.
        await spotify("DELETE", `/playlists/${playlist_id}/items`, {
          body: { items: batch.map((uri) => ({ uri })) },
        });
      }
      return `Removed ${track_uris.length} track(s).`;
    }),
  );
}
