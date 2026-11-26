/**
 * UI-side mirror of the database rules.
 *
 * This file decides what to DRAW. It decides nothing about what is ALLOWED --
 * that is settled by RLS policies and guard triggers in supabase/migrations.
 * If these two ever disagree, the database wins and the user sees a clear
 * permission error instead of a broken screen.
 */
import type { EpisodeRow, EpisodeStatus, UserRole } from '@/types/database';

export const EDITABLE_EPISODE_STATUSES: EpisodeStatus[] = ['DRAFT', 'REJECTED'];

export const can = {
  manageProgram: (role: UserRole): boolean => role === 'ADMIN' || role === 'PRODUCER',

  /** Book the studio for oneself. Admins book on anyone's behalf. */
  bookStudio: (role: UserRole): boolean =>
    role === 'ADMIN' || role === 'PRODUCER' || role === 'RJ' || role === 'QC',

  /** Waive the 24-hour rule. Enforced again by app.enforce_booking_window(). */
  overrideBookingWindow: (role: UserRole): boolean => role === 'ADMIN',

  /** Unrestricted manual booking permissions (past dates, lunch, off-hours, closures, conflicts). */
  adminBookingOverride: (role: UserRole): boolean => role === 'ADMIN',

  /** Navigate historical calendar dates and view historical booking records. */
  viewHistoricalCalendar: (role: UserRole): boolean => role === 'ADMIN',

  /** Be assignable as an editor on a booking. */
  editAudio: (role: UserRole): boolean =>
    role === 'EDITOR' || role === 'PRODUCER' || role === 'ADMIN',

  approveScript: (role: UserRole): boolean =>
    role === 'SECTION_HEAD' || role === 'ADMIN',

  createEpisode: (role: UserRole): boolean =>
    role === 'ADMIN' || role === 'PRODUCER' || role === 'RJ' || role === 'QC',

  editEpisode: (role: UserRole, episode: Pick<EpisodeRow,
    'status' | 'created_by' | 'assigned_rj'>, userId: string): boolean => {
    if (!EDITABLE_EPISODE_STATUSES.includes(episode.status)) return false;
    if (role === 'ADMIN' || role === 'PRODUCER') return true;
    if (role === 'RJ' || role === 'QC') return episode.created_by === userId || episode.assigned_rj === userId;
    return false;
  },

  submitEpisode: (role: UserRole, episode: Pick<EpisodeRow,
    'status' | 'created_by' | 'assigned_rj'>, userId: string): boolean =>
    can.editEpisode(role, episode, userId),

  reviewQC: (role: UserRole): boolean => role === 'QC' || role === 'ADMIN',

  schedule: (role: UserRole): boolean => role === 'ADMIN' || role === 'PRODUCER',

  goLive: (role: UserRole): boolean =>
    role === 'ADMIN' || role === 'PRODUCER' || role === 'RJ' || role === 'QC',

  archiveEpisode: (role: UserRole): boolean => role === 'ADMIN' || role === 'PRODUCER',

  manageAnnouncements: (role: UserRole): boolean => role === 'ADMIN',

  manageUsers: (role: UserRole): boolean => role === 'ADMIN',

  viewAudioLibrary: (role: UserRole): boolean => role === 'ADMIN' || role === 'PRODUCER',

  viewFullActivity: (role: UserRole): boolean => role === 'ADMIN' || role === 'PRODUCER',

  adminForceUploadAudio: (role: UserRole): boolean => role === 'ADMIN',

  manageHolidays: (role: UserRole): boolean => role === 'ADMIN',

  manageFeedback: (role: UserRole): boolean => role === 'ADMIN',

  viewStorage: (role: UserRole): boolean => role === 'ADMIN',

  viewAnalytics: (role: UserRole): boolean => role === 'ADMIN',

  /** Highest-privileged account: Super Admin has unrestricted administrative access. */
  isSuperAdmin: (userOrEmail?: { email?: string | null } | string | null): boolean =>
    isSuperAdmin(userOrEmail),

  /** Whether the role can act as an RJ (includes full RJ capabilities: studio booking, audio upload, episode creation/editing, going on air) */
  actAsRj: (role: UserRole): boolean =>
    role === 'RJ' || role === 'QC' || role === 'ADMIN' || role === 'PRODUCER',

  /** Whether the user possesses RJ capabilities (RJ or QC) */
  hasRjCapabilities: (role: UserRole): boolean =>
    role === 'RJ' || role === 'QC',
};

export const SUPER_ADMIN_EMAIL = 'vitcr@vit.ac.in';

/**
 * Checks whether an account or email address is the designated permanent Super Admin.
 */
export function isSuperAdmin(userOrEmail?: { email?: string | null } | string | null): boolean {
  if (!userOrEmail) return false;
  const email = typeof userOrEmail === 'string' ? userOrEmail : userOrEmail.email;
  return email?.trim().toLowerCase() === SUPER_ADMIN_EMAIL.toLowerCase();
}

/**
 * Returns the effective user role display label, properly reflecting "Super Admin"
 * for the protected vitcr@vit.ac.in account.
 */
export function getEffectiveRoleLabel(
  userOrEmail?: { email?: string | null; role?: UserRole } | string | null,
  role?: UserRole,
): string {
  if (isSuperAdmin(userOrEmail)) return 'Super Admin';
  const r = role ?? (typeof userOrEmail === 'object' && userOrEmail ? userOrEmail.role : undefined);
  return r && ROLE_LABELS[r] ? ROLE_LABELS[r] : 'Administrator';
}

export const ROLE_LABELS: Record<UserRole, string> = {
  ADMIN: 'Administrator',
  PRODUCER: 'Producer',
  RJ: 'Radio Jockey',
  QC: 'Quality Control',
  EDITOR: 'Audio Editor',
  SECTION_HEAD: 'Section Head / Faculty',
};

export const ROLE_SUMMARY: Record<UserRole, string> = {
  ADMIN: 'Full access to content, scheduling, users and settings.',
  PRODUCER: 'Manages programmes, episodes, audio and the schedule.',
  RJ: 'Books the studio, records and uploads shows, and goes on air.',
  QC: 'Reviews finished audio, approves or rejects it for broadcast, and has full RJ capabilities: books the studio, records/uploads shows, and goes on air.',
  EDITOR: 'Cuts and returns the audio for shows assigned to them.',
  SECTION_HEAD: 'Approves show scripts before recording.',
};
