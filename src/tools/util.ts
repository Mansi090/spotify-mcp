import { SpotifyError } from "../spotify/client.js";

// MCP tools return { content: [...] }. isError:true tells Claude the call
// failed so it can explain/retry, instead of crashing the server.
export const ok = (data: unknown) => ({
  content: [{ type: "text" as const, text: typeof data === "string" ? data : JSON.stringify(data, null, 2) }],
});

export function wrap<A>(fn: (args: A) => Promise<unknown>) {
  return async (args: A) => {
    try {
      return ok(await fn(args));
    } catch (e) {
      const msg = e instanceof SpotifyError || e instanceof Error ? e.message : String(e);
      return { content: [{ type: "text" as const, text: msg }], isError: true };
    }
  };
}

// Slim objects: Claude doesn't need 50 fields per track, and fewer tokens = faster.
export const slimTrack = (t: any) =>
  t && {
    uri: t.uri,
    name: t.name,
    artists: t.artists?.map((a: any) => a.name).join(", "),
    album: t.album?.name,
    duration: `${Math.floor(t.duration_ms / 60000)}:${String(Math.floor((t.duration_ms % 60000) / 1000)).padStart(2, "0")}`,
    explicit: t.explicit,
  };

export const slimArtist = (a: any) => ({ uri: a.uri, id: a.id, name: a.name, genres: a.genres });
