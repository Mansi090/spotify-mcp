#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { registerSearchTools } from "./tools/search.js";
import { registerPlaylistTools } from "./tools/playlists.js";
import { registerPlaybackTools } from "./tools/playback.js";
import { registerDiscoveryTools } from "./tools/discovery.js";
import { registerTasteDnaTools } from "./tools/tasteDna.js";
import { registerBlendTools } from "./tools/blend.js";
import { registerCalendarTools } from "./tools/calendar.js";
import { registerLyricsTools } from "./tools/lyrics.js";

// MCP over stdio: Claude Desktop spawns this process and talks JSON-RPC over
// stdin/stdout. So NEVER console.log here — stdout is the protocol channel.
// Use console.error for debug output (it goes to Claude's MCP log).
const server = new McpServer({ name: "spotify", version: "0.1.0" });

registerSearchTools(server);
registerPlaylistTools(server);
registerPlaybackTools(server);
registerDiscoveryTools(server);
registerTasteDnaTools(server);
registerBlendTools(server);
registerCalendarTools(server);
registerLyricsTools(server);

await server.connect(new StdioServerTransport());
console.error("spotify-mcp running");
