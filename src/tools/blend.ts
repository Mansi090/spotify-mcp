import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { spotify, SpotifyError } from "../spotify/client.js";
import { getHeard, isHeard, songKey } from "../discovery/history.js";
import { createPlaylistWith } from "../discovery/builder.js";
import { wrap } from "./util.js";

// A "taste card" is a tiny JSON snapshot of someone's taste, base64url-encoded
// so it survives being pasted into WhatsApp (no spaces/quotes to mangle).
// Why not just read the friend's playlists? Spotify dev mode (Feb 2026) only
// lets us read playlists we own/collaborate on, so the friend exports instead.
type CardTrack = { id: string; name: string; artist: string };
interface TasteCard { v: 1; name: string; top_artists: string[]; top_tracks: CardTrack[]; created: string }

const encode = (c: TasteCard) => Buffer.from(JSON.stringify(c)).toString("base64url");

function decode(s: string): TasteCard {
  try {
    const c = JSON.parse(Buffer.from(s.trim(), "base64url").toString("utf8"));
    if (c?.v !== 1 || !Array.isArray(c.top_tracks) || !Array.isArray(c.top_artists)) throw 0;
    return c;
  } catch {
    throw new Error("That taste card looks broken or incomplete. Ask your friend to re-run export_my_taste and paste the whole string.");
  }
}

const toCardTrack = (t: any): CardTrack => ({ id: t.id, name: t.name, artist: t.artists?.[0]?.name ?? "" });

async function myName() {
  const me = await spotify("GET", "/me").catch(() => null);
  return me?.display_name || me?.id || "You";
}

/** Build the current user's card: top artists + ~50 top tracks (short + medium term, deduped). */
async function buildMyCard(): Promise<TasteCard> {
  const [name, aS, aM, tS, tM] = await Promise.all([
    myName(),
    spotify("GET", "/me/top/artists", { query: { limit: 25, time_range: "short_term" } }),
    spotify("GET", "/me/top/artists", { query: { limit: 25, time_range: "medium_term" } }),
    spotify("GET", "/me/top/tracks", { query: { limit: 30, time_range: "short_term" } }),
    spotify("GET", "/me/top/tracks", { query: { limit: 30, time_range: "medium_term" } }),
  ]);
  const artists = [...new Set([...aS.items, ...aM.items].map((a: any) => a.name as string))].slice(0, 40);
  const seen = new Set<string>();
  const tracks: CardTrack[] = [];
  for (const t of [...tS.items, ...tM.items]) {
    if (!t?.id || seen.has(t.id) || tracks.length >= 50) continue;
    seen.add(t.id);
    tracks.push(toCardTrack(t));
  }
  return { v: 1, name, top_artists: artists, top_tracks: tracks, created: new Date().toISOString().slice(0, 10) };
}

/** Turn a playlist into a pseudo-card. Throws a friendly message if dev mode blocks it. */
async function cardFromPlaylist(playlistId: string, friend: string): Promise<TasteCard> {
  const help =
    `Couldn't read that playlist. Spotify only lets this app read playlists you own or collaborate on. ` +
    `Ask ${friend} to make it collaborative and add you, or to run export_my_taste and send you the taste card.`;
  const tracks: any[] = [];
  try {
    for (let offset = 0; offset < 300; offset += 100) {
      const r = await spotify("GET", `/playlists/${playlistId}/items`, { query: { limit: 100, offset } });
      tracks.push(...r.items.map((i: any) => i.item ?? i.track).filter((t: any) => t?.id));
      if (!r.next) break;
    }
  } catch (e) {
    if (e instanceof SpotifyError && (e.status === 403 || e.status === 404)) throw new Error(help);
    throw e;
  }
  if (!tracks.length) throw new Error(help);
  // Rank artists by how often they appear — a playlist's "top artists".
  const counts = new Map<string, number>();
  for (const t of tracks) for (const a of t.artists ?? []) counts.set(a.name, (counts.get(a.name) ?? 0) + 1);
  const artists = [...counts].sort((a, b) => b[1] - a[1]).map(([n]) => n).slice(0, 40);
  return { v: 1, name: friend, top_artists: artists, top_tracks: tracks.slice(0, 100).map(toCardTrack), created: "" };
}

// Jaccard = |A ∩ B| / |A ∪ B|: 1 means identical sets, 0 means nothing shared.
const jaccard = (a: Set<string>, b: Set<string>) => {
  const inter = [...a].filter((x) => b.has(x)).length;
  const union = new Set([...a, ...b]).size;
  return union ? inter / union : 0;
};
const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
const trackKey = (t: CardTrack) => songKey(t.name, t.artist);
const label = (t: CardTrack) => `${t.name} — ${t.artist}`;

