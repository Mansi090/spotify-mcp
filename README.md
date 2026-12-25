# spotify-mcp

An MCP server that lets Claude control Spotify, find music you haven't heard, and build playlists from a plain sentence. It has **26 tools**.

Ask things like:

- *"Make me a loud Haryanvi gym playlist with nothing I've heard before."*
- *"Look at my calendar and plan music for the day."*
- *"What does my taste say about me?"*

## What makes it interesting

- **No-repeat discovery:** Spotify only shares your last 50 plays, so the server keeps its own local history. It also matches songs by title and artist, so a re-release doesn't count as new.
- **Safe login:** it uses OAuth with PKCE, so there is no client secret to store. Tokens refresh on their own.
- **Handles API limits:** it retries when rate limited and returns errors Claude can explain.

## 1. Create a Spotify developer app (about 5 min)

1. Go to https://developer.spotify.com/dashboard and log in.
2. Click **Create app**.
   - Redirect URI: `http://127.0.0.1:8888/callback`. Spotify rejects `localhost`, so use `127.0.0.1`.
   - APIs used: **Web API**.
3. Open the app's **Settings** and copy the **Client ID**. You don't need the secret, because PKCE doesn't use one.
4. Under **User Management**, add your own Spotify email. Dev-mode apps allow at most 5 listed users.

> Since Feb 2026, the owner of a dev-mode app must have **Spotify Premium**, or the app stops working.

## 2. Install and log in

```bash
cp .env.example .env      # paste your Client ID
npm install
npm run build
npm run login             # opens your browser and saves .tokens.json
```

Tokens refresh automatically. Run `npm run login` again only if you're told to (refresh tokens expire after 6 months).

### Optional: Last.fm key (for `dig_artist`)
Get a free key at https://www.last.fm/api/account/create and add `LASTFM_API_KEY=...` to `.env`.

### Optional: calendar link
`GOOGLE_CALENDAR_ICS_URL=` (Google Calendar → Settings → Integrate calendar → secret iCal address). Only needed if Claude is not passing events from its own Calendar connector.

### Notes
- Friend blend: Spotify only lets the app read playlists you own or collaborate on, so friends swap a taste card from `export_my_taste`.
- Lyrics come from LRCLIB (free, no key). Only theme scores are kept. Lyric text is never stored or returned.

## 3. Connect to Claude Desktop

Edit `~/Library/Application Support/Claude/claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "spotify": {
      "command": "node",
      "args": ["/path/to/spotify-mcp/dist/index.js"]
    }
  }
}
```

Fully quit Claude Desktop (Cmd+Q) and reopen it. Then try: *"what's playing?"* or *"make me a loud Haryanvi gym playlist"*.

For Claude Code: `claude mcp add spotify -- node /path/to/spotify-mcp/dist/index.js`

## Tools

| Area | Tools |
|---|---|
| Search | `search` (max 10 results per call, page with `offset`) |
| Playlists | `get_my_playlists`, `get_playlist_tracks`, `create_playlist`, `add_tracks_to_playlist`, `remove_tracks_from_playlist` |
| Discovery | `get_my_taste`, `filter_unheard`, `build_vibe_playlist`, `dig_artist` (needs `LASTFM_API_KEY`), `mood_mix` (gym, commute, focus, party, driving_calm, driving_confident) |
| Phase 3 | `taste_dna_report`, `export_my_taste` + `blend_with_friend`, `plan_music_for_day` + `start_music_for_now`, `lyrics_vibe_check` + `filter_by_theme` |
| Playback (Premium) | `now_playing`, `list_devices`, `play`, `pause`, `next_track`, `previous_track`, `add_to_queue`, `set_volume` |

## Layout

```
src/
  index.ts            server entry (stdio transport)
  config.ts           .env loading, scopes, paths
  auth/pkce.ts        PKCE verifier/challenge
  auth/login.ts       one-time browser login (npm run login)
  auth/tokenStore.ts  save/load/auto-refresh tokens
  spotify/client.ts   fetch wrapper: auth, 401 refresh, 429 retry, friendly errors
  discovery/          history (no-repeat), search-based builder, Last.fm, mood presets
  tools/*.ts          one file per tool group
```

## Adding a tool

1. Add it in `src/tools/<group>.ts`:
   ```ts
   server.registerTool(
     "my_tool",
     { description: "What it does, written for Claude", inputSchema: { id: z.string() } },
     wrap(async ({ id }) => spotify("GET", `/something/${id}`)),
   );
   ```
2. If it's a new file, call its `register…` function in `src/index.ts`.
3. If it needs a new scope, add it to `SCOPES` in `config.ts` and run `npm run login` again.
4. Run `npm run build` and restart Claude Desktop.

## Gotchas

- **Never `console.log` in server code.** stdout carries the MCP protocol. Use `console.error`.
- "No active device" means you should open Spotify on any device and play something once.
- Endpoints that dev apps can't use (don't use these): `/recommendations`, `/audio-features`, related-artists, `/artists/{id}/top-tracks`, `/browse/*`.
- Feb 2026 API changes: playlist paths use `/items`, not `/tracks`; playlists are created with `POST /me/playlists`.
