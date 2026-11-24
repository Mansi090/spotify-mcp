import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { spotify } from "../spotify/client.js";
import { buildTrackList, createPlaylistWith } from "../discovery/builder.js";
import { MOODS, type Mood } from "../discovery/moods.js";
import {
  DEFAULT_TZ, PRE_GYM_MIN, dateInTz, fetchIcsEvents, hhmm, moodFor, type CalEvent,
} from "../discovery/calendar.js";
import { wrap } from "./util.js";

// Same event shape for both tools. Claude fills it from its Google Calendar connector.
const eventsSchema = z
  .array(z.object({
    title: z.string(),
    start: z.string().describe("ISO 8601, e.g. 2026-11-24T19:00:00+05:30"),
    end: z.string().describe("ISO 8601"),
  }))
  .optional()
  .describe("Today's calendar events. Omit to use GOOGLE_CALENDAR_ICS_URL instead.");

// Where events come from: passed in (preferred) or the ICS fallback.
async function loadEvents(events: { title: string; start: string; end: string }[] | undefined): Promise<CalEvent[]> {
  if (events) {
    return events.map((e) => {
      const start = new Date(e.start), end = new Date(e.end);
      if (isNaN(+start) || isNaN(+end)) throw new Error(`Bad date in event "${e.title}" — use ISO 8601.`);
      return { title: e.title, start, end };
    });
  }
  const url = process.env.GOOGLE_CALENDAR_ICS_URL;
  if (url) return fetchIcsEvents(url);
  throw new Error(
    "No events. Either (1) pass `events` — fetch them with your Google Calendar connector first, or " +
      "(2) set GOOGLE_CALENDAR_ICS_URL to the calendar's 'Secret address in iCal format' (Google Calendar settings).",
  );
}

interface Slot { start: Date; end: Date; event: string; mood: Mood | null; why: string }

// Turn events into a timeline of mood slots for one day.
function plan(all: CalEvent[], date: string): Slot[] {
  const day = all
    .filter((e) => !e.allDay && dateInTz(e.start, DEFAULT_TZ) === date)
    .sort((a, b) => +a.start - +b.start);
  const slots: Slot[] = [];
  for (const e of day) {
    const m = moodFor(e.title);
    if (m.mood === "gym") {
      // Hype block right before the gym so you walk in charged up.
      const pre = new Date(+e.start - PRE_GYM_MIN * 60_000);
      slots.push({ start: pre, end: e.start, event: `Pre-gym (${e.title})`, mood: "gym", why: `${PRE_GYM_MIN} min hype before your workout` });
    }
    slots.push({ start: e.start, end: e.end, event: e.title, ...m });
  }
  return slots;
}

const fmt = (s: Slot) => ({
  time: `${hhmm(s.start)}–${hhmm(s.end)}`, event: s.event, mood: s.mood, mood_label: s.mood ? MOODS[s.mood].label : null, why: s.why,
});

export function registerCalendarTools(server: McpServer) {
  server.registerTool(
    "plan_music_for_day",
    {
      description:
        "Calendar-aware music plan: maps each event of the day to a mood (focus for work/meetings, gym " +
        "+ 15-min pre-gym hype, driving_calm, commute, party) and lists free gaps. Get events from your " +
        "Google Calendar connector and pass them in; otherwise the server uses GOOGLE_CALENDAR_ICS_URL. " +
        `Times shown in ${DEFAULT_TZ}.`,
      inputSchema: {
        events: eventsSchema,
        date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe("YYYY-MM-DD, default today"),
      },
    },
    wrap(async ({ events, date }) => {
      const d = date ?? dateInTz(new Date());
      const slots = plan(await loadEvents(events), d);
      // Gaps = space between consecutive slots (overlaps just produce no gap).
      const gaps: { time: string; minutes: number }[] = [];
      for (let i = 1; i < slots.length; i++) {
        const prevEnd = Math.max(...slots.slice(0, i).map((s) => +s.end));
        const mins = Math.round((+slots[i].start - prevEnd) / 60_000);
        if (mins >= 15) gaps.push({ time: `${hhmm(new Date(prevEnd))}–${hhmm(slots[i].start)}`, minutes: mins });
      }
      return { date: d, timezone: DEFAULT_TZ, timeline: slots.map(fmt), gaps,
        tip: slots.length ? "Use start_music_for_now (or mood_mix) to play a slot." : "No timed events that day." };
    }),
  );

  server.registerTool(
    "start_music_for_now",
    {
      description:
        "Pick the mood for the event happening now (or the next one today) and either suggest it, " +
        "build a mood playlist (create_playlist=true) and/or start playing it (play=true, needs an active " +
        "Spotify device). Pass events from your Calendar connector, or rely on GOOGLE_CALENDAR_ICS_URL.",
      inputSchema: {
        events: eventsSchema,
        create_playlist: z.boolean().default(false),
        play: z.boolean().default(false).describe("Start playback (implies create_playlist)"),
      },
    },
    wrap(async ({ events, create_playlist, play }) => {
      const now = new Date();
      const slots = plan(await loadEvents(events), dateInTz(now));
      const current = slots.find((s) => s.start <= now && now < s.end && s.mood);
      const next = slots.find((s) => s.start > now && s.mood);
      const pick = current ?? next;
      if (!pick) return { message: "Nothing mood-worthy now or later today. Try mood_mix directly.", timeline: slots.map(fmt) };

      const mood = pick.mood!;
      const out: any = { status: current ? "now" : "next", slot: fmt(pick) };
      if (!create_playlist && !play) return { ...out, suggestion: `Call again with play=true to start a ${MOODS[mood].label} mix.` };

      const m = MOODS[mood];
      const { tracks } = await buildTrackList({ queries: [...m.queries], size: m.size, excludeHeard: true, maxPerArtist: 2 });
      if (!tracks.length) return { ...out, message: "Couldn't find fresh tracks for this mood." };
      const playlist = await createPlaylistWith(
        `${m.label} · ${pick.event}`.slice(0, 100), `Calendar mix for "${pick.event}" (${fmt(pick).time})`, tracks.map((t) => t.uri),
      );
      out.playlist = { ...playlist, tracks: tracks.length };
      if (play) {
        // context_uri plays a whole playlist/album (vs `uris` for single tracks).
        // client.ts turns "no active device" 404s into a friendly message; we catch
        // it so the playlist still gets reported.
        try {
          await spotify("PUT", "/me/player/play", { body: { context_uri: `spotify:playlist:${playlist.id}` } });
          out.playing = true;
        } catch (e) {
          out.playing = false;
          out.play_error = e instanceof Error ? e.message : String(e);
        }
      }
      return out;
    }),
  );
}