export function registerBlendTools(server: McpServer) {
  server.registerTool(
    "export_my_taste",
    {
      description:
        "Create a shareable 'taste card' (a compact base64 string of the user's top artists and ~50 top tracks). " +
        "The user sends it to a friend (e.g. on WhatsApp); the friend pastes it into blend_with_friend.",
      inputSchema: {},
    },
    wrap(async () => {
      const card = await buildMyCard();
      const code = encode(card);
      return {
        name: card.name,
        artists: card.top_artists.length,
        tracks: card.top_tracks.length,
        size_bytes: code.length,
        taste_card: code,
        how_to_share: "Send the taste_card string to your friend. They run blend_with_friend with it.",
      };
    }),
  );

  server.registerTool(
    "blend_with_friend",
    {
      description:
        "Blend battle: compare the user's taste with a friend's. Give EITHER friend_taste_card (from the friend's " +
        "export_my_taste) OR playlist_id (only works if the user owns/collaborates on it). Returns compatibility 0-100, " +
        "shared artists/tracks, recommendations each way, and a verdict. create_playlist=true builds a shared mix.",
      inputSchema: {
        friend_name: z.string().min(1).max(50),
        friend_taste_card: z.string().optional(),
        playlist_id: z.string().optional().describe("Spotify playlist id or URL"),
        create_playlist: z.boolean().default(false),
        size: z.number().int().min(10).max(100).default(30),
      },
    },
    wrap(async ({ friend_name, friend_taste_card, playlist_id, create_playlist, size }) => {
      if (!friend_taste_card && !playlist_id)
        throw new Error("Give either friend_taste_card or playlist_id.");
      const pid = playlist_id?.match(/playlist[/:]([A-Za-z0-9]+)/)?.[1] ?? playlist_id;
      const [me, them] = await Promise.all([
        buildMyCard(),
        friend_taste_card ? decode(friend_taste_card) : cardFromPlaylist(pid!, friend_name),
      ]);

      // Compare on normalized names/keys so "AP Dhillon" == "ap dhillon" and
      // different releases of the same song still match.
      const myA = new Set(me.top_artists.map(norm)), theirA = new Set(them.top_artists.map(norm));
      const myT = new Set(me.top_tracks.map(trackKey)), theirT = new Set(them.top_tracks.map(trackKey));
      const artistScore = jaccard(myA, theirA), trackScore = jaccard(myT, theirT);
      // Artists weigh more: sharing artists is common taste even when exact songs differ.
      const score = Math.round(Math.min(1, 0.65 * artistScore + 0.35 * trackScore) * 100);

      const sharedArtists = me.top_artists.filter((a) => theirA.has(norm(a)));
      const sharedTracks = me.top_tracks.filter((t) => theirT.has(trackKey(t)));

      // "You should try": their top tracks you haven't heard (checks your full history).
      const heard = await getHeard();
      const asTrack = (t: CardTrack) => ({ id: t.id, name: t.name, artists: [{ name: t.artist }] });
      const youTry = them.top_tracks.filter((t) => !myT.has(trackKey(t)) && !isHeard(heard, asTrack(t)));
      // We can't see the friend's history, so "they should try" = your tracks not on their card.
      const theyTry = me.top_tracks.filter((t) => !theirT.has(trackKey(t)));

      const myUnique = me.top_artists.length - sharedArtists.length;
      const theirUnique = them.top_artists.filter((a) => !myA.has(norm(a))).length;
      const vibe = score >= 70 ? "basically music twins" : score >= 40 ? "solid overlap" : score >= 15 ? "different worlds, some common ground" : "total opposites";
      const verdict =
        `${score}/100 — ${vibe}. ${sharedArtists.length} shared artists, ${sharedTracks.length} shared tracks. ` +
        (myUnique === theirUnique ? `Tied on unique artists (${myUnique}).`
          : `${myUnique > theirUnique ? me.name : them.name} brings more unique artists (${Math.max(myUnique, theirUnique)} vs ${Math.min(myUnique, theirUnique)}).`);

      let playlist;
      if (create_playlist) {
        // Mix order: shared songs first, then alternate one from each side.
        const ids: string[] = [];
        const add = (t?: CardTrack) => t?.id && !ids.includes(t.id) && ids.length < size && ids.push(t.id);
        sharedTracks.forEach(add);
        const mine = me.top_tracks.filter((t) => !theirT.has(trackKey(t)));
        const theirs = them.top_tracks.filter((t) => !myT.has(trackKey(t)));
        for (let i = 0; ids.length < size && (i < mine.length || i < theirs.length); i++) {
          add(mine[i]);
          add(theirs[i]);
        }
        playlist = await createPlaylistWith(
          `Blend: ${me.name} × ${them.name || friend_name}`,
          `Compatibility ${score}/100. Shared songs first, then alternating picks.`,
          ids.map((id) => `spotify:track:${id}`),
        );
      }

      return {
        you: me.name,
        friend: friend_name,
        compatibility: score,
        breakdown: { artist_overlap_pct: Math.round(artistScore * 100), track_overlap_pct: Math.round(trackScore * 100) },
        verdict,
        shared_artists: sharedArtists.slice(0, 20),
        shared_tracks: sharedTracks.slice(0, 20).map(label),
        you_should_try: youTry.slice(0, 10).map(label),
        they_should_try: theyTry.slice(0, 10).map(label),
        ...(playlist ? { playlist } : {}),
      };
    }),
  );
}
