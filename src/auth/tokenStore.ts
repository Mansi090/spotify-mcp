import fs from "node:fs";
import { CLIENT_ID, TOKEN_PATH } from "../config.js";

export interface Tokens {
  access_token: string;
  refresh_token: string;
  expires_at: number; // epoch ms
}

const TOKEN_URL = "https://accounts.spotify.com/api/token";

export function saveTokens(t: Tokens) {
  // mode 0o600 = only your OS user can read the file.
  fs.writeFileSync(TOKEN_PATH, JSON.stringify(t, null, 2), { mode: 0o600 });
}

function loadTokens(): Tokens {
  if (!fs.existsSync(TOKEN_PATH)) {
    throw new Error("Not logged in. Run `npm run login` in the spotify-mcp folder first.");
  }
  return JSON.parse(fs.readFileSync(TOKEN_PATH, "utf8"));
}

/** Shared by login (grant_type=authorization_code) and refresh. */
export async function requestToken(body: Record<string, string>, prevRefresh?: string) {
  const res = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: CLIENT_ID(), ...body }),
  });
  const json: any = await res.json();
  if (!res.ok) {
    if (json.error === "invalid_grant") {
      throw new Error("Spotify login expired/revoked. Run `npm run login` again.");
    }
    throw new Error(`Token request failed: ${json.error_description ?? json.error}`);
  }
  const tokens: Tokens = {
    access_token: json.access_token,
    // Spotify MAY rotate the refresh token. If it doesn't send one, keep the old.
    refresh_token: json.refresh_token ?? prevRefresh!,
    expires_at: Date.now() + json.expires_in * 1000,
  };
  saveTokens(tokens);
  return tokens;
}

let refreshing: Promise<Tokens> | null = null;

/** Returns a valid access token, refreshing ~1 min before expiry. */
export async function getAccessToken(force = false): Promise<string> {
  const t = loadTokens();
  if (!force && Date.now() < t.expires_at - 60_000) return t.access_token;
  // If several tool calls hit expiry at once, share ONE refresh request.
  refreshing ??= requestToken(
    { grant_type: "refresh_token", refresh_token: t.refresh_token },
    t.refresh_token,
  ).finally(() => (refreshing = null));
  return (await refreshing).access_token;
}
