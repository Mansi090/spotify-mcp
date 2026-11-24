#!/usr/bin/env node
// One-time login: `npm run login`. Opens the browser, catches the redirect on a
// tiny local HTTP server, trades the code for tokens, saves them, exits.
import http from "node:http";
import { exec } from "node:child_process";
import { CLIENT_ID, REDIRECT_URI, SCOPES } from "../config.js";
import { makePkcePair, randomState } from "./pkce.js";
import { requestToken } from "./tokenStore.js";

const redirect = new URL(REDIRECT_URI());
const { verifier, challenge } = makePkcePair();
const state = randomState(); // CSRF guard: we only accept a callback carrying this value

const authUrl = new URL("https://accounts.spotify.com/authorize");
authUrl.search = new URLSearchParams({
  response_type: "code",
  client_id: CLIENT_ID(),
  redirect_uri: redirect.toString(),
  scope: SCOPES.join(" "),
  code_challenge_method: "S256",
  code_challenge: challenge,
  state,
}).toString();

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", redirect.origin);
  if (url.pathname !== redirect.pathname) return res.writeHead(404).end();

  const done = (msg: string, code = 0) => {
    res.writeHead(200, { "Content-Type": "text/html" }).end(`<h2>${msg}</h2>You can close this tab.`);
    console.log(msg);
    server.close();
    process.exitCode = code;
  };

  if (url.searchParams.get("state") !== state) return done("State mismatch, aborting.", 1);
  const err = url.searchParams.get("error");
  if (err) return done(`Spotify said: ${err}`, 1);

  try {
    await requestToken({
      grant_type: "authorization_code",
      code: url.searchParams.get("code")!,
      redirect_uri: redirect.toString(),
      code_verifier: verifier,
    });
    done("Logged in to Spotify. Tokens saved to .tokens.json");
  } catch (e) {
    done(`Login failed: ${(e as Error).message}`, 1);
  }
});

server.listen(Number(redirect.port), redirect.hostname, () => {
  console.log("Opening browser for Spotify login...\nIf it doesn't open, visit:\n" + authUrl);
  exec(`open "${authUrl}"`); // macOS
});
