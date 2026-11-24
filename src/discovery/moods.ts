// Mood presets = starter search queries + rules. Claude can still pass its own
// queries; these exist so "gym mix" works in one call and stays consistent.
// Spotify search has no "energy" filter anymore (audio-features is gone), so
// energy is steered by the words in the queries.
export const MOODS = {
  gym: {
    label: "Gym",
    queries: ["haryanvi gym", "punjabi gym workout", "desi hip hop hard", "hindi rap aggressive", "haryanvi bass", "punjabi drill"],
    size: 30,
  },
  commute: {
    label: "Commute",
    queries: ["punjabi hip hop", "haryanvi new", "desi hip hop", "hindi rap chill", "punjabi trending"],
    size: 25,
  },
  focus: {
    label: "Focus (work)",
    queries: ["lofi hindi", "desi lofi beats", "punjabi lofi", "instrumental hip hop india", "hindi rap instrumental"],
    size: 30,
  },
  party: {
    label: "Weekend party",
    queries: ["punjabi party", "haryanvi dj", "bollywood party rap", "desi party hip hop", "punjabi bhangra remix"],
    size: 35,
  },
  driving_calm: {
    label: "Driving practice (calm)",
    queries: ["punjabi soft", "hindi chill acoustic", "punjabi lofi", "desi indie calm", "hindi soft romantic"],
    size: 20,
  },
  driving_confident: {
    label: "Confident driving (loud)",
    queries: ["haryanvi car songs", "punjabi gaddi songs", "desi hip hop swag", "punjabi attitude", "haryanvi attitude"],
    size: 25,
  },
} as const;

export type Mood = keyof typeof MOODS;
