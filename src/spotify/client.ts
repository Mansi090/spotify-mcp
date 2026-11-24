import { getAccessToken } from "../auth/tokenStore.js";

const API = "https://api.spotify.com/v1";

export class SpotifyError extends Error {
  constructor(public status: number, message: string, public reason?: string) {
    super(message);
  }
}

type Query = Record<string, string | number | undefined>;

/**
 * Every Spotify call goes through here, so auth, retries and error messages
 * live in ONE place:
 *  - 401 -> token went stale early: force refresh, retry once
 *  - 429 -> rate limited: wait Retry-After seconds, retry (max 3)
 *  - 204 -> success with no body (most player endpoints)
 */
export async function spotify<T = any>(
  method: "GET" | "POST" | "PUT" | "DELETE",
  path: string,
  opts: { query?: Query; body?: unknown } = {},
): Promise<T> {
  const url = new URL(API + path);
  for (const [k, v] of Object.entries(opts.query ?? {})) {
    if (v !== undefined) url.searchParams.set(k, String(v));
  }

  let forced = false;
  for (let attempt = 0; attempt < 4; attempt++) {
    const res = await fetch(url, {
      method,
      headers: {
        Authorization: `Bearer ${await getAccessToken(forced)}`,
        ...(opts.body ? { "Content-Type": "application/json" } : {}),
      },
      body: opts.body ? JSON.stringify(opts.body) : undefined,
    });

    if (res.status === 401 && !forced) { forced = true; continue; }
    if (res.status === 429) {
      const body: any = await res.json().catch(() => ({}));
      // Dev-mode quota exhaustion won't fix itself in a few seconds — fail fast.
      if (body?.error?.reason === "QUOTA_EXCEEDED") {
        throw new SpotifyError(429, "Spotify dev-mode quota exceeded. Try again later.", "QUOTA_EXCEEDED");
      }
      const wait = Number(res.headers.get("Retry-After") ?? 2);
      await new Promise((r) => setTimeout(r, Math.min(wait, 30) * 1000));
      continue;
    }
    if (res.status === 204) return undefined as T;

    const text = await res.text();
    // Spotify's edge occasionally serves an HTML/"Turnstile" bot-check page
    // instead of JSON. It's transient, so back off and retry.
    if (text && !res.headers.get("content-type")?.includes("json")) {
      await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)));
      continue;
    }
    const json = text ? JSON.parse(text) : undefined;
    if (!res.ok) {
      const e = json?.error ?? {};
      throw new SpotifyError(res.status, friendly(res.status, e.message, e.reason), e.reason);
    }
    return json as T;
  }
  throw new SpotifyError(429, "Spotify kept rate-limiting us. Try again in a minute.");
}

function friendly(status: number, msg = "", reason?: string): string {
  if (reason === "NO_ACTIVE_DEVICE")
    return "No active Spotify device. Open Spotify on your phone/laptop and play anything once, then retry.";
  if (reason === "PREMIUM_REQUIRED" || (status === 403 && /premium/i.test(msg)))
    return "This needs Spotify Premium.";
  if (status === 403) return `Spotify refused (403): ${msg}. Is your account on the app's user allowlist?`;
  if (status === 404) return `Not found (404): ${msg}`;
  return `Spotify error ${status}: ${msg}`;
}
