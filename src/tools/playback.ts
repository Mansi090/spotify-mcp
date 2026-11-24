import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { spotify } from "../spotify/client.js";
import { slimTrack, wrap } from "./util.js";

// All control endpoints need Premium + an active device. client.ts turns those
// errors into plain-English messages, so tools here stay tiny.
export function registerPlaybackTools(server: McpServer) {
  const device = z.string().optional().describe("Device id from list_devices; default = active device");

  server.registerTool(
    "now_playing",
    { description: "What's playing right now, on which device, and progress." },
    wrap(async () => {
      const r = await spotify("GET", "/me/player");
      if (!r) return "Nothing is playing.";
      return {
        is_playing: r.is_playing,
        track: slimTrack(r.item),
        progress_s: Math.round(r.progress_ms / 1000),
        device: r.device?.name,
        volume: r.device?.volume_percent,
        shuffle: r.shuffle_state,
      };
    }),
  );

  server.registerTool(
    "list_devices",
    { description: "List Spotify devices (phone, laptop, speaker) available for playback." },
    wrap(async () => {
      const r = await spotify("GET", "/me/player/devices");
      return r.devices.map((d: any) => ({ id: d.id, name: d.name, type: d.type, active: d.is_active }));
    }),
  );

  server.registerTool(
    "play",
    {
      description:
        "Resume playback, or start specific tracks (track_uris) or a playlist/album (context_uri).",
      inputSchema: {
        track_uris: z.array(z.string()).optional(),
        context_uri: z.string().optional().describe("e.g. spotify:playlist:..."),
        device_id: device,
      },
    },
    wrap(async ({ track_uris, context_uri, device_id }) => {
      const body = track_uris ? { uris: track_uris } : context_uri ? { context_uri } : undefined;
      await spotify("PUT", "/me/player/play", { query: { device_id }, body });
      return "Playing.";
    }),
  );

  server.registerTool(
    "pause",
    { description: "Pause playback.", inputSchema: { device_id: device } },
    wrap(async ({ device_id }) => {
      await spotify("PUT", "/me/player/pause", { query: { device_id } });
      return "Paused.";
    }),
  );

  server.registerTool(
    "next_track",
    { description: "Skip to the next track.", inputSchema: { device_id: device } },
    wrap(async ({ device_id }) => {
      await spotify("POST", "/me/player/next", { query: { device_id } });
      return "Skipped.";
    }),
  );

  server.registerTool(
    "previous_track",
    { description: "Go back to the previous track.", inputSchema: { device_id: device } },
    wrap(async ({ device_id }) => {
      await spotify("POST", "/me/player/previous", { query: { device_id } });
      return "Went back.";
    }),
  );

  server.registerTool(
    "add_to_queue",
    {
      description: "Add a track to the playback queue.",
      inputSchema: { track_uri: z.string(), device_id: device },
    },
    wrap(async ({ track_uri, device_id }) => {
      await spotify("POST", "/me/player/queue", { query: { uri: track_uri, device_id } });
      return "Queued.";
    }),
  );

  server.registerTool(
    "set_volume",
    {
      description: "Set volume 0-100 (some devices, e.g. phones, don't allow this).",
      inputSchema: { volume_percent: z.number().int().min(0).max(100), device_id: device },
    },
    wrap(async ({ volume_percent, device_id }) => {
      await spotify("PUT", "/me/player/volume", { query: { volume_percent, device_id } });
      return `Volume set to ${volume_percent}%.`;
    }),
  );
}
