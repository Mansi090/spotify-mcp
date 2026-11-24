import crypto from "node:crypto";

// PKCE = "Proof Key for Code Exchange". Instead of a client SECRET (which a
// local app can't keep secret), we invent a random verifier, send its SHA-256
// hash (the challenge) when asking for a code, then prove we own it by sending
// the raw verifier when trading the code for tokens. A stolen code is useless.
const b64url = (buf: Buffer) =>
  buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

export function makePkcePair() {
  const verifier = b64url(crypto.randomBytes(64));
  const challenge = b64url(crypto.createHash("sha256").update(verifier).digest());
  return { verifier, challenge };
}

export const randomState = () => b64url(crypto.randomBytes(16));
