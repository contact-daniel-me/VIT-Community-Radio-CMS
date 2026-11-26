/**
 * QC Role RJ Capabilities & Permission Parity Test Suite
 *
 * Verifies that the QC (Quality Controller) role has all permissions and capabilities
 * available to an RJ (Radio Jockey), while preserving all QC-specific workflows
 * and maintaining strict isolation from Admin / Super Admin privileges:
 *
 * 1. UI Permission Contract:
 *    - can.bookStudio('QC') === true
 *    - can.createEpisode('QC') === true
 *    - can.editEpisode('QC', ep, qcId) === true
 *    - can.submitEpisode('QC', ep, qcId) === true
 *    - can.goLive('QC') === true
 *    - can.actAsRj('QC') === true
 *    - can.hasRjCapabilities('QC') === true
 *    - can.reviewQC('QC') === true (retained)
 *    - Admin / Super Admin isolation is preserved (no manageUsers, no manageHolidays, etc.)
 *
 * 2. Database RLS & Workflow Parity:
 *    - QC can insert studio bookings for themselves (just like RJ).
 *    - QC can create draft episodes and upload audio (just like RJ).
 *    - QC can submit their draft episodes for QC review.
 *    - QC can start and end broadcasts on air (just like RJ).
 *    - QC can cancel their own upcoming bookings.
 *
 * 3. QC-Specific Preservation:
 *    - QC can approve and reject episodes pending QC.
 *    - RJ cannot approve or reject episodes.
 *
 * 4. Strict Role Isolation:
 *    - QC cannot schedule episodes (producer / admin only).
 *    - QC cannot promote self or modify Super Admin.
 *    - QC cannot manage users, holidays, programs, or analytics.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { can, ROLE_SUMMARY } from '../../src/lib/permissions';
import { createTestDb, expectFailure, minutesFromNow, type TestDb } from '../harness/db';

function weekdayFromNow(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  while (d.getDay() === 0 || d.getDay() === 6) d.setDate(d.getDate() + 1);
  return d.toISOString().slice(0, 10);
}

describe('QC Role: Full RJ Capabilities with QC Responsibilities', () => {
  let db: TestDb;
  let admin: string;
  let producer: string;
  let rj: string;
  let qc: string;
  let otherQc: string;
  let editor: string;
  let programId: string;
  let sampleApprovedEpisode: string;

  beforeAll(async () => {
    db = await createTestDb();
    admin = await db.createUser({ email: 'station_admin@vit.ac.in', fullName: 'Station Admin', role: 'ADMIN' });
    producer = await db.createUser({ email: 'station_prod@vit.ac.in', fullName: 'Station Producer', role: 'PRODUCER' });
    rj = await db.createUser({ email: 'rj_user@vit.ac.in', fullName: 'RJ Devika', role: 'RJ' });
    qc = await db.createUser({ email: 'qc_user@vit.ac.in', fullName: 'QC Controller Anand', role: 'QC' });
    otherQc = await db.createUser({ email: 'qc_other@vit.ac.in', fullName: 'QC Controller Priya', role: 'QC' });
    editor = await db.createUser({ email: 'editor_user@vit.ac.in', fullName: 'Audio Editor Dave', role: 'EDITOR' });

    const prog = await db.asUser<{ id: string }>(
      producer,
      `insert into public.programs (name, category, created_by) values ('Community Spotlight', 'CAMPUS', $1) returning id`,
      [producer],
    );
    programId = prog[0].id;

    // Create an approved episode for broadcast testing
    const ep = await db.asUser<{ id: string }>(
      producer,
      `insert into public.episodes (program_id, title, created_by) values ($1, 'Broadcast Ready Ep', $2) returning id`,
      [programId, producer],
    );
    sampleApprovedEpisode = ep[0].id;
    const audio = await db.asUser<{ id: string }>(
      producer,
      `insert into public.audio_files (episode_id, file_name, storage_path, mime_type, file_size, uploaded_by)
       values ($1::uuid, 'ready.mp3', 'episodes/' || ($1::uuid)::text || '/ready.mp3', 'audio/mpeg', 2048, $2::uuid)
       returning id`,
      [sampleApprovedEpisode, producer],
    );
    await db.asUser(producer, `update public.episodes set audio_file_id = $1 where id = $2`, [
      audio[0].id,
      sampleApprovedEpisode,
    ]);
    await db.asUser(producer, `select public.submit_episode_for_qc($1)`, [sampleApprovedEpisode]);
    await db.asUser(qc, `select public.approve_episode($1, 'Cleared for broadcast')`, [sampleApprovedEpisode]);
  });

  afterAll(async () => {
    await db?.close();
  });

  // ===========================================================================
  // 1. Centralized Permission Contract (can.*)
  // ===========================================================================
  describe('1. Centralized Permission System (Frontend Contract)', () => {
    it('grants QC all core RJ permissions', () => {
      // Studio Booking
      expect(can.bookStudio('QC')).toBe(true);
      expect(can.bookStudio('RJ')).toBe(true);

      // Episode Creation
      expect(can.createEpisode('QC')).toBe(true);
      expect(can.createEpisode('RJ')).toBe(true);

      // Going On Air (Live Switch)
      expect(can.goLive('QC')).toBe(true);
      expect(can.goLive('RJ')).toBe(true);

      // RJ Helpers
      expect(can.actAsRj('QC')).toBe(true);
      expect(can.actAsRj('RJ')).toBe(true);
      expect(can.hasRjCapabilities('QC')).toBe(true);
      expect(can.hasRjCapabilities('RJ')).toBe(true);
    });

    it('evaluates editEpisode and submitEpisode identically for QC and RJ', () => {
      const ownedByQc = { status: 'DRAFT' as const, created_by: qc, assigned_rj: null };
      const assignedToQc = { status: 'DRAFT' as const, created_by: admin, assigned_rj: qc };
      const unownedEpisode = { status: 'DRAFT' as const, created_by: rj, assigned_rj: null };

      // QC editing own / assigned episode
      expect(can.editEpisode('QC', ownedByQc, qc)).toBe(true);
      expect(can.editEpisode('QC', assignedToQc, qc)).toBe(true);
      expect(can.submitEpisode('QC', ownedByQc, qc)).toBe(true);
      expect(can.submitEpisode('QC', assignedToQc, qc)).toBe(true);

      // QC cannot edit unowned DRAFT episodes (must remain draft owner/assignee or producer/admin)
      expect(can.editEpisode('QC', unownedEpisode, qc)).toBe(false);
      expect(can.submitEpisode('QC', unownedEpisode, qc)).toBe(false);

      // RJ editing own episode
      const ownedByRj = { status: 'DRAFT' as const, created_by: rj, assigned_rj: null };
      expect(can.editEpisode('RJ', ownedByRj, rj)).toBe(true);
      expect(can.submitEpisode('RJ', ownedByRj, rj)).toBe(true);
      expect(can.editEpisode('RJ', ownedByQc, rj)).toBe(false);
    });

    it('retains QC-specific permissions for QC while denying them to RJ', () => {
      expect(can.reviewQC('QC')).toBe(true);
      expect(can.reviewQC('ADMIN')).toBe(true);
      expect(can.reviewQC('RJ')).toBe(false);
      expect(can.reviewQC('PRODUCER')).toBe(false);
      expect(can.reviewQC('EDITOR')).toBe(false);
      expect(can.reviewQC('SECTION_HEAD')).toBe(false);
    });

    it('preserves strict isolation from Admin and Super Admin privileges', () => {
      expect(can.manageUsers('QC')).toBe(false);
      expect(can.manageHolidays('QC')).toBe(false);
      expect(can.manageProgram('QC')).toBe(false);
      expect(can.manageAnnouncements('QC')).toBe(false);
      expect(can.manageFeedback('QC')).toBe(false);
      expect(can.schedule('QC')).toBe(false);
      expect(can.viewAudioLibrary('QC')).toBe(false);
      expect(can.viewAnalytics('QC')).toBe(false);
      expect(can.viewStorage('QC')).toBe(false);
      expect(can.overrideBookingWindow('QC')).toBe(false);
      expect(can.adminBookingOverride('QC')).toBe(false);
      expect(can.isSuperAdmin('qc_user@vit.ac.in')).toBe(false);
      expect(can.isSuperAdmin({ email: 'qc_user@vit.ac.in' })).toBe(false);
    });

    it('reflects combined QC + RJ responsibilities in ROLE_SUMMARY', () => {
      expect(ROLE_SUMMARY.QC).toMatch(/RJ/i);
      expect(ROLE_SUMMARY.QC).toMatch(/books the studio/i);
      expect(ROLE_SUMMARY.QC).toMatch(/approves or rejects/i);
    });
  });

  // ===========================================================================
  // 2. Database RLS & Workflow: Full RJ Capabilities for QC
  // ===========================================================================
  describe('2. Database RLS & Workflow Parity for QC', () => {
    let qcBookingId: string;
    let qcEpisodeId: string;

    it('allows QC to book studio slots for themselves like an RJ', async () => {
      const bookDate = weekdayFromNow(7);
      const rows = await db.asUser<{ id: string; status: string; rj_id: string }>(
        qc,
        `insert into public.studio_bookings
           (rj_id, booking_date, start_time, end_time, program_id, language,
            origin, self_edit, created_by)
         values ($1::uuid, $2::date, '10:00:00'::time, '10:30:00'::time,
                 $3::uuid, 'ENGLISH'::public.show_language, 'RJ'::public.booking_origin, true, $1::uuid)
         returning id, status, rj_id`,
        [qc, bookDate, programId],
      );
      expect(rows).toHaveLength(1);
      expect(rows[0].status).toBe('CONFIRMED');
      expect(rows[0].rj_id).toBe(qc);
      qcBookingId = rows[0].id;
    });

    it('allows QC to cancel their own upcoming booking like an RJ', async () => {
      const rows = await db.asUser<{ id: string; status: string }>(
        qc,
        `update public.studio_bookings set status = 'CANCELLED' where id = $1 returning id, status`,
        [qcBookingId],
      );
      expect(rows).toHaveLength(1);
      expect(rows[0].status).toBe('CANCELLED');
    });

    it('allows QC to create draft episodes like an RJ', async () => {
      const rows = await db.asUser<{ id: string; status: string; created_by: string }>(
        qc,
        `insert into public.episodes (program_id, title, description, host_name, created_by)
         values ($1, 'QC Host Show Ep 1', 'Created by QC acting as RJ', 'RJ Anand (QC)', $2)
         returning id, status, created_by`,
        [programId, qc],
      );
      expect(rows).toHaveLength(1);
      expect(rows[0].status).toBe('DRAFT');
      expect(rows[0].created_by).toBe(qc);
      qcEpisodeId = rows[0].id;
    });

    it('allows QC to upload audio for their own episode like an RJ', async () => {
      const audioRows = await db.asUser<{ id: string; file_name: string }>(
        qc,
        `insert into public.audio_files (episode_id, file_name, storage_path, mime_type, file_size, uploaded_by)
         values ($1::uuid, 'qc_show.mp3', 'episodes/' || ($1::uuid)::text || '/qc_show.mp3', 'audio/mpeg', 1500, $2::uuid)
         returning id, file_name`,
        [qcEpisodeId, qc],
      );
      expect(audioRows).toHaveLength(1);

      // Link to episode
      await db.asUser(qc, `update public.episodes set audio_file_id = $1 where id = $2`, [
        audioRows[0].id,
        qcEpisodeId,
      ]);
    });

    it('allows QC to submit their episode for QC review like an RJ', async () => {
      const rows = await db.asUser<{ status: string }>(
        qc,
        `select status from public.submit_episode_for_qc($1)`,
        [qcEpisodeId],
      );
      expect(rows[0].status).toBe('PENDING_QC');
    });

    it('allows another QC officer to review and approve the episode', async () => {
      const rows = await db.asUser<{ status: string }>(
        otherQc,
        `select status from public.approve_episode($1, 'Great voice and pacing by QC host!')`,
        [qcEpisodeId],
      );
      expect(rows[0].status).toBe('APPROVED');
    });

    it('allows QC to put scheduled broadcasts on air and take them off air like an RJ', async () => {
      const slot = await db.asUser<{ id: string }>(
        producer,
        `select id from public.schedule_episode($1, $2, $3::timestamptz, $4::timestamptz, null)`,
        [programId, sampleApprovedEpisode, minutesFromNow(1500), minutesFromNow(1560)],
      );
      const scheduleId = slot[0].id;

      // QC puts station on air
      const onAirState = await db.asUser<{ status: string; current_schedule_id: string }>(
        qc,
        `select status, current_schedule_id from public.start_broadcast($1)`,
        [scheduleId],
      );
      expect(onAirState[0].status).toBe('ON_AIR');
      expect(onAirState[0].current_schedule_id).toBe(scheduleId);

      // QC takes station off air
      const offAirState = await db.asUser<{ status: string }>(
        qc,
        `select status from public.end_broadcast()`,
      );
      expect(offAirState[0].status).toBe('OFFLINE');
    });
  });

  // ===========================================================================
  // 3. QC-Specific Role Preservation & Security Isolation
  // ===========================================================================
  describe('3. QC-Specific Preservation & Security Isolation', () => {
    it('stops regular RJ from approving or rejecting episodes', async () => {
      // Create a pending QC episode
      const draft = await db.asUser<{ id: string }>(
        rj,
        `insert into public.episodes (program_id, title, created_by) values ($1, 'RJ Pending Ep', $2) returning id`,
        [programId, rj],
      );
      const audio = await db.asUser<{ id: string }>(
        rj,
        `insert into public.audio_files (episode_id, file_name, storage_path, mime_type, file_size, uploaded_by)
         values ($1::uuid, 'rj.mp3', 'episodes/' || ($1::uuid)::text || '/rj.mp3', 'audio/mpeg', 1000, $2::uuid)
         returning id`,
        [draft[0].id, rj],
      );
      await db.asUser(rj, `update public.episodes set audio_file_id = $1 where id = $2`, [audio[0].id, draft[0].id]);
      await db.asUser(rj, `select public.submit_episode_for_qc($1)`, [draft[0].id]);

      // RJ trying to approve must fail
      await expectFailure(
        () => db.asUser(rj, `select public.approve_episode($1, 'Self approval')`, [draft[0].id]),
        /Only QC reviewers can approve episodes/i,
      );

      // RJ trying to reject must fail
      await expectFailure(
        () => db.asUser(rj, `select public.reject_episode($1, 'RJ rejection reason')`, [draft[0].id]),
        /Only QC reviewers can reject episodes/i,
      );

      // QC CAN approve
      const approved = await db.asUser<{ status: string }>(
        qc,
        `select status from public.approve_episode($1, 'Approved by QC')`,
        [draft[0].id],
      );
      expect(approved[0].status).toBe('APPROVED');
    });

    it('stops QC from creating schedules (remains Producer/Admin only)', async () => {
      await expectFailure(
        () =>
          db.asUser(
            qc,
            `select public.schedule_episode($1, $2, $3::timestamptz, $4::timestamptz, null)`,
            [programId, sampleApprovedEpisode, minutesFromNow(2000), minutesFromNow(2060)],
          ),
        /Only producers and administrators can create schedules/i,
      );
    });

    it('stops QC from promoting themselves to ADMIN', async () => {
      await expectFailure(
        () => db.asUser(qc, `update public.profiles set role = 'ADMIN' where id = $1`, [qc]),
        /Only an administrator can change a role/i,
      );
    });

    it('stops non-on-air roles (e.g. EDITOR) from starting broadcasts', async () => {
      const slot = await db.asUser<{ id: string }>(
        producer,
        `select id from public.schedule_episode($1, $2, $3::timestamptz, $4::timestamptz, null)`,
        [programId, sampleApprovedEpisode, minutesFromNow(3000), minutesFromNow(3060)],
      );
      await expectFailure(
        () => db.asUser(editor, `select public.start_broadcast($1)`, [slot[0].id]),
        /not allowed to put the station on air/i,
      );
    });
  });
});
