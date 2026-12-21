import { supabase } from '@/lib/supabase';
import { AppError, toAppError } from '@/lib/errors';
import { unwrap } from '@/lib/query';
import { holidayService, parseHolidaySlots, formatHolidayReason } from './holidayService';
import type {
  ProfileRow,
  ScriptApproval,
  ShowLanguage,
  StudioBookingRow,
  StudioBookingRequestRow,
} from '@/types/database';
import type { LineupBooking } from '@/utils/lineup';
import {
  BOOKING_NOTES_MAX_LENGTH,
  BOOKING_SCRIPT_MAX_LENGTH,
  bookableSlots,
  deriveWeek,
  getStudioLabel,
  normalizeStudioId,
  timeRangesOverlap,
  validateBookingTextInputs,
  weekdaysFrom,
  type CalendarDay,
  type GridSlot,
  type OccupancyEntry,
  type StudioFilter,
} from '@/utils/studio';
import { stationDay } from '@/utils/datetime';
import { activityEventService } from './activityEventService';

// Re-exported so callers keep importing calendar types from the service they
// already use. The derivation itself lives in utils/studio.ts because it is
// pure grid logic with no database in it -- which is also what lets it be
// tested without pulling the Supabase client into the test project.
export {
  deriveWeek,
  type CalendarDay,
  type CalendarSlot,
  type SlotState,
} from '@/utils/studio';

/** A booking with the people attached, for lists and detail views. */
export type BookingWithPeople = StudioBookingRow & {
  rj: Pick<ProfileRow, 'id' | 'full_name' | 'email'> | null;
  editor: Pick<ProfileRow, 'id' | 'full_name'> | null;
  program: { id: string; name: string; requires_audio?: boolean } | null;
  episode: { id: string; title?: string | null; status: string; audio_file_id: string | null; final_audio_file_id: string | null } | null;
};

const BOOKING_SELECT = `
  *,
  rj:profiles!studio_bookings_rj_id_fkey (id, full_name, email),
  editor:profiles!studio_bookings_editor_id_fkey (id, full_name),
  program:programs!studio_bookings_program_id_fkey (id, name, requires_audio),
  episode:episodes!studio_bookings_episode_id_fkey (id, title, status, audio_file_id, final_audio_file_id)
`;

/**
 * A booking as the on-air lineup needs it: who is presenting, what programme it
 * is, and the recording if one has been attached. Kept separate from
 * BOOKING_SELECT so the episode join only happens where it is used.
 */
const LINEUP_SELECT = `
  id, reference, booking_date, start_time, end_time, status,
  rj:profiles!studio_bookings_rj_id_fkey (full_name),
  program:programs!studio_bookings_program_id_fkey (name),
  episode:episodes!studio_bookings_episode_id_fkey (title)
`;

export type LineupBookingRow = LineupBooking;

export interface BookingInput {
  booking_date: string;
  start_time: string;
  /** Optional explicit end time (defaults to 30 minutes after start_time) */
  end_time?: string;
  program_id: string;
  language: ShowLanguage;
  script_status: ScriptApproval;
  script_approver?: string | null;
  self_edit: boolean;
  editor_id?: string | null;
  notes?: string | null;
  /** Radio script text or attached script file reference stored independently from notes */
  submitted_script?: string | null;
  /** Admin-only. The database refuses this from anyone else. */
  override_reason?: string | null;
  /** Admin-only: book on behalf of another user */
  rj_id?: string | null;
  /** Admin-only or default studio name */
  studio_name?: string | null;
  /** Explicit administrator override flag */
  is_override?: boolean;
  /** Explicitly confirm overwriting/stacking over an existing conflict in the same studio */
  allow_conflict_override?: boolean;
}

