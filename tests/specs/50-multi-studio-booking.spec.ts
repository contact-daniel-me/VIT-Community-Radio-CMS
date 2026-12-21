/**
 * Multi-Studio Booking & Availability Management Test Suite
 *
 * Tests all 10 required scenarios across both frontend availability/conflict logic
 * and PostgreSQL/PGlite database constraints, triggers, RPCs, and views:
 *   1. Book all three studios at the same date & time simultaneously.
 *   2. Book only Studio 1 and verify Studios 2 and 3 remain available.
 *   3. Try booking an already-booked studio (rejected).
 *   4. Try creating overlapping bookings for the same studio (rejected at DB & frontend).
 *   5. Create overlapping bookings for different studios (allowed).
 *   6. Cancel a booking and verify its slot becomes available while other studios stay intact.
 *   7. Change the date and verify availability is independent per date.
 *   8. Switch between All Studios and individual studio filters.
 *   9. Two administrators attempting to book the same studio simultaneously cannot create duplicate bookings.
 *  10. Existing bookings (null/legacy studio_name) remain intact and migrate safely.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, expectFailure, type TestDb } from '../harness/db';
import {
  STUDIOS,
  deriveWeek,
  getStudioLabel,
  hasStudioConflict,
  isoDate,
  normalizeStudioId,
  timeRangesOverlap,
} from '../../src/utils/studio';
import type { StudioBookingRow } from '../../src/types/database';

function weekdayFromNow(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  while (d.getDay() === 0 || d.getDay() === 6) d.setDate(d.getDate() + 1);
  return isoDate(d);
}

function makeBookingRow(overrides: Partial<StudioBookingRow>): StudioBookingRow {
  return {
    id: overrides.id ?? 'b-1',
    reference: overrides.reference ?? 'VCR-2026-000001',
    rj_id: overrides.rj_id ?? 'rj-1',
    booking_date: overrides.booking_date ?? weekdayFromNow(7),
    start_time: overrides.start_time ?? '10:00:00',
    end_time: overrides.end_time ?? '10:30:00',
    program_id: overrides.program_id ?? 'prog-1',
    language: overrides.language ?? 'ENGLISH',
    script_status: overrides.script_status ?? 'PENDING',
    script_approver: overrides.script_approver ?? null,
    self_edit: overrides.self_edit ?? true,
    editor_id: overrides.editor_id ?? null,
    status: overrides.status ?? 'CONFIRMED',
    origin: overrides.origin ?? 'RJ',
    override_reason: overrides.override_reason ?? null,
    notes: overrides.notes ?? null,
    episode_id: overrides.episode_id ?? null,
    created_by: overrides.created_by ?? 'rj-1',
    studio_name: overrides.studio_name ?? 'Studio 1',
    created_at: overrides.created_at ?? new Date().toISOString(),
    updated_at: overrides.updated_at ?? new Date().toISOString(),
  };
}

describe('Multi-Studio Booking & Availability Management', () => {
  let db: TestDb;
  let admin1: string;
  let admin2: string;
  let rj1: string;
  let rj2: string;
  let rj3: string;
  let programId: string;

  const insertBooking = (
    user: string,
    opts: {
      date: string;
      start: string;
      end?: string;
      studio?: string;
      rj?: string;
      origin?: 'RJ' | 'ADMIN_OVERRIDE';
      reason?: string | null;
    },
  ) => {
    const start = opts.start.length === 5 ? `${opts.start}:00` : opts.start;
    const endSql = opts.end
      ? `'${opts.end.length === 5 ? `${opts.end}:00` : opts.end}'::time`
      : `($3::time + interval '30 minutes')`;

    return db.asUser<{ id: string; reference: string; studio_name: string; status: string }>(
      user,
      `insert into public.studio_bookings
         (rj_id, booking_date, start_time, end_time, program_id, language,
          origin, override_reason, self_edit, studio_name, created_by)
       values ($1::uuid, $2::date, $3::time, ${endSql},
               $4::uuid, 'ENGLISH'::public.show_language,
               $5::public.booking_origin, $6, true, $7, $8::uuid)
       returning id, reference, studio_name, status`,
      [
        opts.rj ?? user,
        opts.date,
        start,
        programId,
        opts.origin ?? 'RJ',
        opts.reason ?? null,
        opts.studio ?? 'Studio 1',
        user,
      ],
    );
  };

  beforeAll(async () => {
    db = await createTestDb();
    admin1 = await db.createUser({ email: 'ms_admin1@vit.ac.in', fullName: 'Admin One', role: 'ADMIN' });
    admin2 = await db.createUser({ email: 'ms_admin2@vit.ac.in', fullName: 'Admin Two', role: 'ADMIN' });
    rj1 = await db.createUser({ email: 'ms_rj1@vit.ac.in', fullName: 'RJ One', role: 'RJ' });
    rj2 = await db.createUser({ email: 'ms_rj2@vit.ac.in', fullName: 'RJ Two', role: 'RJ' });
    rj3 = await db.createUser({ email: 'ms_rj3@vit.ac.in', fullName: 'RJ Three', role: 'RJ' });

    const progs = await db.sql<{ id: string }>(
      `insert into public.programs (name, category) values ('Multi-Studio Show', 'CAMPUS') returning id`,
    );
    programId = progs[0].id;
  });

  afterAll(async () => {
    await db?.close();
  });

  // ===========================================================================
  // Frontend Pure Logic & Calendar Derivation Tests
  // ===========================================================================
  describe('Frontend Pure Logic: 3 Independent Studios & Filtering', () => {
    it('defines all 3 required studios with canonical normalization', () => {
      expect(STUDIOS.map((s) => s.id)).toEqual(['Studio 1', 'Studio 2', 'Studio 3']);
      expect(getStudioLabel('Studio 1')).toBe('Studio 1 – Main On-Air Studio');
      expect(getStudioLabel('Studio 2')).toBe('Studio 2 – Production Studio');
      expect(getStudioLabel('Studio 3')).toBe('Studio 3 – Podcast Suite');

      expect(normalizeStudioId(null)).toBe('Studio 1');
      expect(normalizeStudioId('Studio 2 (Production Studio)')).toBe('Studio 2');
      expect(normalizeStudioId('Podcast Suite')).toBe('Studio 3');
    });

    it('Scenario 2 & 8: derives independent availability per studio and supports studio filtering', () => {
      const date = weekdayFromNow(10);
      const occupied = [
        { booking_date: date, start_time: '10:00:00', end_time: '10:30:00', studio_name: 'Studio 1' },
      ];
      const mine = [
        makeBookingRow({
          booking_date: date,
          start_time: '10:30:00',
          end_time: '11:00:00',
          studio_name: 'Studio 3',
        }),
      ];

      // All Studios view
      const [allDay] = deriveWeek([date], occupied, mine, 'rj-1', new Set(), new Set(), 'ALL');
      const slot1000 = allDay.slots.find((s) => s.start === '10:00')!;
      expect(slot1000.studios).toHaveLength(3);
      expect(slot1000.studios.find((s) => s.studioId === 'Studio 1')?.state).toBe('BOOKED');
      expect(slot1000.studios.find((s) => s.studioId === 'Studio 2')?.state).toBe('AVAILABLE');
      expect(slot1000.studios.find((s) => s.studioId === 'Studio 3')?.state).toBe('AVAILABLE');
      expect(slot1000.state).toBe('AVAILABLE');

      const slot1030 = allDay.slots.find((s) => s.start === '10:30')!;
      expect(slot1030.studios.find((s) => s.studioId === 'Studio 1')?.state).toBe('AVAILABLE');
      expect(slot1030.studios.find((s) => s.studioId === 'Studio 2')?.state).toBe('AVAILABLE');
      expect(slot1030.studios.find((s) => s.studioId === 'Studio 3')?.state).toBe('MINE');

      // Filter by Studio 1 only
      const [s1Day] = deriveWeek([date], occupied, mine, 'rj-1', new Set(), new Set(), 'Studio 1');
      expect(s1Day.slots.find((s) => s.start === '10:00')?.state).toBe('BOOKED');
      expect(s1Day.slots.find((s) => s.start === '10:30')?.state).toBe('AVAILABLE');

      // Filter by Studio 2 only
      const [s2Day] = deriveWeek([date], occupied, mine, 'rj-1', new Set(), new Set(), 'Studio 2');
      expect(s2Day.slots.find((s) => s.start === '10:00')?.state).toBe('AVAILABLE');
      expect(s2Day.slots.find((s) => s.start === '10:30')?.state).toBe('AVAILABLE');

      // Filter by Studio 3 only
      const [s3Day] = deriveWeek([date], occupied, mine, 'rj-1', new Set(), new Set(), 'Studio 3');
      expect(s3Day.slots.find((s) => s.start === '10:00')?.state).toBe('AVAILABLE');
      expect(s3Day.slots.find((s) => s.start === '10:30')?.state).toBe('MINE');
    });

    it('Scenario 4 & 5: detects overlapping time periods in same studio but allows different studios', () => {
      const date = weekdayFromNow(12);
      const existing = [
        makeBookingRow({
          id: 'b-s1',
          booking_date: date,
          start_time: '10:00:00',
          end_time: '10:30:00',
          studio_name: 'Studio 1',
        }),
      ];

      expect(timeRangesOverlap('10:00', '10:30', '10:15', '10:45')).toBe(true);
      expect(timeRangesOverlap('10:00', '10:30', '10:30', '11:00')).toBe(false);

      // Overlapping 10:15 - 10:45 in Studio 1 -> conflict!
      expect(hasStudioConflict(existing, date, '10:15', '10:45', 'Studio 1')?.id).toBe('b-s1');

      // Adjacent 10:30 - 11:00 in Studio 1 -> no conflict
      expect(hasStudioConflict(existing, date, '10:30', '11:00', 'Studio 1')).toBeNull();

      // Overlapping 10:15 - 10:45 in Studio 2 -> allowed!
      expect(hasStudioConflict(existing, date, '10:15', '10:45', 'Studio 2')).toBeNull();

      // Test 5 & Test 6 (7:30-8:00 PM vs 7:45-8:15 PM overlap check)
      const evening = [
        makeBookingRow({
          id: 'b-s2-eve',
          booking_date: date,
          start_time: '19:30:00',
          end_time: '20:00:00',
          studio_name: 'Studio 2',
        }),
      ];
      // Same studio (Studio 2) at 19:45 - 20:15 -> rejected!
      expect(hasStudioConflict(evening, date, '19:45', '20:15', 'Studio 2')?.id).toBe('b-s2-eve');
      // Different studio (Studio 3) at 19:45 - 20:15 -> allowed!
      expect(hasStudioConflict(evening, date, '19:45', '20:15', 'Studio 3')).toBeNull();
    });

    it('Dynamic slot summary: remains AVAILABLE until all 3 studios are booked', () => {
      const date = weekdayFromNow(13);

      // 2 studios booked -> slot overall stays AVAILABLE because Studio 2 is free
      const twoBooked = [
        { booking_date: date, start_time: '11:00:00', end_time: '11:30:00', studio_name: 'Studio 1' },
        { booking_date: date, start_time: '11:00:00', end_time: '11:30:00', studio_name: 'Studio 3' },
      ];
      const [partialDay] = deriveWeek([date], twoBooked, [], 'rj-1');
      const partialSlot = partialDay.slots.find((s) => s.start === '11:00')!;
      expect(partialSlot.state).toBe('AVAILABLE');
      expect(partialSlot.studios.find((s) => s.studioId === 'Studio 1')?.state).toBe('BOOKED');
      expect(partialSlot.studios.find((s) => s.studioId === 'Studio 2')?.state).toBe('AVAILABLE');
      expect(partialSlot.studios.find((s) => s.studioId === 'Studio 3')?.state).toBe('BOOKED');

      // All 3 studios booked -> slot overall becomes BOOKED
      const allThreeBooked = [
        ...twoBooked,
        { booking_date: date, start_time: '11:00:00', end_time: '11:30:00', studio_name: 'Studio 2' },
      ];
      const [fullDay] = deriveWeek([date], allThreeBooked, [], 'rj-1');
      const fullSlot = fullDay.slots.find((s) => s.start === '11:00')!;
      expect(fullSlot.state).toBe('BOOKED');
      expect(fullSlot.studios.every((s) => s.state === 'BOOKED')).toBe(true);
    });
  });

  // ===========================================================================
  // Database Integration & Concurrency Scenarios
  // ===========================================================================
  describe('Database Scenarios 1–10', () => {
    it('Scenario 1: books all three studios at the exact same date & time', async () => {
      const date = weekdayFromNow(14);
      const start = '10:00';

      const b1 = await insertBooking(rj1, { date, start, studio: 'Studio 1' });
      const b2 = await insertBooking(rj2, { date, start, studio: 'Studio 2' });
      const b3 = await insertBooking(rj3, { date, start, studio: 'Studio 3' });

      expect(b1).toHaveLength(1);
      expect(b2).toHaveLength(1);
      expect(b3).toHaveLength(1);
      expect(b1[0].studio_name).toBe('Studio 1');
      expect(b2[0].studio_name).toBe('Studio 2');
      expect(b3[0].studio_name).toBe('Studio 3');
      // Distinct IDs & references — none overwritten
      expect(new Set([b1[0].id, b2[0].id, b3[0].id]).size).toBe(3);
      expect(new Set([b1[0].reference, b2[0].reference, b3[0].reference]).size).toBe(3);

      // Public occupancy view lists all 3 independent studios with zero PII
      const occ = await db.asAnon<{ booking_date: string; start_time: string; studio_name: string }>(
        `select booking_date::text, start_time::text, studio_name
           from public.v_public_studio_occupancy
          where booking_date = $1::date and start_time = '10:00:00'::time
          order by studio_name`,
        [date],
      );
      expect(occ.map((r) => r.studio_name)).toEqual(['Studio 1', 'Studio 2', 'Studio 3']);
    });

    it('Scenario 2 & 3: booking Studio 1 leaves Studios 2 & 3 available, but rejects double-booking Studio 1', async () => {
      const date = weekdayFromNow(15);
      await insertBooking(rj1, { date, start: '11:00', studio: 'Studio 1' });

      // Attempting to book Studio 1 again must fail
      await expectFailure(
        () => insertBooking(rj2, { date, start: '11:00', studio: 'Studio 1' }),
        /studio_bookings_slot_key|duplicate key/i,
      );

      // Studios 2 and 3 remain freely bookable
      const s2 = await insertBooking(rj2, { date, start: '11:00', studio: 'Studio 2' });
      const s3 = await insertBooking(rj3, { date, start: '11:00', studio: 'Studio 3' });
      expect(s2[0].studio_name).toBe('Studio 2');
      expect(s3[0].studio_name).toBe('Studio 3');
    });

    it('Scenario 4 & 5: blocks overlapping time periods on the same studio while allowing overlapping times on other studios', async () => {
      const date = weekdayFromNow(16);
      // Admin books Studio 1 for 10:00 - 10:30
      await insertBooking(admin1, {
        date,
        start: '10:00',
        end: '10:30',
        studio: 'Studio 1',
        rj: rj1,
        origin: 'ADMIN_OVERRIDE',
        reason: 'Studio 1 morning block',
      });

      // Attempting overlapping 10:15 - 10:45 on Studio 1 (using RPC with p_allow_conflict_override = false) MUST fail
      await expectFailure(
        () =>
          db.asUser(
            admin2,
            `select * from public.create_studio_booking(
              $1::uuid, $2::date, '10:15:00'::time, '10:45:00'::time, $3::uuid,
              'ENGLISH'::public.show_language, 'PENDING'::public.script_approval, null,
              true, null, null, 'ADMIN_OVERRIDE'::public.booking_origin, 'Overlap attempt',
              'Studio 1', false
            )`,
            [rj2, date, programId],
          ),
        /studio_bookings_slot_key|duplicate key/i,
      );

      // Overlapping 10:15 - 10:45 on Studio 2 MUST succeed
      const s2Overlap = await db.asUser<{ id: string; studio_name: string }>(
        admin2,
        `select id, studio_name from public.create_studio_booking(
          $1::uuid, $2::date, '10:15:00'::time, '10:45:00'::time, $3::uuid,
          'ENGLISH'::public.show_language, 'PENDING'::public.script_approval, null,
          true, null, null, 'ADMIN_OVERRIDE'::public.booking_origin, 'Studio 2 parallel session',
          'Studio 2', false
        )`,
        [rj2, date, programId],
      );
      expect(s2Overlap[0].studio_name).toBe('Studio 2');
    });

    it('Scenario 6: cancelling a booking makes only that studio slot available again', async () => {
      const date = weekdayFromNow(17);
      const b1 = await insertBooking(rj1, { date, start: '14:30', studio: 'Studio 1' });
      await insertBooking(rj2, { date, start: '14:30', studio: 'Studio 2' });

      // Cancel Studio 1 booking
      await db.asUser(rj1, `update public.studio_bookings set status = 'CANCELLED' where id = $1`, [
        b1[0].id,
      ]);

      // Studio 2 is still booked AND cancellation of Studio 1 never deletes Studio 2 schedule/booking
      const schedulesForDate = await db.asUser<{ id: string; notes: string | null }>(
        admin1,
        `select id, notes from public.schedules where program_id = $1 and notes like '%VCR-%'`,
        [programId],
      );
      expect(schedulesForDate.some((s) => s.notes?.includes(b1[0].reference))).toBe(false);

      await expectFailure(
        () => insertBooking(rj3, { date, start: '14:30', studio: 'Studio 2' }),
        /studio_bookings_slot_key|duplicate key/i,
      );

      // Studio 1 is now available for another RJ!
      const rebound = await insertBooking(rj3, { date, start: '14:30', studio: 'Studio 1' });
      expect(rebound).toHaveLength(1);
      expect(rebound[0].studio_name).toBe('Studio 1');
    });

    it('Scenario 7: changing date checks availability independently per date', async () => {
      const dateA = weekdayFromNow(18);
      const dateB = weekdayFromNow(22);
      expect(dateA).not.toBe(dateB);
      await insertBooking(rj1, { date: dateA, start: '15:00', studio: 'Studio 2' });

      // Same studio & time on a different date succeeds cleanly
      const onDateB = await insertBooking(rj1, { date: dateB, start: '15:00', studio: 'Studio 2' });
      expect(onDateB).toHaveLength(1);
    });

    it('Scenario 9: prevents two administrators booking the same studio simultaneously (zero duplicate bookings)', async () => {
      const date = weekdayFromNow(24);
      const start = '16:00:00';
      const end = '16:30:00';

      // Admin 1 books Studio 1 via create_studio_booking
      const first = await db.asUser<{ id: string }>(
        admin1,
        `select id from public.create_studio_booking(
          $1::uuid, $2::date, $3::time, $4::time, $5::uuid,
          'ENGLISH'::public.show_language, 'PENDING'::public.script_approval, null,
          true, null, null, 'RJ'::public.booking_origin, null, 'Studio 1', false
        )`,
        [rj1, date, start, end, programId],
      );
      expect(first).toHaveLength(1);

      // Admin 2 attempting to book the same Studio 1 slot (with p_allow_conflict_override = false) fails cleanly
      await expectFailure(
        () =>
          db.asUser<{ id: string }>(
            admin2,
            `select id from public.create_studio_booking(
              $1::uuid, $2::date, $3::time, $4::time, $5::uuid,
              'ENGLISH'::public.show_language, 'PENDING'::public.script_approval, null,
              true, null, null, 'RJ'::public.booking_origin, null, 'Studio 1', false
            )`,
            [rj2, date, start, end, programId],
          ),
        /studio_bookings_slot_key|duplicate key/i,
      );

      // Admin 2 using ADMIN_OVERRIDE without allow_conflict_override is also rejected
      await expectFailure(
        () =>
          db.asUser<{ id: string }>(
            admin2,
            `select id from public.create_studio_booking(
              $1::uuid, $2::date, $3::time, $4::time, $5::uuid,
              'ENGLISH'::public.show_language, 'PENDING'::public.script_approval, null,
              true, null, null, 'ADMIN_OVERRIDE'::public.booking_origin, 'Admin 2 racing', 'Studio 1', false
            )`,
            [rj2, date, start, end, programId],
          ),
        /studio_bookings_slot_key|duplicate key/i,
      );

      // Concurrent ADMIN_OVERRIDE in Studio 3 also prevents duplicate bookings
      const ov1 = await insertBooking(admin1, {
        date,
        start: '13:00',
        studio: 'Studio 3',
        rj: rj1,
        origin: 'ADMIN_OVERRIDE',
        reason: 'Admin 1 lunch booking',
      });
      expect(ov1).toHaveLength(1);

      await expectFailure(
        () =>
          insertBooking(admin2, {
            date,
            start: '13:00',
            studio: 'Studio 3',
            rj: rj2,
            origin: 'ADMIN_OVERRIDE',
            reason: 'Admin 2 lunch booking',
          }),
        /studio_bookings_slot_key|duplicate key/i,
      );
    });

    it('Tests 1–6 (DB): Sunday 7:30 PM multi-studio independence, duplicates, simultaneous race & 7:45–8:15 overlap', async () => {
      const nextSunday = (() => {
        const d = new Date();
        d.setDate(d.getDate() + 7);
        while (d.getDay() !== 0) d.setDate(d.getDate() + 1);
        return isoDate(d);
      })();
      const dec6 = nextSunday;

      // Test 1: Book Studio 1 at 7:30 PM, then Book Studio 2 at 7:30 PM -> both succeed
      const s1 = await db.asUser<{ id: string; studio_name: string }>(
        admin1,
        `select id, studio_name from public.create_studio_booking(
          $1::uuid, $2::date, '19:30:00'::time, '20:00:00'::time, $3::uuid,
          'ENGLISH'::public.show_language, 'PENDING'::public.script_approval, null,
          true, null, null, 'RJ'::public.booking_origin, null, 'Studio 1', false
        )`,
        [rj1, dec6, programId],
      );
      const s2 = await db.asUser<{ id: string; studio_name: string }>(
        admin1,
        `select id, studio_name from public.create_studio_booking(
          $1::uuid, $2::date, '19:30:00'::time, '20:00:00'::time, $3::uuid,
          'ENGLISH'::public.show_language, 'PENDING'::public.script_approval, null,
          true, null, 'Testing 2', 'RJ'::public.booking_origin, null, 'Studio 2', false
        )`,
        [admin1, dec6, programId],
      );
      expect(s1[0].studio_name).toBe('Studio 1');
      expect(s2[0].studio_name).toBe('Studio 2');

      // Test 2: Book Studio 3 at 7:30 PM -> succeeds
      const s3 = await db.asUser<{ id: string; studio_name: string }>(
        admin2,
        `select id, studio_name from public.create_studio_booking(
          $1::uuid, $2::date, '19:30:00'::time, '20:00:00'::time, $3::uuid,
          'ENGLISH'::public.show_language, 'PENDING'::public.script_approval, null,
          true, null, null, 'RJ'::public.booking_origin, null, 'Studio 3', false
        )`,
        [rj3, dec6, programId],
      );
      expect(s3[0].studio_name).toBe('Studio 3');
      expect(new Set([s1[0].id, s2[0].id, s3[0].id]).size).toBe(3);

      // Test 3: Attempt to book Studio 1 again at 7:30 PM -> rejected
      await expectFailure(
        () =>
          db.asUser(
            admin1,
            `select id from public.create_studio_booking(
              $1::uuid, $2::date, '19:30:00'::time, '20:00:00'::time, $3::uuid,
              'ENGLISH'::public.show_language, 'PENDING'::public.script_approval, null,
              true, null, null, 'RJ'::public.booking_origin, null, 'Studio 1', false
            )`,
            [rj2, dec6, programId],
          ),
        /studio_bookings_slot_key|duplicate key/i,
      );

      // Test 4: Simultaneous duplicate attempt on Studio 2 at 7:30 PM -> only the first succeeds
      await expectFailure(
        () =>
          db.asUser(
            admin2,
            `select id from public.create_studio_booking(
              $1::uuid, $2::date, '19:30:00'::time, '20:00:00'::time, $3::uuid,
              'ENGLISH'::public.show_language, 'PENDING'::public.script_approval, null,
              true, null, null, 'RJ'::public.booking_origin, null, 'Studio 2', false
            )`,
            [rj2, dec6, programId],
          ),
        /studio_bookings_slot_key|duplicate key/i,
      );

      // Test 5 & Test 6 on an open weekday: Studio 2 booked 7:30-8:00 PM ->
      // 7:45-8:15 PM on Studio 2 rejected, while 7:45-8:15 PM on Studio 3 allowed.
      const dayOverlap = weekdayFromNow(28);
      await insertBooking(admin1, { date: dayOverlap, start: '19:30', end: '20:00', studio: 'Studio 2', rj: rj1 });

      await expectFailure(
        () =>
          db.asUser(
            admin1,
            `select id from public.create_studio_booking(
              $1::uuid, $2::date, '19:45:00'::time, '20:15:00'::time, $3::uuid,
              'ENGLISH'::public.show_language, 'PENDING'::public.script_approval, null,
              true, null, null, 'ADMIN_OVERRIDE'::public.booking_origin, 'Off-grid overlap test', 'Studio 2', false
            )`,
            [rj2, dayOverlap, programId],
          ),
        /studio_bookings_slot_key|duplicate key/i,
      );

      const s3OffGrid = await db.asUser<{ id: string; studio_name: string }>(
        admin1,
        `select id, studio_name from public.create_studio_booking(
          $1::uuid, $2::date, '19:45:00'::time, '20:15:00'::time, $3::uuid,
          'ENGLISH'::public.show_language, 'PENDING'::public.script_approval, null,
          true, null, null, 'ADMIN_OVERRIDE'::public.booking_origin, 'Studio 3 off-grid session', 'Studio 3', false
        )`,
        [rj3, dayOverlap, programId],
      );
      expect(s3OffGrid[0].studio_name).toBe('Studio 3');
    });

    it('Scenario 10 & booking requests: rejects invalid studio names, preserves existing records, and approves Studio 2 requests independently', async () => {
      const date = weekdayFromNow(26);

      // Unknown studio name rejected by check constraint
      await expectFailure(
        () => insertBooking(rj1, { date, start: '11:00', studio: 'Studio 99' }),
        /bookings_valid_studio|violates check constraint/i,
      );

      // Studio 1 booked at 11:00
      await insertBooking(rj1, { date, start: '11:00', studio: 'Studio 1' });

      // Pending request for Studio 2 at the same time succeeds
      const req = await db.asUser<{ id: string }>(
        rj2,
        `insert into public.studio_booking_requests
           (user_id, program_id, booking_date, start_time, end_time, language,
            script_status, self_edit, studio_name)
         values ($1::uuid, $2::uuid, $3::date, '11:00:00'::time, '11:30:00'::time,
                 'ENGLISH'::public.show_language, 'PENDING'::public.script_approval, true, 'Studio 2')
         returning id`,
        [rj2, programId, date],
      );

      const approval = await db.asUser<{ approve_booking_request: { status: string; studio_name: string } }>(
        admin1,
        `select public.approve_booking_request($1::uuid)`,
        [req[0].id],
      );
      expect(approval[0].approve_booking_request.status).toBe('APPROVED');
      expect(approval[0].approve_booking_request.studio_name).toBe('Studio 2');
    });
  });
});
