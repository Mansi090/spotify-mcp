import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { ROOT } from "../config.js";

/**
 * Lyrics "vibe check" engine.
 *
 * COPYRIGHT RULE: lyric text only ever lives in a local variable inside
 * analyzeTrack(). We score it, then let it be garbage-collected. Nothing that
 * leaves this file (return values, cache, logs) contains a single lyric line —
 * only numbers and labels derived from it.
 */

export const THEMES = [
  "attitude", "heartbreak", "love", "party", "motivation", "desi_pride", "gangster",
] as const;
export type Theme = (typeof THEMES)[number];

// Keyword lists: English + romanized Hindi/Punjabi + a few Devanagari/Gurmukhi words.
// Violence words live ONLY under "gangster" so "attitude" stays about swag.
const KEYWORDS: Record<Theme, string[]> = {
  attitude: [
    "swag", "boss", "king", "flex", "drip", "brand", "rich", "money", "diamond", "rolex",
    "gucci", "level", "haters", "hater", "attitude", "style", "chain", "lambo",
    "jatt", "jatti", "gaddi", "thar", "rutba", "tor", "nakhra", "fukre", "status",
    "ठाठ", "रुतबा", "स्वैग", "ਜੱਟ", "ਗੱਡੀ", "ਟੌਰ",
  ],
  heartbreak: [
    "tears", "cry", "crying", "broken", "goodbye", "alone", "lonely", "hurt", "pain",
    "miss you", "lost you", "bewafa", "dard", "judaai", "judai", "tanha", "rona", "ro",
    "dil toot", "toota", "tutt", "hanju", "dhokha", "yaad", "beqadar",
    "दर्द", "आंसू", "बेवफा", "जुदाई", "ਦਰਦ", "ਹੰਝੂ", "ਯਾਦ",
  ],
  love: [
    "love", "baby", "heart", "kiss", "darling", "forever", "romance",
    "pyaar", "pyar", "ishq", "mohabbat", "dil", "jaan", "sajna", "sohniye", "heeriye",
    "mahi", "mahiya", "sanam", "dildaar", "chann", "akhiyan", "naina",
    "प्यार", "इश्क", "दिल", "जान", "ਪਿਆਰ", "ਇਸ਼ਕ", "ਦਿਲ",
  ],
  party: [
    "party", "dance", "club", "dj", "drink", "shots", "tonight", "floor", "beat",
    "nachna", "nach", "nacho", "bhangra", "daaru", "daru", "peg", "botal", "sharaab",
    "thumka", "naach", "ਨੱਚ", "ਦਾਰੂ", "नाच", "दारू",
  ],
  motivation: [
    "hustle", "grind", "dream", "dreams", "rise", "work", "never give up", "success",
    "struggle", "goal", "fight", "win", "mehnat", "sapne", "sapna", "himmat", "manzil",
    "jeet", "haar", "kamyabi", "sangharsh", "mehnatan",
    "मेहनत", "सपने", "मंजिल", "ਮਿਹਨਤ", "ਸੁਪਨੇ",
  ],
  desi_pride: [
    "pind", "punjab", "haryana", "desi", "khet", "tractor", "kisan", "maa", "bebe",
    "bapu", "gabru", "mitti", "chaudhary", "chhora", "chhori", "gaam", "jaat", "sardar",
    "pagg", "dhol", "village", "hukka", "lassi", "fasal", "majha", "malwa", "doaba",
    "पिंड", "गाम", "हरियाणा", "छोरा", "ਪਿੰਡ", "ਪੰਜਾਬ", "ਬਾਪੂ", "ਮਿੱਟੀ",
  ],
  gangster: [
    "gun", "guns", "glock", "bullet", "bullets", "shoot", "shooter", "kill", "blood",
    "gang", "gangster", "enemy", "war", "fire", "trigger", "33", "bandook", "goli",
    "golian", "hathyar", "dushman", "vairi", "khoon", "fire", "maut", "kaatil",
    "beretta", "ak47", "dabb", "dunali", "जंग", "गोली", "बंदूक", "दुश्मन",
    "ਗੋਲੀ", "ਬੰਦੂਕ", "ਵੈਰੀ", "ਹਥਿਆਰ",
  ],
};

export type VibeMeta = {
  lyrics_found: boolean;
  instrumental?: boolean;
  language_guess: string;
  themes: Partial<Record<Theme, number>>;
  top_theme: Theme | null;
  checked_at: string;
};

// ---- cache (metadata only, keyed by Spotify track id) --------------------
const CACHE_PATH = path.join(ROOT, ".lyrics-cache.json");
let cache: Record<string, VibeMeta> | null = null;