export const bookingService = {
  /**
   * The week's occupancy.
   *
   * Per-studio occupancy comes from the anonymous-safe view `v_public_studio_occupancy`
   * (with automatic fallback to `v_public_studio_calendar`), carrying only date, time,
   * and studio identifier -- zero identity or show details.
   */
  async getWeek(
    monday: string,
    viewerId: string | null,
    studioFilter: StudioFilter = 'ALL',
  ): Promise<CalendarDay[]> {
    const days = weekdaysFrom(monday);
    const from = days[0];
    const to = days[days.length - 1];

    const fetchOccupancy = async (): Promise<OccupancyEntry[]> => {
      const res = await supabase
        .from('v_public_studio_occupancy')
        .select('booking_date, start_time, end_time, studio_name')
        .gte('booking_date', from)
        .lte('booking_date', to);

      if (!res.error) {
        return (res.data ?? []) as OccupancyEntry[];
      }

      // Fallback for older databases prior to migration 20261202000001.
      // When signed in, read real per-studio rows directly from studio_bookings
      // (bookings_select_station_members RLS allows active station members)
      // so Studio 2/3 bookings are never collapsed into Studio 1.
      if (viewerId) {
        const directRes = await supabase
          .from('studio_bookings')
          .select('booking_date, start_time, end_time, studio_name')
          .neq('status', 'CANCELLED')
          .gte('booking_date', from)
          .lte('booking_date', to);

        if (!directRes.error) {
          return (directRes.data ?? []) as OccupancyEntry[];
        }
      }

      const fallback = await unwrap(
        supabase
          .from('v_public_studio_calendar')
          .select('booking_date, start_time, end_time')
          .gte('booking_date', from)
          .lte('booking_date', to),
      );
      return fallback.map((row) => ({
        ...row,
        studio_name: 'Studio 1',
      }));
    };

    const [occupied, mineResult, holidays] = await Promise.all([
      fetchOccupancy(),
      viewerId
        ? unwrap(
            supabase
              .from('studio_bookings')
              .select('*')
              .eq('rj_id', viewerId)
              .gte('booking_date', from)
              .lte('booking_date', to),
          )
        : Promise.resolve([] as StudioBookingRow[]),
      holidayService.getHolidaysForRange(from, to).catch(() => []),
    ]);

    const blockedDates = new Map<string, string | null>();
    const blockedSlots = new Map<string, string | null>();

    for (const h of holidays) {
      const hSlots = parseHolidaySlots(h);
      for (const d of days) {
        if (d >= h.start_date && d <= h.end_date) {
          const reason = formatHolidayReason(h.reason) || null;
          if (!hSlots || hSlots.length === 0) {
            blockedDates.set(d, reason);
          } else {
            for (const s of hSlots) {
              blockedSlots.set(`${d}|${s.slice(0, 5)}`, reason);
            }
          }
        }
      }
    }

    return deriveWeek(days, occupied, mineResult, viewerId, blockedDates, blockedSlots, studioFilter);
  },

  /** Bookable rows only, for the mobile day view. */
  slotTemplate(): GridSlot[] {
    return bookableSlots();
  },

  async getMyBookings(userId: string): Promise<BookingWithPeople[]> {
    return unwrap(
      supabase
        .from('studio_bookings')
        .select(BOOKING_SELECT)
        .eq('rj_id', userId)
        .order('booking_date', { ascending: false })
        .order('start_time', { ascending: false })
        .returns<BookingWithPeople[]>(),
    );
  },

  /**
   * The confirmed sessions for one station day, for the on-air lineup.
   *
   * Every signed-in station member may read bookings (the
   * `bookings_select_station_members` policy), which is what lets the dashboard
   * name the jockey who is on air rather than only the programme.
   */
  async getBookingsForDay(day: string): Promise<LineupBooking[]> {
    return unwrap(
      supabase
        .from('studio_bookings')
        .select(LINEUP_SELECT)
        .eq('booking_date', day)
        .neq('status', 'CANCELLED')
        .order('start_time')
        .returns<LineupBooking[]>(),
    );
  },

  /**
   * All bookings for a specific date, including people, status, and cancelled entries.
   * Used for day inspection, historical calendar views, and administrative oversight.
   */
  async getBookingsForDate(date: string, includeCancelled = true): Promise<BookingWithPeople[]> {
    let query = supabase
      .from('studio_bookings')
      .select(BOOKING_SELECT)
      .eq('booking_date', date)
      .order('start_time', { ascending: true });

    if (!includeCancelled) {
      query = query.neq('status', 'CANCELLED');
    }

    return unwrap(query.returns<BookingWithPeople[]>());
  },

  /** All active bookings across a date range (for admin calendar multi-studio details). */
  async getBookingsForRange(from: string, to: string): Promise<BookingWithPeople[]> {
    return unwrap(
      supabase
        .from('studio_bookings')
        .select(BOOKING_SELECT)
        .gte('booking_date', from)
        .lte('booking_date', to)
        .neq('status', 'CANCELLED')
        .order('booking_date', { ascending: true })
        .order('start_time', { ascending: true })
        .returns<BookingWithPeople[]>(),
    );
  },

  /** Every active upcoming booking, for the admin view or scoped to RJ. Excludes CANCELLED. */
  async getUpcomingBookings(limit = 5, userId?: string): Promise<BookingWithPeople[]> {
    let query = supabase
      .from('studio_bookings')
      .select(BOOKING_SELECT)
      .neq('status', 'CANCELLED')
      .gte('booking_date', stationDay())
      .order('booking_date', { ascending: true })
      .order('start_time', { ascending: true })
      .limit(limit);

    if (userId) {
      query = query.eq('rj_id', userId);
    }

    return unwrap(query.returns<BookingWithPeople[]>());
  },

  async getAllBookings(limit = 200): Promise<BookingWithPeople[]> {
    return unwrap(
      supabase
        .from('studio_bookings')
        .select(BOOKING_SELECT)
        .order('booking_date', { ascending: false })
        .order('start_time', { ascending: false })
        .limit(limit)
        .returns<BookingWithPeople[]>(),
    );
  },

  async getBooking(id: string): Promise<BookingWithPeople> {
    return unwrap(
      supabase
        .from('studio_bookings')
        .select(BOOKING_SELECT)
        .eq('id', id)
        .single()
        .returns<BookingWithPeople>(),
    );
  },

  /** Real accounts that may be assigned as an editor. */
  async getEditors(): Promise<ProfileRow[]> {
    return unwrap(
      supabase
        .from('profiles')
        .select('*')
        .in('role', ['EDITOR', 'PRODUCER'])
        .eq('active', true)
        .order('full_name'),
    );
  },

  /** How many live bookings each editor already carries, for the picker. */
  async getEditorLoad(): Promise<Record<string, number>> {
    const rows = await unwrap(
      supabase
        .from('studio_bookings')
        .select('editor_id')
        .not('editor_id', 'is', null)
        .eq('status', 'CONFIRMED')
        .gte('booking_date', stationDay()),
    );

    const load: Record<string, number> = {};
    for (const row of rows) {
      const id = row.editor_id;
      if (id) load[id] = (load[id] ?? 0) + 1;
    }
    return load;
  },

  /**
   * Check if an active booking already exists for a specific date, time window, and studio.
   */
  async getActiveBookingForSlot(
    date: string,
    startTime: string,
    studioName = 'Studio 1',
    endTime?: string,
  ): Promise<BookingWithPeople | null> {
    const targetStudio = normalizeStudioId(studioName);
    const [h, m] = startTime.split(':').map(Number);
    const endMins = (h || 0) * 60 + (m || 0) + 30;
    const computedEnd =
      endTime ??
      `${String(Math.floor(endMins / 60)).padStart(2, '0')}:${String(endMins % 60).padStart(2, '0')}`;

    const bookings = await unwrap(
      supabase
        .from('studio_bookings')
        .select(BOOKING_SELECT)
        .eq('booking_date', date)
        .neq('status', 'CANCELLED')
        .returns<BookingWithPeople[]>(),
    );
    return (
      bookings.find(
        (b) =>
          normalizeStudioId(b.studio_name) === targetStudio &&
          timeRangesOverlap(startTime, computedEnd, b.start_time, b.end_time),
      ) ?? null
    );
  },

  /**
   * Create a booking.
   *
   * Everything that matters is decided by the database: the grid constraints,
   * the 24-hour window trigger, the editor checks, the per-studio unique index
   * and advisory-locked overlap trigger that stops double booking, and the
   * trigger that allocates the VCR reference.
   */
  async createBooking(input: BookingInput, rjId: string, createdBy: string): Promise<StudioBookingRow> {
    const isOverride = Boolean(input.is_override || input.override_reason);
    const canonicalStudio = normalizeStudioId(input.studio_name);

    if (!isOverride) {
      const holidays = await holidayService.getHolidaysForRange(input.booking_date, input.booking_date).catch(() => []);
      const blockingHoliday = holidays.find((h) => {
        const hSlots = parseHolidaySlots(h);
        if (!hSlots || hSlots.length === 0) return true;
        return hSlots.includes(input.start_time.slice(0, 5));
      });
      if (blockingHoliday) {
        throw new AppError(
          'VALIDATION',
          'Studio bookings are unavailable for this slot due to a scheduled holiday or closure.',
        );
      }
    }

    const startTime = input.start_time.length === 5 ? `${input.start_time}:00` : input.start_time;
    const endTime = (() => {
      if (input.end_time) {
        return input.end_time.length === 5 ? `${input.end_time}:00` : input.end_time;
      }
      const [h, m] = input.start_time.split(':').map(Number);
      const endMinutes = h * 60 + m + 30;
      return `${String(Math.floor(endMinutes / 60)).padStart(2, '0')}:${String(
        endMinutes % 60,
      ).padStart(2, '0')}:00`;
    })();

    // Frontend conflict check for the chosen studio + date + time overlap
    if (!input.allow_conflict_override) {
      const conflict = await this.getActiveBookingForSlot(
        input.booking_date,
        input.start_time,
        canonicalStudio,
        endTime.slice(0, 5),
      ).catch(() => null);
      if (conflict) {
        throw new AppError(
          'CONFLICT',
          `${getStudioLabel(canonicalStudio)} is already booked for this time slot (${conflict.reference}). Please select another studio or time.`,
        );
      }
    }

    const textValidationError = validateBookingTextInputs({
      notes: input.notes,
      submittedScript: input.submitted_script,
    });
    if (textValidationError) {
      throw new AppError('VALIDATION', textValidationError);
    }

    const safeNotes = input.notes?.trim() || null;
    const safeScript = input.submitted_script?.trim() || null;
    const legacyScriptTag = safeScript
      ? /^\[Submitted Script File:/i.test(safeScript)
        ? safeScript
        : `[Submitted Script:\n${safeScript}\n]`
      : null;
    const legacyCombinedNotes = legacyScriptTag
      ? safeNotes
        ? `${safeNotes}\n\n${legacyScriptTag}`
        : legacyScriptTag
      : safeNotes;

    const effectiveRjId = input.rj_id || rjId;
    const effectiveOrigin = isOverride ? 'ADMIN_OVERRIDE' : 'RJ';
    const effectiveOverrideReason = isOverride
      ? (input.override_reason?.trim() || 'Administrator booking override')
      : null;

    let data: StudioBookingRow | null = null;
    let error: { code?: string; message?: string } | null = null;

    // Prefer atomic RPC create_studio_booking (prevents concurrent admin/RJ race conditions)
    let rpcRes = await (supabase as any).rpc('create_studio_booking', {
      p_rj_id: effectiveRjId,
      p_booking_date: input.booking_date,
      p_start_time: startTime,
      p_end_time: endTime,
      p_program_id: input.program_id,
      p_language: input.language,
      p_script_status: input.script_status,
      p_script_approver: input.script_approver?.trim() || null,
      p_self_edit: input.self_edit,
      p_editor_id: input.self_edit ? null : (input.editor_id || null),
      p_notes: safeNotes,
      p_origin: effectiveOrigin,
      p_override_reason: effectiveOverrideReason,
      p_studio_name: input.studio_name?.trim() || canonicalStudio,
      p_allow_conflict_override: Boolean(input.allow_conflict_override),
      p_submitted_script: safeScript,
    });

    // Compatibility retry if DB still has the 15-parameter RPC before migration 20261217000001
    if (
      rpcRes.error &&
      (rpcRes.error.code === '42883' ||
        rpcRes.error.code === 'PGRST202' ||
        /p_submitted_script|could not find the function/i.test(rpcRes.error.message || ''))
    ) {
      rpcRes = await (supabase as any).rpc('create_studio_booking', {
        p_rj_id: effectiveRjId,
        p_booking_date: input.booking_date,
        p_start_time: startTime,
        p_end_time: endTime,
        p_program_id: input.program_id,
        p_language: input.language,
        p_script_status: input.script_status,
        p_script_approver: input.script_approver?.trim() || null,
        p_self_edit: input.self_edit,
        p_editor_id: input.self_edit ? null : (input.editor_id || null),
        p_notes: legacyCombinedNotes,
        p_origin: effectiveOrigin,
        p_override_reason: effectiveOverrideReason,
        p_studio_name: input.studio_name?.trim() || canonicalStudio,
        p_allow_conflict_override: Boolean(input.allow_conflict_override),
      });
    }

    const isMissingRpc =
      rpcRes.error &&
      (rpcRes.error.code === '42883' ||
        rpcRes.error.code === 'PGRST202' ||
        /could not find the function|does not exist/i.test(rpcRes.error.message || ''));

    if (!isMissingRpc) {
      data = rpcRes.data as StudioBookingRow | null;
      error = rpcRes.error;
    } else {
      const payload: Record<string, unknown> = {
        rj_id: effectiveRjId,
        booking_date: input.booking_date,
        start_time: startTime,
        end_time: endTime,
        program_id: input.program_id,
        language: input.language,
        script_status: input.script_status,
        script_approver: input.script_approver?.trim() || null,
        self_edit: input.self_edit,
        editor_id: input.self_edit ? null : (input.editor_id || null),
        notes: safeNotes,
        submitted_script: safeScript,
        origin: effectiveOrigin,
        override_reason: effectiveOverrideReason,
        studio_name: input.studio_name?.trim() || canonicalStudio,
        created_by: createdBy,
      };

      const ins = await supabase
        .from('studio_bookings')
        .insert(payload as any)
        .select('*')
        .single();
      data = ins.data as StudioBookingRow | null;
      error = ins.error;

      // Fallback if submitted_script column is missing on an older schema
      if (error && (error.code === '42703' || /submitted_script/i.test(error.message ?? '')) && 'submitted_script' in payload) {
        delete payload.submitted_script;
        payload.notes = legacyCombinedNotes;
        const retryScript = await supabase
          .from('studio_bookings')
          .insert(payload as any)
          .select('*')
          .single();
        data = retryScript.data as StudioBookingRow | null;
        error = retryScript.error;
      }

      // If studio_name column is not present on an older database schema:
      // only retry without studio_name for Studio 1; never silently remap Studio 2/3 into Studio 1.
      if (error && (error.code === '42703' || /studio_name/i.test(error.message ?? '')) && 'studio_name' in payload) {
        if (canonicalStudio !== 'Studio 1') {
          throw new AppError(
            'VALIDATION',
            `Multi-studio bookings (${getStudioLabel(canonicalStudio)}) require the multi-studio database migration to be applied.`,
            error,
          );
        }
        delete payload.studio_name;
        const retry = await supabase
          .from('studio_bookings')
          .insert(payload as any)
          .select('*')
          .single();
        data = retry.data as StudioBookingRow | null;
        error = retry.error;
      }
    }

    if (error) {
      console.error('[bookingService.createBooking] insert error:', error);
      throw translateBookingError(error);
    }
    if (!data) {
      throw new AppError('UNKNOWN', 'The booking could not be created. Please try again.');
    }
    const booking = data as StudioBookingRow;
    try {
      activityEventService.recordActivity('STUDIO_BOOKED', rjId || createdBy, {
        reference: booking.reference,
        details: `${getStudioLabel(booking.studio_name)} • ${booking.booking_date}`,
      });
    } catch {
      // Non-blocking activity recording
    }
    return booking;
  },

  /**
   * Cancel a booking.
   *
   * RLS decides whether the caller may touch the row at all, and the guard
   * trigger from migration 12 decides whether it is still cancellable. A write
   * that RLS filters out returns no rows, which is why the empty result is
   * treated as a refusal rather than a success.
   */
  async cancelBooking(id: string, reason?: string): Promise<StudioBookingRow> {
    const patch: Partial<StudioBookingRow> = { status: 'CANCELLED' };
    if (reason?.trim()) {
      // We must append to existing notes if any
      const { data: existing } = await supabase.from('studio_bookings').select('notes').eq('id', id).single();
      const currentNotes = existing?.notes || '';
      patch.notes = currentNotes ? `${currentNotes}\n\nCancellation Reason: ${reason.trim()}` : `Cancellation Reason: ${reason.trim()}`;
    }

    const { data, error } = await supabase
      .from('studio_bookings')
      .update(patch)
      .eq('id', id)
      .select('*');

    if (error) throw translateBookingError(error);
    if (!data || data.length === 0) {
      throw new AppError(
        'PERMISSION',
        'This booking cannot be cancelled from here. It may have already started, or belong to someone else.',
      );
    }
    return data[0];
  },

  async reapproveBooking(id: string): Promise<StudioBookingRow> {
    const patch: Partial<StudioBookingRow> = { status: 'CONFIRMED' };
    
    const { data, error } = await supabase
      .from('studio_bookings')
      .update(patch)
      .eq('id', id)
      .select('*');

    if (error) throw translateBookingError(error);
    if (!data || data.length === 0) {
      throw new AppError('PERMISSION', 'Could not reapprove this booking.');
    }
    return data[0];
  },

  async permanentlyDeleteBooking(id: string): Promise<void> {
    const { error } = await supabase
      .from('studio_bookings')
      .delete()
      .eq('id', id)
      .eq('status', 'CANCELLED');

    if (error) throw translateBookingError(error);
  },

  async permanentlyDeleteRequest(id: string): Promise<void> {
    const { error } = await supabase
      .from('studio_booking_requests')
      .delete()
      .eq('id', id);

    if (error) throw translateBookingError(error);
  },

  /**
   * Tie a recording to the session it came from (RJ -> show -> booking -> audio).
   *
   * The RLS update policy only lets an RJ touch their own CONFIRMED booking, so
   * once an administrator has settled a session as COMPLETED or NO_SHOW the
   * link has to be made by staff. The recording itself is never blocked by
   * this -- the episode exists either way.
   */
  async linkEpisode(bookingId: string, episodeId: string): Promise<StudioBookingRow> {
    const { data, error } = await supabase
      .from('studio_bookings')
      .update({ episode_id: episodeId })
      .eq('id', bookingId)
      .select('*');

    if (error) throw translateBookingError(error);
    if (!data || data.length === 0) {
      throw new AppError(
        'PERMISSION',
        'The recording was saved, but it could not be linked to this booking. Ask an administrator to attach it.',
      );
    }
    return data[0];
  },

  /** Admin: reassign the editor on an existing booking. */
  async assignEditor(id: string, editorId: string | null): Promise<StudioBookingRow> {
    const { data, error } = await supabase
      .from('studio_bookings')
      .update({ editor_id: editorId, self_edit: editorId === null })
      .eq('id', id)
      .select('*');

    if (error) throw translateBookingError(error);
    if (!data || data.length === 0) {
      throw new AppError('PERMISSION', 'You do not have permission to change this booking.');
    }
    return data[0];
  },

  /** 
   * Update an existing booking's editable details (notes, editor, studio, script status, etc.).
   */
  async updateBooking(
    id: string,
    updates: Partial<BookingInput> & { status?: StudioBookingRow['status'] },
  ): Promise<StudioBookingRow> {
    const textValidationError = validateBookingTextInputs({
      notes: updates.notes,
      submittedScript: updates.submitted_script,
    });
    if (textValidationError) {
      throw new AppError('VALIDATION', textValidationError);
    }

    const patch: Record<string, unknown> = {};
    if (updates.notes !== undefined) patch.notes = updates.notes?.trim() || null;
    if (updates.submitted_script !== undefined) patch.submitted_script = updates.submitted_script?.trim() || null;
    if (updates.self_edit !== undefined) patch.self_edit = updates.self_edit;
    if (updates.editor_id !== undefined) patch.editor_id = updates.self_edit ? null : (updates.editor_id || null);
    if (updates.language !== undefined) patch.language = updates.language;
    if (updates.script_status !== undefined) patch.script_status = updates.script_status;
    if (updates.script_approver !== undefined) patch.script_approver = updates.script_approver?.trim() || null;
    if (updates.studio_name !== undefined) patch.studio_name = normalizeStudioId(updates.studio_name);
    if (updates.status !== undefined) patch.status = updates.status;

    const { data, error } = await supabase
      .from('studio_bookings')
      .update(patch as any)
      .eq('id', id)
      .select('*');

    if (error) throw translateBookingError(error);
    if (!data || data.length === 0) {
      throw new AppError('PERMISSION', 'You do not have permission to update this booking.');
    }
    return data[0];
  },

  async createRequest(input: BookingInput, userId: string): Promise<StudioBookingRequestRow> {
    const textValidationError = validateBookingTextInputs({
      notes: input.notes,
      submittedScript: input.submitted_script,
    });
    if (textValidationError) {
      throw new AppError('VALIDATION', textValidationError);
    }

    const startTime = `${input.start_time.slice(0, 5)}:00`;
    const [h, m] = input.start_time.split(':').map(Number);
    const endMinutes = h * 60 + m + 30;
    const endTime = `${String(Math.floor(endMinutes / 60)).padStart(2, '0')}:${String(endMinutes % 60).padStart(2, '0')}:00`;
    const canonicalStudio = normalizeStudioId(input.studio_name);
    const safeNotes = input.notes?.trim() || null;
    const safeScript = input.submitted_script?.trim() || null;
    const legacyScriptTag = safeScript
      ? /^\[Submitted Script File:/i.test(safeScript)
        ? safeScript
        : `[Submitted Script:\n${safeScript}\n]`
      : null;
    const legacyCombinedNotes = legacyScriptTag
      ? safeNotes
        ? `${safeNotes}\n\n${legacyScriptTag}`
        : legacyScriptTag
      : safeNotes;

    const payload: Record<string, unknown> = {
      user_id: userId,
      booking_date: input.booking_date,
      start_time: startTime,
      end_time: endTime,
      program_id: input.program_id,
      language: input.language,
      script_status: input.script_status,
      script_approver: input.script_approver?.trim() || null,
      self_edit: input.self_edit,
      editor_id: input.self_edit ? null : (input.editor_id || null),
      notes: safeNotes,
      submitted_script: safeScript,
      studio_name: canonicalStudio,
      status: 'PENDING',
    };

    let { data, error } = await supabase
      .from('studio_booking_requests')
      .insert(payload as any)
      .select()
      .single();

    if (error && (error.code === '42703' || /submitted_script/i.test(error.message ?? '')) && 'submitted_script' in payload) {
      delete payload.submitted_script;
      payload.notes = legacyCombinedNotes;
      const retryScript = await supabase
        .from('studio_booking_requests')
        .insert(payload as any)
        .select()
        .single();
      data = retryScript.data;
      error = retryScript.error;
    }

    if (error && (error.code === '42703' || /studio_name/i.test(error.message ?? '')) && 'studio_name' in payload) {
      delete payload.studio_name;
      const retry = await supabase
        .from('studio_booking_requests')
        .insert(payload as any)
        .select()
        .single();
      data = retry.data;
      error = retry.error;
    }

    if (error) {
      if (error.code === '23505') {
        throw new AppError('CONFLICT', `You already have a pending request for ${getStudioLabel(canonicalStudio)} at this slot.`);
      }
      throw translateBookingError(error);
    }
    if (!data) {
      throw new AppError('UNKNOWN', 'Booking request could not be created.');
    }

    try {
      activityEventService.recordActivity('STUDIO_BOOKED', userId, {
        reference: data.id,
        details: data.booking_date,
      });
    } catch {
      // Non-blocking activity recording
    }

    return data;
  },

  async getUserRequests(userId: string): Promise<StudioBookingRequestRow[]> {
    const { data, error } = await supabase
      .from('studio_booking_requests')
      .select(`*, program:programs!studio_booking_requests_program_id_fkey (id, name)`)
      .eq('user_id', userId)
      .order('booking_date', { ascending: false })
      .order('start_time', { ascending: false });
    
    if (error) throw translateBookingError(error);
    return data;
  },

  async getPendingRequests(): Promise<(StudioBookingRequestRow & { user: { full_name: string }, program: { name: string } })[]> {
    const { data, error } = await supabase
      .from('studio_booking_requests')
      .select(`
        *,
        user:profiles!studio_booking_requests_user_id_fkey (full_name),
        program:programs!studio_booking_requests_program_id_fkey (name)
      `)
      .eq('status', 'PENDING')
      .order('created_at', { ascending: true });
      
    if (error) throw translateBookingError(error);
    return data as any;
  },

  async approveRequest(requestId: string, adminId: string): Promise<void> {
    // 1. Try atomic database RPC function first
    try {
      const { data: rpcData, error: rpcError } = await (supabase as any).rpc('approve_booking_request', {
        p_request_id: requestId,
      });

      if (!rpcError && rpcData) {
        return;
      }

      if (rpcError) {
        const isMissingRpc =
          rpcError.code === '42883' ||
          rpcError.code === 'PGRST202' ||
          /could not find the function|does not exist/i.test(rpcError.message || '');
        if (!isMissingRpc) {
          console.error('[bookingService.approveRequest] RPC error:', rpcError);
          throw translateBookingError(rpcError);
        }
      }
    } catch (err: unknown) {
      if (err instanceof AppError) throw err;
      // Continue to client-side fallback if RPC failed due to missing function
      const isPostgrest = typeof err === 'object' && err !== null && 'code' in err;
      if (isPostgrest) {
        const code = (err as { code: string }).code;
        if (code !== '42883' && code !== 'PGRST202') {
          throw translateBookingError(err);
        }
      }
    }

    // 2. Fallback to client-side mutation if RPC function is not yet deployed
    const { data: request, error: reqError } = await supabase
      .from('studio_booking_requests')
      .select('*')
      .eq('id', requestId)
      .single();
      
    if (reqError || !request) {
      console.error('[bookingService.approveRequest] request fetch error:', reqError);
      throw new AppError('NOT_FOUND', 'Booking request not found.');
    }
    if (request.status !== 'PENDING') throw new AppError('VALIDATION', 'Request is no longer pending.');

    // Attempt to book it directly. If someone else took it, this will safely throw CONFLICT.
    await this.createBooking(
      {
        booking_date: request.booking_date,
        start_time: request.start_time.slice(0, 5), // 'HH:mm'
        program_id: request.program_id,
        language: request.language,
        script_status: request.script_status,
        script_approver: request.script_approver,
        self_edit: request.self_edit,
        editor_id: request.editor_id,
        notes: request.notes,
        submitted_script: request.submitted_script ?? null,
        studio_name: request.studio_name ?? 'Studio 1',
        override_reason: 'Approved same-day request',
      },
      request.user_id,
      adminId
    );

    // If successful, update the request status.
    const { error: updateError } = await supabase
      .from('studio_booking_requests')
      .update({
        status: 'APPROVED',
        reviewed_by: adminId,
        reviewed_at: new Date().toISOString()
      })
      .eq('id', requestId);

    if (updateError) {
      console.error('[bookingService.approveRequest] request update error:', updateError);
      throw translateBookingError(updateError);
    }
  },

  async rejectRequest(requestId: string, adminId: string, reason: string | null): Promise<void> {
    const { error } = await supabase
      .from('studio_booking_requests')
      .update({
        status: 'REJECTED',
        rejection_reason: reason,
        reviewed_by: adminId,
        reviewed_at: new Date().toISOString()
      })
      .eq('id', requestId);

    if (error) throw translateBookingError(error);
  },

  async cancelRequest(requestId: string, userId: string): Promise<void> {
    const { error } = await supabase
      .from('studio_booking_requests')
      .update({ status: 'CANCELLED' })
      .eq('id', requestId)
      .eq('user_id', userId)
      .eq('status', 'PENDING');

    if (error) throw translateBookingError(error);
  },
};

/**
 * Turn a database refusal into something a person can act on.
 *
 * Each branch matches a specific constraint or trigger from migrations 11 and
 * 12. Anything unrecognised falls through to the generic translator rather than
 * leaking SQL.
 */
function translateBookingError(error: unknown): AppError {
  const message =
    typeof error === 'object' && error !== null && 'message' in error
      ? String((error as { message: unknown }).message)
      : '';

  const rules: [RegExp, string][] = [
    [
      /studio_bookings_slot_key|duplicate key/i,
      'This studio slot was just taken by someone else. Please pick another time.',
    ],
    [
      /bookings_weekday_only/i,
      'The studio is closed at weekends. Please choose a weekday.',
    ],
    [
      /bookings_operating_hours/i,
      'The studio is open from 9:00 AM to 8:00 PM.',
    ],
    [/bookings_not_lunch/i, 'The studio is closed for lunch between 1:00 PM and 2:00 PM.'],
    [/bookings_on_grid|bookings_half_hour/i, 'Bookings run in 30-minute slots starting on the half hour.'],
    [
      /bookings_override_needs_reason/i,
      'An override booking needs a short reason.',
    ],
    [/edit it myself/i, 'Choose "I will edit it myself" instead of assigning yourself as editor.'],
    [/not an editor|editor account is not active/i, 'That person is not available as an editor.'],
    [/24 hours in advance/i, 'Studio bookings must be made at least 24 hours in advance.'],
    [
      /Only an administrator.*override|Only an administrator or producer/i,
      'Only administrators and producers can book inside the 24-hour window or create overrides.',
    ],
    [/already started/i, 'This booking has already started and can no longer be cancelled here.'],
    [
      /holiday or scheduled closure|studio_bookings_holiday_check|studio_booking_requests_holiday_check/i,
      'Studio bookings are unavailable on this date due to a holiday or scheduled closure.',
    ],
    [
      /studio_bookings_script_check|studio_booking_requests_script_check/i,
      `Submitted script must not exceed ${BOOKING_SCRIPT_MAX_LENGTH.toLocaleString()} characters.`,
    ],
    [
      /studio_bookings_notes_check|studio_booking_requests_notes_check|notes.*check/i,
      `Notes must not exceed ${BOOKING_NOTES_MAX_LENGTH.toLocaleString()} characters.`,
    ],
    [
      /row-level security/i,
      'You do not have permission to create or change this booking.',
    ],
    [
      /request is no longer pending/i,
      'This booking request has already been reviewed or cancelled.',
    ],
    [
      /booking request not found/i,
      'The booking request was not found.',
    ],
    [
      /Only administrators and producers can approve/i,
      'Only administrators and producers can approve booking requests.',
    ],
    [
      /violates foreign key constraint/i,
      'A referenced account or program could not be found.',
    ],
    [
      /violates not-null constraint/i,
      'A required booking detail is missing.',
    ],
  ];

  const code = typeof error === 'object' && error !== null && 'code' in error
    ? String((error as { code: unknown }).code)
    : '';

  if (code === '23505' || code === '23P01') {
    return new AppError('CONFLICT', 'This studio slot was just taken by someone else. Please pick another time.', error);
  }

  for (const [pattern, text] of rules) {
    if (pattern.test(message)) {
      const kind =
        /slot_key|duplicate key/i.test(message) ? 'CONFLICT'
        : /row-level security|administrator|already started/i.test(message) ? 'PERMISSION'
        : 'VALIDATION';
      return new AppError(kind, text, error);
    }
  }

  return toAppError(error);
}
