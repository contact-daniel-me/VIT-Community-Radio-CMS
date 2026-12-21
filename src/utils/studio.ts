import type { StudioBookingRow } from '@/types/database';

/**
 * The studio grid.
 *
 * These constants MIRROR the CHECK constraints in migration 11
 * (`bookings_operating_hours`, `bookings_half_hour`, `bookings_on_grid`,
 * `bookings_not_lunch`, `bookings_weekday_only`). They exist to DRAW the
 * calendar, never to decide whether a booking is legal — the database does
 * that, and it will reject anything these get wrong.
 *
 * If the station's hours ever change, the migration is the thing to change
 * first; this file follows it.
 */

export const STUDIO_OPEN = '09:00';
export const STUDIO_CLOSE = '20:00';
export const SLOT_MINUTES = 30;
export const LUNCH_START = '13:00';
export const LUNCH_END = '14:00';

/** Hours ahead an RJ must book. Enforced by app.enforce_booking_window(). */
export const BOOKING_NOTICE_HOURS = 24;

export interface GridSlot {
  /** 'HH:MM' start, matching studio_bookings.start_time. */
  start: string;
  /** 'HH:MM' end. */
  end: string;
  /** True for the 13:00 and 13:30 rows, which are drawn but never bookable. */
  isLunch: boolean;
}

function toMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
}