async function loadCache() {
  if (!cache) {
    try { cache = JSON.parse(await readFile(CACHE_PATH, "utf8")); }
    catch { cache = {}; }
  }
  return cache!;
}
export async function saveCache() {
  if (cache) await writeFile(CACHE_PATH, JSON.stringify(cache, null, 1));
}

// ---- LRCLIB fetch ---------------------------------------------------------
const UA = { "User-Agent": "spotify-mcp/0.1" };

async function lrclib(params: Record<string, string>): Promise<any> {
  const url = new URL("https://lrclib.net/api/search");
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  const res = await fetch(url, { headers: UA });
  if (!res.ok) return [];
  return res.json();
}

/** Spotify names carry noise like "(feat. X)" or "- Remix" that LRCLIB won't match. */
const cleanName = (s: string) => s.replace(/\s*[\(\[].*?[\)\]]/g, "").replace(/\s+-\s+.*$/, "").trim();

// Returns lyric text (in memory only!) or null / "instrumental".
async function fetchLyrics(t: any): Promise<string | null | "instrumental"> {
  const name = cleanName(t.name);
  const artist = t.artists?.[0]?.name ?? "";
  let hits: any[] = await lrclib({ track_name: name, artist_name: artist });
  if (!hits.length) hits = await lrclib({ q: `${name} ${artist}` });
  if (!hits.length) return null;
  // Prefer the result whose duration is closest to Spotify's (same recording).
  const dur = (t.duration_ms ?? 0) / 1000;
  hits.sort((a, b) => Math.abs(a.duration - dur) - Math.abs(b.duration - dur));
  const best = hits.find((h) => h.plainLyrics) ?? hits[0];
  if (best.instrumental) return "instrumental";
  return best.plainLyrics ?? null;
}

// ---- scoring ---------------------------------------------------------------
function guessLanguage(text: string): string {
  const count = (re: RegExp) => (text.match(re) ?? []).length;
  const deva = count(/[ऀ-ॿ]/g), guru = count(/[਀-੿]/g), latin = count(/[a-zA-Z]/g);
  if (guru > deva && guru > latin * 0.3) return "punjabi (gurmukhi)";
  if (deva > latin * 0.3) return "hindi/haryanvi (devanagari)";
  const lower = ` ${text.toLowerCase()} `;
  const desi = [" hai ", " nu ", " ni ", " te ", " da ", " di ", " ke ", " ka ", " mera ", " tera ", " tenu ", " menu ", " nahi ", " kar "]
    .reduce((n, w) => n + lower.split(w).length - 1, 0);
  const words = lower.split(/\s+/).length;
  if (desi / words > 0.03) return "desi (romanized hindi/punjabi)";
  return latin ? "english/latin" : "unknown";
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// \b doesn't work for Devanagari/Gurmukhi, so use Unicode-aware boundaries.
const matcher = (kw: string) => new RegExp(`(?<![\\p{L}\\p{M}])${escape(kw)}(?![\\p{L}\\p{M}])`, "giu");
const MATCHERS = Object.fromEntries(
  THEMES.map((th) => [th, [...new Set(KEYWORDS[th])].map(matcher)]),
) as Record<Theme, RegExp[]>;

/** Score 0-1 per theme: keyword hits per 100 words, capped at 1 (≈5 hits/100 words = max). */
function score(text: string) {
  const words = Math.max(1, text.split(/\s+/).length);
  const themes: Partial<Record<Theme, number>> = {};
  for (const th of THEMES) {
    const hits = MATCHERS[th].reduce((n, re) => n + (text.match(re)?.length ?? 0), 0);
    themes[th] = Math.round(Math.min(1, (hits / words) * 100 / 5) * 100) / 100;
  }
  const top = THEMES.reduce((a, b) => ((themes[b] ?? 0) > (themes[a] ?? 0) ? b : a));
  return { themes, top_theme: (themes[top] ?? 0) > 0 ? top : null };
}

/** Main entry: Spotify track object -> metadata (cached). Lyrics never escape. */
export async function analyzeTrack(t: any): Promise<VibeMeta> {
  const c = await loadCache();
  if (c[t.id]) return c[t.id];
  let meta: VibeMeta;
  const lyrics = await fetchLyrics(t).catch(() => null);
  if (!lyrics || lyrics === "instrumental") {
    meta = { lyrics_found: false, instrumental: lyrics === "instrumental", language_guess: "unknown", themes: {}, top_theme: null, checked_at: new Date().toISOString() };
  } else {
    meta = { lyrics_found: true, language_guess: guessLanguage(lyrics), ...score(lyrics), checked_at: new Date().toISOString() };
  }
  c[t.id] = meta;
  return meta;
}
