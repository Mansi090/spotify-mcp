import { config as loadEnv } from "dotenv";
import { fileURLToPath } from "node:url";
import path from "node:path";

// Claude Desktop launches us from a random cwd, so resolve paths relative to
// THIS file, not process.cwd(). Project root = one level above dist/ or src/.
export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
loadEnv({ path: path.join(ROOT, ".env"), quiet: true });

function required(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`Missing ${name} in ${ROOT}/.env (copy .env.example)`);
  return v;
}

export const CLIENT_ID = () => required("SPOTIFY_CLIENT_ID");
export const REDIRECT_URI = () =>
  process.env.SPOTIFY_REDIRECT_URI ?? "http://127.0.0.1:8888/callback";
export const TOKEN_PATH = path.join(ROOT, ".tokens.json");

// Scopes = the permissions we ask the user for. Ask only for what tools need.
export const SCOPES = [
  "playlist-read-private",
  "playlist-read-collaborative",
  "playlist-modify-private",
  "playlist-modify-public",
  "user-read-playback-state",
  "user-modify-playback-state",
  "user-read-currently-playing",
  "user-read-recently-played", // Phase 2 (no-repeat discovery)
  "user-top-read",             // Phase 2
];