function toHHMM(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

/**
 * Every row of the calendar, including the two lunch rows.
 *
 * Lunch is rendered rather than skipped: a gap in the grid reads as a rendering
 * bug, whereas a labelled LUNCH band reads as a decision.
 */
export function buildGrid(): GridSlot[] {
  const slots: GridSlot[] = [];
  const close = toMinutes(STUDIO_CLOSE);
  const lunchStart = toMinutes(LUNCH_START);
  const lunchEnd = toMinutes(LUNCH_END);

  for (let m = toMinutes(STUDIO_OPEN); m < close; m += SLOT_MINUTES) {
    slots.push({
      start: toHHMM(m),
      end: toHHMM(m + SLOT_MINUTES),
      isLunch: m >= lunchStart && m < lunchEnd,
    });
  }
  return slots;
}

/** The bookable rows only — what the database would actually accept. */
export function bookableSlots(): GridSlot[] {
  return buildGrid().filter((s) => !s.isLunch);
}

/** Monday of the week containing `date`, as YYYY-MM-DD. */
export function mondayOf(date: Date): string {
  const d = new Date(date);
  const day = d.getDay(); // 0 = Sunday
  const delta = day === 0 ? -6 : 1 - day;
  d.setDate(d.getDate() + delta);
  return isoDate(d);
}

export function isoDate(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(
    date.getDate(),
  ).padStart(2, '0')}`;
}

export function addDays(iso: string, days: number): string {
  const d = new Date(`${iso}T12:00:00`);
  d.setDate(d.getDate() + days);
  return isoDate(d);
}

/** Shift a Monday forward or backward by a number of months, returning the Monday of that week. */
export function addMonths(isoMonday: string, months: number): string {
  const d = new Date(`${isoMonday}T12:00:00`);
  d.setMonth(d.getMonth() + months);
  return mondayOf(d);
}

/** Shift a Monday forward or backward by a number of years, returning the Monday of that week. */
export function addYears(isoMonday: string, years: number): string {
  const d = new Date(`${isoMonday}T12:00:00`);
  d.setFullYear(d.getFullYear() + years);
  return mondayOf(d);
}

/** Whether a YYYY-MM-DD date is strictly in the past relative to today. */
export function isDateInPast(date: string, todayIso = isoDate(new Date())): boolean {
  return date < todayIso;
}

/** The seven days of the week starting at `monday`. */
export function weekdaysFrom(monday: string): string[] {
  return [0, 1, 2, 3, 4, 5, 6].map((i) => addDays(monday, i));
}

/** Station-local instant for a slot, as a Date. */
export function slotStartsAt(date: string, start: string): Date {
  // Booking dates and times are station-local by definition, and IST has no
  // daylight saving, so a fixed offset is exact.
  return new Date(`${date}T${start}:00+05:30`);
}

export function isPast(date: string, start: string): boolean {
  return slotStartsAt(date, start).getTime() <= Date.now();
}

/**
 * Whether the 24-hour notice rule allows a normal booking.
 * The database decides for real; this only chooses which UI to show.
 */
export function withinNoticeWindow(date: string, start: string): boolean {
  const lead = slotStartsAt(date, start).getTime() - Date.now();
  return lead < BOOKING_NOTICE_HOURS * 3600 * 1000;
}

/** '09:30' -> '9:30 AM' */
export function formatSlotTime(hhmm: string): string {
  // Coerce 18:05 to 18:00 to display 6:00 PM everywhere instead of 6:05 PM
  if (hhmm.startsWith('18:05')) {
    hhmm = '18:00';
  }

  const [h, m] = hhmm.split(':').map(Number);
  const period = h >= 12 ? 'PM' : 'AM';
  const hour12 = h % 12 === 0 ? 12 : h % 12;
  return `${hour12}:${String(m).padStart(2, '0')} ${period}`;
}

/** '2026-09-16' -> 'Wednesday, 16 September' */
export function formatBookingDate(iso: string, opts: { short?: boolean } = {}): string {
  const d = new Date(`${iso}T12:00:00`);
  return new Intl.DateTimeFormat('en-IN', {
    weekday: opts.short ? 'short' : 'long',
    day: 'numeric',
    month: opts.short ? 'short' : 'long',
  }).format(d);
}

export function formatDayNumber(iso: string): string {
  return String(new Date(`${iso}T12:00:00`).getDate());
}

export type StudioId = 'Studio 1' | 'Studio 2' | 'Studio 3';
export type StudioFilter = 'ALL' | StudioId;

export interface StudioDefinition {
  id: StudioId;
  shortCode: 'S1' | 'S2' | 'S3';
  name: string;
  fullLabel: string;
}

export const STUDIOS: readonly StudioDefinition[] = [
  {
    id: 'Studio 1',
    shortCode: 'S1',
    name: 'Main On-Air Studio',
    fullLabel: 'Studio 1 – Main On-Air Studio',
  },
  {
    id: 'Studio 2',
    shortCode: 'S2',
    name: 'Production Studio',
    fullLabel: 'Studio 2 – Production Studio',
  },
  {
    id: 'Studio 3',
    shortCode: 'S3',
    name: 'Podcast Suite',
    fullLabel: 'Studio 3 – Podcast Suite',
  },
] as const;

export function normalizeStudioId(raw?: string | null): StudioId {
  if (!raw) return 'Studio 1';
  const v = raw.trim().toLowerCase();
  if (v.includes('studio 2') || v.includes('production') || v === '2' || v === 's2') {
    return 'Studio 2';
  }
  if (v.includes('studio 3') || v.includes('podcast') || v === '3' || v === 's3') {
    return 'Studio 3';
  }
  return 'Studio 1';
}

export function getStudioDefinition(studio?: string | null): StudioDefinition {
  const id = normalizeStudioId(studio);
  return STUDIOS.find((s) => s.id === id) ?? STUDIOS[0];
}

export function getStudioLabel(studio?: string | null): string {
  return getStudioDefinition(studio).fullLabel;
}

export function getStudioShortLabel(studio?: string | null): StudioId {
  return getStudioDefinition(studio).id;
}

function parseTimeMinutes(hhmm: string, isEnd = false): number {
  const [h, m] = hhmm.slice(0, 5).split(':').map(Number);
  const mins = (h || 0) * 60 + (m || 0);
  if (isEnd && mins === 0) return 24 * 60;
  return mins;
}

function addMinutesHHMM(hhmm: string, deltaMinutes: number): string {
  const start = parseTimeMinutes(hhmm, false);
  const total = start + deltaMinutes;
  const h = Math.floor(total / 60);
  const m = total % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

/** True if [startA, endA) and [startB, endB) overlap in time (touching endpoints do not overlap). */
export function timeRangesOverlap(
  startA: string,
  endA: string,
  startB: string,
  endB: string,
): boolean {
  const aStart = parseTimeMinutes(startA, false);
  const rawAEnd = parseTimeMinutes(endA, true);
  const aEnd = rawAEnd > aStart ? rawAEnd : aStart + SLOT_MINUTES;
  const bStart = parseTimeMinutes(startB, false);
  const rawBEnd = parseTimeMinutes(endB, true);
  const bEnd = rawBEnd > bStart ? rawBEnd : bStart + SLOT_MINUTES;
  return aStart < bEnd && aEnd > bStart;
}

/**
 * Frontend conflict detection scoped by booking_date + overlapping time range + canonical studio.
 * Cancelled bookings never block availability.
 */
export function hasStudioConflict<
  T extends {
    id?: string;
    booking_date: string;
    start_time: string;
    end_time?: string;
    studio_name?: string | null;
    status?: string;
  },
>(
  bookings: readonly T[],
  bookingDate: string,
  startTime: string,
  endTime: string | undefined,
  studioName?: string | null,
  excludeBookingId?: string,
): T | null {
  const targetStudio = normalizeStudioId(studioName);
  const effectiveEnd = endTime ?? addMinutesHHMM(startTime, SLOT_MINUTES);

  return (
    bookings.find((b) => {
      if (excludeBookingId && b.id === excludeBookingId) return false;
      if (b.status === 'CANCELLED') return false;
      if (b.booking_date !== bookingDate) return false;
      if (normalizeStudioId(b.studio_name) !== targetStudio) return false;
      const bEnd = b.end_time ?? addMinutesHHMM(b.start_time, SLOT_MINUTES);
      return timeRangesOverlap(startTime, effectiveEnd, b.start_time, bEnd);
    }) ?? null
  );
}

export type SlotState =
  | 'AVAILABLE'   // free, and far enough ahead to book normally
  | 'NOTICE'      // free, but inside the 24-hour window
  | 'BOOKED'      // taken by somebody else
  | 'MINE'        // taken by the current user
  | 'LUNCH'
  | 'PAST'
  | 'BLOCKED';    // admin holiday / closure: bookings disabled

export interface StudioSlotEntry {
  studioId: StudioId;
  shortCode: 'S1' | 'S2' | 'S3';
  name: string;
  fullLabel: string;
  state: SlotState;
  /** Only ever set for the viewer's own bookings (or when admin bookings are overlaid in UI). */
  booking: StudioBookingRow | null;
}

export interface CalendarSlot extends GridSlot {
  date: string;
  state: SlotState;
  /** Only ever set for the viewer's own bookings. */
  booking: StudioBookingRow | null;
  holidayReason?: string | null;
  /** Independent per-studio states for Studio 1, Studio 2, and Studio 3. */
  studios: StudioSlotEntry[];
}

/**
 * Extract particular slot start times from a holiday row.
 * Returns null if the holiday is an all-day block.
 */
export function parseHolidaySlots(holiday: { slots?: string[] | null; reason?: string | null }): string[] | null {
  if (Array.isArray(holiday.slots) && holiday.slots.length > 0) {
    return holiday.slots;
  }
  if (holiday.reason) {
    const match = holiday.reason.match(/\[SLOTS:([^\]]+)\]/);
    if (match && match[1]) {
      const parsed = match[1].split(',').map((s) => s.trim()).filter(Boolean);
      if (parsed.length > 0) return parsed;
    }
  }
  return null;
}

/**
 * Clean reason description by stripping any [SLOTS:...] internal fallback tag.
 */
export function formatHolidayReason(reason?: string | null): string {
  if (!reason) return '';
  return reason.replace(/\[SLOTS:[^\]]+\]\s*/g, '').trim();
}

export interface CalendarDay {
  date: string;
  isBlocked?: boolean;
  holidayReason?: string | null;
  slots: CalendarSlot[];
}

/**
 * Turns the fixed grid plus whatever the caller can see into the calendar.
 *
 * Exported and pure so the derivation can be tested without a browser: given
 * the same bookings and clock, it always produces the same states.
 */
export interface OccupancyEntry {
  booking_date: string;
  start_time: string;
  end_time?: string;
  studio_name?: string | null;
}

/**
 * Turns the fixed grid plus whatever the caller can see into the calendar.
 *
 * Exported and pure so the derivation can be tested without a browser: given
 * the same bookings and clock, it always produces the same states.
 *
 * Availability is computed independently for each studio using
 * `(booking_date + overlapping time range + studioId)`.
 */
export function deriveWeek(
  days: string[],
  occupied: OccupancyEntry[],
  mine: StudioBookingRow[],
  viewerId: string | null,
  blockedDates: Set<string> | Map<string, string | null> = new Set(),
  blockedSlots: Set<string> | Map<string, string | null> = new Set(),
  studioFilter: StudioFilter = 'ALL',
): CalendarDay[] {
  // 'HH:MM:SS' comes back from postgres `time`; the grid uses 'HH:MM'.
  const key = (date: string, time: string) => `${date}|${time.slice(0, 5)}`;

  const activeMine = mine.filter((b) => b.status !== 'CANCELLED');
  const hasUnscopedOccupied = occupied.some((o) => o.studio_name === undefined);

  return days.map((date) => {
    const isDateBlocked =
      blockedDates instanceof Map ? blockedDates.has(date) : blockedDates.has(date);
    const holidayReason =
      blockedDates instanceof Map ? (blockedDates.get(date) ?? null) : null;

    const dayOccupied = occupied.filter((o) => o.booking_date === date);
    const dayMine = activeMine.filter((b) => b.booking_date === date);

    return {
      date,
      isBlocked: isDateBlocked,
      holidayReason,
      slots: buildGrid().map((slot) => {
        const k = key(date, slot.start);
        const isSlotBlocked =
          isDateBlocked ||
          (blockedSlots instanceof Map ? blockedSlots.has(k) : blockedSlots.has(k));
        const slotBlockedReason =
          holidayReason ||
          (blockedSlots instanceof Map ? (blockedSlots.get(k) ?? null) : null);

        const isPastSlot = isPast(date, slot.start);
        const isNoticeSlot = !isPastSlot && withinNoticeWindow(date, slot.start);

        const studioEntries: StudioSlotEntry[] = STUDIOS.map((studioDef) => {
          const ownBooking =
            dayMine.find(
              (b) =>
                normalizeStudioId(b.studio_name) === studioDef.id &&
                timeRangesOverlap(
                  slot.start,
                  slot.end,
                  b.start_time,
                  b.end_time || addMinutesHHMM(b.start_time, SLOT_MINUTES),
                ),
            ) ?? null;

          const isTaken = dayOccupied.some(
            (o) =>
              normalizeStudioId(o.studio_name) === studioDef.id &&
              timeRangesOverlap(
                slot.start,
                slot.end,
                o.start_time,
                o.end_time || addMinutesHHMM(o.start_time, SLOT_MINUTES),
              ),
          );

          let studioState: SlotState;
          if (isSlotBlocked) {
            studioState = 'BLOCKED';
          } else if (slot.isLunch) {
            studioState = 'LUNCH';
          } else if (ownBooking && viewerId) {
            studioState = 'MINE';
          } else if (isTaken) {
            studioState = 'BOOKED';
          } else if (isPastSlot) {
            studioState = 'PAST';
          } else if (isNoticeSlot) {
            studioState = 'NOTICE';
          } else {
            studioState = 'AVAILABLE';
          }

          if (ownBooking && viewerId && !slot.isLunch && !isSlotBlocked) {
            studioState = 'MINE';
          }

          return {
            studioId: studioDef.id,
            shortCode: studioDef.shortCode,
            name: studioDef.name,
            fullLabel: studioDef.fullLabel,
            state: studioState,
            booking: viewerId ? ownBooking : null,
          };
        });

        let state: SlotState;
        let booking: StudioBookingRow | null = null;

        if (studioFilter !== 'ALL') {
          const match = studioEntries.find((e) => e.studioId === studioFilter) ?? studioEntries[0];
          state = match.state;
          booking = match.booking;
        } else {
          const mineEntry = studioEntries.find((e) => e.state === 'MINE');
          if (isSlotBlocked) {
            state = 'BLOCKED';
          } else if (slot.isLunch) {
            state = 'LUNCH';
          } else if (mineEntry) {
            state = 'MINE';
            booking = mineEntry.booking;
          } else if (hasUnscopedOccupied && studioEntries[0].state === 'BOOKED') {
            state = 'BOOKED';
          } else if (studioEntries.some((e) => e.state === 'AVAILABLE')) {
            state = 'AVAILABLE';
          } else if (studioEntries.some((e) => e.state === 'NOTICE')) {
            state = 'NOTICE';
          } else if (studioEntries.some((e) => e.state === 'BOOKED')) {
            state = 'BOOKED';
          } else if (isPastSlot) {
            state = 'PAST';
          } else {
            state = 'AVAILABLE';
          }
        }

        return {
          ...slot,
          date,
          state,
          booking,
          holidayReason: slotBlockedReason,
          studios: studioEntries,
        };
      }),
    };
  });
}

/**
 * Detects whether a booking is for a Studio Tour rather than a recording session.
 * Studio Tours do not require or produce audio recordings.
 */
export function isStudioTourBooking(booking?: {
  notes?: string | null;
  script_approver?: string | null;
  program?: { name?: string | null; requires_audio?: boolean } | null;
} | null): boolean {
  if (!booking) return false;
  if (booking.program?.requires_audio === false) return true;
  if (booking.notes && /\[Studio Tour:/i.test(booking.notes)) return true;
  if (booking.script_approver && booking.script_approver.trim().toLowerCase() === 'studio tour') return true;
  if (booking.program?.name && booking.program.name.trim().toLowerCase().includes('tour')) return true;
  if (booking.notes && /\bStudio Tour\b/i.test(booking.notes)) return true;
  return false;
}

export function getDisplayShowName(
  programName?: string | null,
  notes?: string | null,
  episodeTitle?: string | null,
): string {
  if (episodeTitle?.trim()) return episodeTitle.trim();
  if (notes) {
    const match = notes.match(/^\[(?:Show|Other Show|Special Link|Studio Tour):\s*([^\]]+)\]/i);
    if (match) return match[1].trim();
  }
  return programName ?? 'Unknown Show';
}

export const BOOKING_NOTES_MAX_LENGTH = 1000;
export const BOOKING_SCRIPT_MAX_LENGTH = 50000;

const LEGACY_TEXT_SCRIPT_BLOCK_RE =
  /\[Submitted Script:\s*([\s\S]*?)(?:\r?\n\](?=\r?\n|$)|\]\s*$)/gi;

export function getDisplayNotes(notes?: string | null): string | null {
  if (!notes) return null;
  const cleaned = notes
    .replace(/^\[(?:Show|Other Show|Special Link|Studio Tour):\s*[^\]]+\]\r?\n?/i, '')
    .replace(LEGACY_TEXT_SCRIPT_BLOCK_RE, '')
    .replace(/\[Submitted Script File:\s*[^\]]+\]/gi, '')
    .trim();
  return cleaned || null;
}

export function extractBookingScript(
  notes?: string | null,
  submittedScript?: string | null,
): { type: 'text' | 'file'; content: string } | null {
  if (submittedScript && submittedScript.trim()) {
    const trimmed = submittedScript.trim();
    const fileTag = trimmed.match(/^\[Submitted Script File:\s*([^\]]+)\]$/i);
    if (fileTag) {
      return { type: 'file', content: fileTag[1].trim() };
    }
    return { type: 'text', content: trimmed };
  }
  if (!notes) return null;
  const fileMatch = notes.match(/\[Submitted Script File:\s*([^\]]+)\]/i);
  if (fileMatch) {
    return { type: 'file', content: fileMatch[1].trim() };
  }
  const textMatch = notes.match(/\[Submitted Script:\s*([\s\S]*?)(?:\r?\n\](?=\r?\n|$)|\]\s*$)/i);
  if (textMatch) {
    return { type: 'text', content: textMatch[1].trim() };
  }
  return null;
}

/**
 * Validates booking notes and submitted script independently so long radio
 * scripts (10,000+ characters) are never blocked or truncated by notes limits.
 */
export function validateBookingTextInputs(input: {
  notes?: string | null;
  submittedScript?: string | null;
}): string | null {
  const cleanNotes = getDisplayNotes(input.notes);
  if (cleanNotes && cleanNotes.length > BOOKING_NOTES_MAX_LENGTH) {
    return `Notes must not exceed ${BOOKING_NOTES_MAX_LENGTH.toLocaleString()} characters (currently ${cleanNotes.length.toLocaleString()}).`;
  }

  const directScript = input.submittedScript?.trim() ?? '';
  const legacyScript =
    !directScript && input.notes
      ? extractBookingScript(input.notes)?.content ?? ''
      : '';
  const scriptLength = (directScript || legacyScript).length;
  if (scriptLength > BOOKING_SCRIPT_MAX_LENGTH) {
    return `Submitted script must not exceed ${BOOKING_SCRIPT_MAX_LENGTH.toLocaleString()} characters (currently ${scriptLength.toLocaleString()}).`;
  }

  return null;
}



