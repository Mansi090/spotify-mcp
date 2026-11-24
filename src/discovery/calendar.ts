// Calendar helpers: a tiny ICS parser + "event -> mood" rules.
// No Google OAuth: Claude's own Calendar connector usually passes events in.
// The ICS URL is only a standalone fallback (Google Calendar > Settings >
// "Secret address in iCal format").
import type { Mood } from "./moods.js";

export const DEFAULT_TZ = "Asia/Kolkata";
export interface CalEvent { title: string; start: Date; end: Date; allDay?: boolean }

// How far a timezone is from UTC (ms) at a given instant. Intl knows DST rules,
// so we format the instant in that zone and diff it against UTC.
function tzOffsetMs(at: Date, tz: string): number {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit",
    }).formatToParts(at).map((x) => [x.type, x.value]),
  );
  const asUtc = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
  return asUtc - at.getTime();
}

// "Wall clock time in tz" -> real instant. Guess as UTC, then subtract the offset.
export function zonedTime(y: number, mo: number, d: number, h: number, mi: number, s: number, tz: string): Date {
  const guess = Date.UTC(y, mo - 1, d, h, mi, s);
  return new Date(guess - tzOffsetMs(new Date(guess), tz));
}

// YYYY-MM-DD of an instant as seen in tz (used for "today").
export function dateInTz(at: Date, tz = DEFAULT_TZ): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(at);
}
export function hhmm(at: Date, tz = DEFAULT_TZ): string {
  return new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(at);
}

// Parse one DTSTART/DTEND line. Three shapes exist in the wild:
//   DTSTART:20261124T090000Z            -> UTC ('Z' = Zulu)
//   DTSTART;TZID=Asia/Kolkata:20261124T090000 -> wall time in that zone
//   DTSTART;VALUE=DATE:20261124          -> all-day
function parseIcsDate(params: string, value: string, fallbackTz: string): { date: Date; allDay: boolean } | null {
  const m = value.match(/^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/);
  if (!m) return null;
  const [, y, mo, d, h, mi, s, z] = m;
  const tz = params.match(/TZID=([^;:]+)/)?.[1]?.replace(/"/g, "") ?? fallbackTz;
  if (h === undefined) return { date: zonedTime(+y, +mo, +d, 0, 0, 0, fallbackTz), allDay: true };
  if (z) return { date: new Date(Date.UTC(+y, +mo - 1, +d, +h, +mi, +(s ?? 0))), allDay: false };
  let date: Date;
  try { date = zonedTime(+y, +mo, +d, +h, +mi, +(s ?? 0), tz); }
  catch { date = zonedTime(+y, +mo, +d, +h, +mi, +(s ?? 0), fallbackTz); } // unknown/Windows TZID names
  return { date, allDay: false };
}

/**
 * Minimal ICS parser. ICS is line-based text: BEGIN:VEVENT ... END:VEVENT blocks
 * of KEY;PARAMS:VALUE lines. Long lines are "folded": continued on the next line
 * starting with a space/tab, so we unfold first. (No RRULE/recurrence support.)
 */
export function parseIcs(text: string, fallbackTz = DEFAULT_TZ): CalEvent[] {
  const lines = text.replace(/\r\n/g, "\n").replace(/\n[ \t]/g, "").split("\n");
  const out: CalEvent[] = [];
  let cur: { title?: string; start?: any; end?: any } | null = null;
  for (const line of lines) {
    if (line === "BEGIN:VEVENT") { cur = {}; continue; }
    if (line === "END:VEVENT") {
      if (cur?.start) {
        const start = cur.start.date as Date;
        // No DTEND: all-day = 1 day, timed = treat as 1 hour.
        const end = cur.end?.date ?? new Date(start.getTime() + (cur.start.allDay ? 864e5 : 36e5));
        out.push({ title: cur.title ?? "(no title)", start, end, allDay: cur.start.allDay });
      }
      cur = null; continue;
    }
    if (!cur) continue;
    const colon = line.indexOf(":");
    if (colon < 0) continue;
    const [key, ...rest] = line.slice(0, colon).split(";");
    const params = rest.join(";"), value = line.slice(colon + 1);
    if (key === "SUMMARY") cur.title = value.replace(/\\([,;\\])/g, "$1").replace(/\\n/gi, " ");
    else if (key === "DTSTART") cur.start = parseIcsDate(params, value, fallbackTz);
    else if (key === "DTEND") cur.end = parseIcsDate(params, value, fallbackTz);
  }
  return out;
}

export async function fetchIcsEvents(url: string): Promise<CalEvent[]> {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`Couldn't fetch calendar ICS (${r.status}). Check GOOGLE_CALENDAR_ICS_URL.`);
  return parseIcs(await r.text());
}

// Keyword rules, checked in order — first match wins (gym before "work" so
// "workout" isn't read as work). \b = word boundary.
const RULES: { mood: Mood; re: RegExp; why: string }[] = [
  { mood: "gym", re: /\b(gym|workout|work out|run|running|training|lift)\b/i, why: "workout -> high-energy gym mix" },
  { mood: "driving_calm", re: /\b(drive|driving|lesson)\b/i, why: "driving -> calm, low-distraction music" },
  { mood: "commute", re: /\b(commute|travel|cab|office|uber|ola)\b/i, why: "on the move -> commute mix" },
  { mood: "party", re: /\b(party|dinner|birthday|weekend)\b/i, why: "social -> party mix" },
  { mood: "focus", re: /\b(meeting|standup|stand-up|sprint|sync|work|focus|deep work|coding|review|1:1)\b/i, why: "work block -> lofi/instrumental focus" },
];

export function moodFor(title: string): { mood: Mood | null; why: string } {
  const r = RULES.find((x) => x.re.test(title));
  return r ? { mood: r.mood, why: r.why } : { mood: null, why: "no keyword matched — your call" };
}

export const PRE_GYM_MIN = 15;
