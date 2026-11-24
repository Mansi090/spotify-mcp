import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { spotify } from "../spotify/client.js";
import { slimArtist, slimTrack, wrap } from "./util.js";

export function registerSearchTools(server: McpServer) {
  server.registerTool(
    "search",
    {
      description:
        "Search Spotify for tracks and/or artists. Spotify caps results at 10 per call, " +
        "so use offset to page, and run several varied queries for variety " +
        "(e.g. 'haryanvi gym', 'genre:punjabi', 'artist:Badshah').",
      inputSchema: {
        query: z.string().min(1).describe("Search text. Supports filters like artist:, genre:, year:2023"),
        types: z.array(z.enum(["track", "artist"])).default(["track"]),
        limit: z.number().int().min(1).max(10).default(10),
        offset: z.number().int().min(0).max(1000).default(0),
      },
    },
    wrap(async ({ query, types, limit, offset }) => {
      const r = await spotify("GET", "/search", {
        query: { q: query, type: types.join(","), limit, offset },
      });
      return {
        tracks: r.tracks?.items.map(slimTrack),
        artists: r.artists?.items.map(slimArtist),
      };
    }),
  );
}
