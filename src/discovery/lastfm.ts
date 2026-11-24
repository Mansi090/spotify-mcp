// Last.fm fills the gap Spotify left when it removed related-artists for new
// apps. Free API key; read-only public data, so no OAuth needed — just ?api_key=.
const BASE = "https://ws.audioscrobbler.com/2.0/";

export async function similarArtists(artist: string, limit = 20): Promise<{ name: string; match: number }[]> {
  const key = process.env.LASTFM_API_KEY;
  if (!key) {
    throw new Error(
      "Artist digging needs a free Last.fm key: create one at https://www.last.fm/api/account/create, " +
        "then add LASTFM_API_KEY=... to spotify-mcp/.env and restart Claude.",
    );
  }
  const url = new URL(BASE);
  url.search = new URLSearchParams({
    method: "artist.getsimilar",
    artist,
    api_key: key,
    format: "json",
    autocorrect: "1",
    limit: String(limit),
  }).toString();
  const r: any = await (await fetch(url)).json();
  if (r.error) throw new Error(`Last.fm: ${r.message}`);
  return (r.similarartists?.artist ?? []).map((a: any) => ({ name: a.name, match: Number(a.match) }));
}
