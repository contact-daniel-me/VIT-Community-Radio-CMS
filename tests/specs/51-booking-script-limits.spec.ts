/**
 * Studio Booking Notes vs. Script Validation & Approval Workflow Test Suite
 *
 * Covers all 7 testing requirements:
 *   1. Submit a script containing 500 characters.
 *   2. Submit a script containing 1,500 characters (both new column & legacy inline tag).
 *   3. Submit a script containing 5,000 characters.
 *   4. Submit a script containing 10,000 characters with line breaks/paragraphs preserved.
 *   5. Verify admins and authorized RJs can read the complete, untruncated script.
 *   6. Verify admin approval and rejection workflows work with long scripts.
 *   7. Verify notes validation still enforces 1,000 characters independently.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, expectFailure, type TestDb } from '../harness/db';
import {
  BOOKING_NOTES_MAX_LENGTH,
  BOOKING_SCRIPT_MAX_LENGTH,
  extractBookingScript,
  getDisplayNotes,
  isoDate,
  validateBookingTextInputs,
} from '../../src/utils/studio';

function futureWeekday(offsetDays: number): string {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  while (d.getDay() === 0 || d.getDay() === 6) d.setDate(d.getDate() + 1);
  return isoDate(d);
}

function makeScript(targetLength: number, label: string): string {
  const para1 = `[INTRO - ${label}]\nGood morning VIT Community Radio 90.8 FM listeners!\n\n`;
  const para2 = `Segment body line with cues, timing notes, and dialogue for the broadcast. `;
  let out = para1;
  while (out.length < targetLength) {
    out += para2;
  }
  return out.slice(0, targetLength);
}

describe('Booking Script & Notes Independent Validation', () => {
  let db: TestDb;
  let admin: string;
  let producer: string;
  let rj: string;
  let otherRj: string;
  let programId: string;

  beforeAll(async () => {
    db = await createTestDb();
    admin = await db.createUser({ email: 'script-admin@vit.ac.in', fullName: 'Script Admin', role: 'ADMIN' });
    producer = await db.createUser({ email: 'script-prod@vit.ac.in', fullName: 'Script Producer', role: 'PRODUCER' });
    rj = await db.createUser({ email: 'script-rj@vit.ac.in', fullName: 'Script RJ', role: 'RJ' });
    otherRj = await db.createUser({ email: 'script-other@vit.ac.in', fullName: 'Other RJ', role: 'RJ' });

    const prog = await db.sql<{ id: string }>(
      `insert into public.programs (name, category, created_by)
       values ('Solidarity Special', 'GENERAL', $1) returning id`,
      [admin],
    );
    programId = prog[0].id;
  });

  afterAll(async () => {
    await db?.close();
  });

  describe('Frontend validation & extraction helpers', () => {
    it('accepts 500, 1500, 5000, and 10000 character scripts alongside <= 1000 char notes', () => {
      for (const len of [500, 1500, 5000, 10000]) {
        const script = makeScript(len, `len-${len}`);
        expect(script).toHaveLength(len);
        expect(
          validateBookingTextInputs({
            notes: 'Approved by RJ Akshaya',
            submittedScript: script,
          }),
        ).toBeNull();

        const extracted = extractBookingScript('Approved by RJ Akshaya', script);
        expect(extracted?.type).toBe('text');
        expect(extracted?.content).toBe(script.trim());
        expect(getDisplayNotes('Approved by RJ Akshaya')).toBe('Approved by RJ Akshaya');
      }
    });

    it('rejects notes over 1,000 characters even when script is empty or short', () => {
      const longNotes = 'N'.repeat(BOOKING_NOTES_MAX_LENGTH + 1);
      const err = validateBookingTextInputs({
        notes: longNotes,
        submittedScript: makeScript(500, 'short'),
      });
      expect(err).toMatch(/Notes must not exceed 1,000 characters/i);
    });

    it('allows 10,000+ char script inside legacy inline notes while keeping clean notes limit separate', () => {
      const script10k = makeScript(10000, 'legacy-inline');
      const legacyNotes = `[Show: Custom Show]\nApproved by RJ Akshaya\n\n[Submitted Script:\n${script10k}\n]`;
      expect(validateBookingTextInputs({ notes: legacyNotes })).toBeNull();
      expect(getDisplayNotes(legacyNotes)).toBe('Approved by RJ Akshaya');
      expect(extractBookingScript(legacyNotes)?.content).toBe(script10k.trim());
    });

    it('rejects scripts exceeding 50,000 characters', () => {
      const hugeScript = 'A'.repeat(BOOKING_SCRIPT_MAX_LENGTH + 1);
      const err = validateBookingTextInputs({
        notes: 'Valid note',
        submittedScript: hugeScript,
      });
      expect(err).toMatch(/Submitted script must not exceed 50,000 characters/i);
    });
  });

  describe('Database & Approval Workflows', () => {
    it('Tests 1–4 & 5: submits and preserves 500, 1500, 5000, and 10000 char scripts via create_studio_booking and booking requests', async () => {
      const lengths = [500, 1500, 5000, 10000];
      const slots = ['09:30:00', '10:00:00', '10:30:00', '11:00:00'];
      const date = futureWeekday(10);

      for (let i = 0; i < lengths.length; i++) {
        const script = makeScript(lengths[i], `direct-${lengths[i]}`);
        const rows = await db.asUser<{ id: string; notes: string; submitted_script: string }>(
          rj,
          `select id, notes, submitted_script from public.create_studio_booking(
            $1::uuid, $2::date, $3::time, ($3::time + interval '30 minutes'), $4::uuid,
            'ENGLISH'::public.show_language, 'YES'::public.script_approval, 'Faculty',
            true, null, 'Approved by RJ Akshaya', 'RJ'::public.booking_origin, null, 'Studio 1', false, $5
          )`,
          [rj, date, slots[i], programId, script],
        );

        expect(rows).toHaveLength(1);
        expect(rows[0].notes).toBe('Approved by RJ Akshaya');
        expect(rows[0].submitted_script).toBe(script);
        expect(rows[0].submitted_script.length).toBe(lengths[i]);

        // Admin views complete untruncated script
        const adminRead = await db.asUser<{ notes: string; submitted_script: string }>(
          admin,
          `select notes, submitted_script from public.studio_bookings where id = $1::uuid`,
          [rows[0].id],
        );
        expect(adminRead[0].submitted_script).toBe(script);

        // Unauthorized non-member? Station members can read studio_bookings; RJ owns their row cleanly
        const rjRead = await db.asUser<{ submitted_script: string }>(
          rj,
          `select submitted_script from public.studio_bookings where id = $1::uuid`,
          [rows[0].id],
        );
        expect(rjRead[0].submitted_script).toBe(script);
      }
    });

    it('Test 6a: approves both legacy inline (1,500+ char in notes) and new column (10,000 char) pending requests without error', async () => {
      const date = futureWeekday(12);
      const script1500 = makeScript(1500, 'req-legacy');
      const legacyNotes = `Approved by RJ Akshaya\n\n[Submitted Script:\n${script1500}\n]`;

      const legacyReq = await db.asUser<{ id: string }>(
        rj,
        `insert into public.studio_booking_requests
           (user_id, program_id, booking_date, start_time, end_time, language,
            script_status, self_edit, studio_name, notes)
         values ($1::uuid, $2::uuid, $3::date, '11:30:00'::time, '12:00:00'::time,
                 'ENGLISH'::public.show_language, 'YES'::public.script_approval, true, 'Studio 2', $4)
         returning id`,
        [rj, programId, date, legacyNotes],
      );

      const legacyApproval = await db.asUser<{
        approve_booking_request: { booking_id: string; status: string };
      }>(admin, `select public.approve_booking_request($1::uuid)`, [legacyReq[0].id]);

      expect(legacyApproval[0].approve_booking_request.status).toBe('APPROVED');

      const approvedBooking = await db.asUser<{ notes: string }>(
        admin,
        `select notes from public.studio_bookings where id = $1::uuid`,
        [legacyApproval[0].approve_booking_request.booking_id],
      );
      expect(approvedBooking[0].notes).toBe(legacyNotes);
      expect(extractBookingScript(approvedBooking[0].notes)?.content).toBe(script1500.trim());

      // Now submit a 10,000-character script in submitted_script column and approve as PRODUCER
      const script10k = makeScript(10000, 'req-10k');
      const newReq = await db.asUser<{ id: string }>(
        otherRj,
        `insert into public.studio_booking_requests
           (user_id, program_id, booking_date, start_time, end_time, language,
            script_status, self_edit, studio_name, notes, submitted_script)
         values ($1::uuid, $2::uuid, $3::date, '14:00:00'::time, '14:30:00'::time,
                 'TAMIL'::public.show_language, 'YES'::public.script_approval, true, 'Studio 3',
                 'Approved by Section head', $4)
         returning id`,
        [otherRj, programId, date, script10k],
      );

      const approval10k = await db.asUser<{
        approve_booking_request: { booking_id: string; status: string };
      }>(producer, `select public.approve_booking_request($1::uuid)`, [newReq[0].id]);

      expect(approval10k[0].approve_booking_request.status).toBe('APPROVED');

      const booked10k = await db.asUser<{ notes: string; submitted_script: string }>(
        admin,
        `select notes, submitted_script from public.studio_bookings where id = $1::uuid`,
        [approval10k[0].approve_booking_request.booking_id],
      );
      expect(booked10k[0].notes).toBe('Approved by Section head');
      expect(booked10k[0].submitted_script).toBe(script10k);
      expect(booked10k[0].submitted_script.length).toBe(10000);
    });

    it('Test 6b: rejects a pending request containing a 5,000-character script cleanly', async () => {
      const date = futureWeekday(14);
      const script5k = makeScript(5000, 'req-reject-5k');

      const req = await db.asUser<{ id: string }>(
        rj,
        `insert into public.studio_booking_requests
           (user_id, program_id, booking_date, start_time, end_time, language,
            script_status, self_edit, studio_name, notes, submitted_script)
         values ($1::uuid, $2::uuid, $3::date, '15:00:00'::time, '15:30:00'::time,
                 'HINDI'::public.show_language, 'PENDING'::public.script_approval, true, 'Studio 1',
                 'Please review script', $4)
         returning id`,
        [rj, programId, date, script5k],
      );

      await db.asUser(
        admin,
        `update public.studio_booking_requests
            set status = 'REJECTED', rejection_reason = 'Needs tighter 30-min cue sheet', reviewed_by = $2::uuid
          where id = $1::uuid`,
        [req[0].id, admin],
      );

      const check = await db.asUser<{ status: string; rejection_reason: string; submitted_script: string }>(
        rj,
        `select status::text, rejection_reason, submitted_script from public.studio_booking_requests where id = $1::uuid`,
        [req[0].id],
      );
      expect(check[0].status).toBe('REJECTED');
      expect(check[0].rejection_reason).toBe('Needs tighter 30-min cue sheet');
      expect(check[0].submitted_script).toBe(script5k);
    });

    it('Test 7: enforces independent 1,000-char notes check and 50,000-char script check at DB level', async () => {
      const date = futureWeekday(16);
      const overlongNotes = 'X'.repeat(1001);
      const overlongScript = 'Y'.repeat(50001);

      await expectFailure(
        () =>
          db.asUser(
            rj,
            `select id from public.create_studio_booking(
              $1::uuid, $2::date, '16:00:00'::time, '16:30:00'::time, $3::uuid,
              'ENGLISH'::public.show_language, 'YES'::public.script_approval, null,
              true, null, $4, 'RJ'::public.booking_origin, null, 'Studio 1', false, 'Short script'
            )`,
            [rj, date, programId, overlongNotes],
          ),
        /studio_bookings_notes_check|violates check constraint/i,
      );

      await expectFailure(
        () =>
          db.asUser(
            rj,
            `insert into public.studio_booking_requests
               (user_id, program_id, booking_date, start_time, end_time, language,
                script_status, self_edit, studio_name, notes, submitted_script)
             values ($1::uuid, $2::uuid, $3::date, '16:00:00'::time, '16:30:00'::time,
                     'ENGLISH'::public.show_language, 'YES'::public.script_approval, true, 'Studio 1',
                     $4, 'Short script')`,
            [rj, programId, date, overlongNotes],
          ),
        /studio_booking_requests_notes_check|violates check constraint/i,
      );

      await expectFailure(
        () =>
          db.asUser(
            rj,
            `select id from public.create_studio_booking(
              $1::uuid, $2::date, '16:30:00'::time, '17:00:00'::time, $3::uuid,
              'ENGLISH'::public.show_language, 'YES'::public.script_approval, null,
              true, null, 'Valid note', 'RJ'::public.booking_origin, null, 'Studio 1', false, $4
            )`,
            [rj, date, programId, overlongScript],
          ),
        /studio_bookings_script_check|violates check constraint/i,
      );
    });
  });
});
