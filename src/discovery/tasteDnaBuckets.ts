// Classify an artist into a "language/scene" bucket.
// Spotify's `genres` array is often EMPTY for desi artists, so we use two passes:
// 1) keyword match on genres (cheap, works when Spotify knows the scene)
// 2) a small hand-written map of artists we know (fallback)
// Order matters: "punjabi hip hop" should land in Punjabi, so specific
// language buckets are checked before the generic hip hop bucket.

export const BUCKETS = [
  "Punjabi",
  "Haryanvi",
  "Hindi/Bollywood",
  "Desi hip hop/rap",
  "English/International",
  "Devotional",
  "Other",
] as const;
export type Bucket = (typeof BUCKETS)[number];

const GENRE_RULES: [Bucket, RegExp][] = [
  ["Punjabi", /punjabi|bhangra/i],
  ["Haryanvi", /haryanvi/i],
  ["Desi hip hop/rap", /desi hip hop|desi rap|indian hip hop|hindi hip hop|gully/i],
  ["Hindi/Bollywood", /bollywood|filmi|hindi|indian pop|sufi|ghazal/i],
  ["English/International", /\b(pop|rap|hip hop|r&b|rock|edm|house|trap|indie|k-pop|latin)\b/i],
];

// Lowercased names -> bucket. Keep it short; it's just a safety net.
const KNOWN: Record<string, Bucket> = {
  "sidhu moose wala": "Punjabi", "karan aujla": "Punjabi", "diljit dosanjh": "Punjabi",
  "ap dhillon": "Punjabi", "shubh": "Punjabi", "gurinder gill": "Punjabi",
  "amrit maan": "Punjabi", "babbu maan": "Punjabi", "garry sandhu": "Punjabi",
  "masoom sharma": "Haryanvi", "sapna choudhary": "Haryanvi", "dhanda nyoliwala": "Haryanvi",
  "raj mawar": "Haryanvi", "khasa aala chahar": "Haryanvi", "amanraj gill": "Haryanvi",
  "divine": "Desi hip hop/rap", "raftaar": "Desi hip hop/rap", "kr$na": "Desi hip hop/rap",
  "seedhe maut": "Desi hip hop/rap", "emiway bantai": "Desi hip hop/rap", "emiway": "Desi hip hop/rap",
  "badshah": "Desi hip hop/rap", "mc stan": "Desi hip hop/rap", "king": "Desi hip hop/rap",
  "hanumankind": "Desi hip hop/rap", "yo yo honey singh": "Desi hip hop/rap",
  "arijit singh": "Hindi/Bollywood", "pritam": "Hindi/Bollywood", "shreya ghoshal": "Hindi/Bollywood",
  "a.r. rahman": "Hindi/Bollywood", "vishal mishra": "Hindi/Bollywood",
  "hariharan": "Devotional", "lalit sen": "Devotional", "gulshan kumar": "Devotional",
  "anuradha paudwal": "Devotional", "hariom sharan": "Devotional", "jagjit singh": "Devotional",
  "hammy muzic": "Punjabi", "zehr vibe": "Punjabi", "legacy": "Punjabi", "smg": "Punjabi",
  "virk andaaz": "Punjabi", "gurlez akhtar": "Punjabi", "parmish verma": "Punjabi",
  "kala dighal": "Haryanvi", "d naveen": "Haryanvi", "shiva choudhary": "Haryanvi", "himanshu kaushik": "Haryanvi",
};

export function classifyArtist(name: string, genres: string[] = []): Bucket {
  const g = genres.join(" | ");
  if (g) for (const [bucket, re] of GENRE_RULES) if (re.test(g)) return bucket;
  return KNOWN[name.toLowerCase().trim()] ?? "Other";
}
