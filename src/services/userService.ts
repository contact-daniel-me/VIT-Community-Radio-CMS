import { supabase } from '@/lib/supabase';
import { AppError, assertWritten } from '@/lib/errors';
import { unwrap } from '@/lib/query';
import { isSuperAdmin, SUPER_ADMIN_EMAIL } from '@/lib/permissions';
import type { ProfileRow, UserRole } from '@/types/database';

export const userService = {
  /**
   * Helper to verify if a given user ID belongs to the protected Super Admin.
   */
  async isSuperAdmin(userId: string): Promise<boolean> {
    const rows = await unwrap(
      supabase.from('profiles').select('email').eq('id', userId).limit(1),
    );
    const email = rows[0]?.email;
    return isSuperAdmin(email);
  },
  async getUsers(): Promise<ProfileRow[]> {
    return unwrap(supabase.from('profiles').select('*').order('full_name'));
  },

  async getActiveUsersByRole(role: UserRole): Promise<ProfileRow[]> {
    return unwrap(
      supabase
        .from('profiles')
        .select('*')
        .eq('role', role)
        .eq('active', true)
        .order('full_name'),
    );
  },

  /**
   * Returns all active users who can function as an RJ (both RJ and QC roles).
   */
  async getActiveRjs(): Promise<ProfileRow[]> {
    return unwrap(
      supabase
        .from('profiles')
        .select('*')
        .in('role', ['RJ', 'QC'])
        .eq('active', true)
        .order('full_name'),
    );
  },

  /**
   * Find a registered user by email address.
   *
   * Returns null when nobody has registered with that address -- which is the
   * answer the admin needs, not an error. Matching is case-insensitive because
   * people type their address however they please; the stored value is whatever
   * they signed up with.
   */
  async findByEmail(email: string): Promise<ProfileRow | null> {
    const rows = await unwrap(
      supabase.from('profiles').select('*').ilike('email', email.trim()).limit(1),
    );
    return rows[0] ?? null;
  },

  /**
   * Give an existing registered user the QC role by email address.
   *
   * Deliberately cannot create an account: the person must already have
   * registered. Inventing a login for someone from an admin form would mean
   * choosing their password, and the station has no way to hand it over
   * safely -- so this grants a role, nothing more.
   *
   * The database has the final say either way: only an admin may change a role
   * (app.guard_profile_update), and not their own.
   */
  async grantQcByEmail(email: string): Promise<ProfileRow> {
    const found = await this.findByEmail(email);

    if (!found) {
      throw new AppError(
        'NOT_FOUND',
        `Nobody has registered with ${email.trim()} yet. Ask them to request access first, then add them here.`,
      );
    }
    if (found.role === 'QC') {
      throw new AppError('VALIDATION', `${found.full_name} is already on the QC desk.`);
    }

    const updated = await this.updateUserRole(found.id, 'QC');

    // A pending account would still be blocked by RLS, so approving is part of
    // the same action rather than a second thing to remember.
    return updated.active ? updated : await this.setUserActive(found.id, true);
  },

  /**
   * Admin only, enforced by database triggers and API guards.
   * The Super Admin account (vitcr@vit.ac.in) role cannot be changed or downgraded by any administrator.
   */
  async updateUserRole(userId: string, role: UserRole): Promise<ProfileRow> {
    const isSuper = await this.isSuperAdmin(userId);
    if (isSuper) {
      throw new AppError(
        'PERMISSION',
        `The Super Admin account (${SUPER_ADMIN_EMAIL}) role is permanent and cannot be modified or downgraded.`,
      );
    }
    const rows = await unwrap(
      supabase.from('profiles').update({ role }).eq('id', userId).select('*'),
    );
    return assertWritten(rows, 'user');
  },

  /**
   * Admin only.
   * The Super Admin account (vitcr@vit.ac.in) cannot be deactivated or suspended.
   */
  async setUserActive(userId: string, active: boolean): Promise<ProfileRow> {
    if (!active) {
      const isSuper = await this.isSuperAdmin(userId);
      if (isSuper) {
        throw new AppError(
          'PERMISSION',
          `The Super Admin account (${SUPER_ADMIN_EMAIL}) is permanently protected and cannot be deactivated.`,
        );
      }
    }
    const rows = await unwrap(
      supabase.from('profiles').update({ active }).eq('id', userId).select('*'),
    );
    return assertWritten(rows, 'user');
  },

  /**
   * Permanently remove an account.
   *
   * The Super Admin account (vitcr@vit.ac.in) is permanently protected from deletion.
   */
  async deleteUser(userId: string): Promise<{ id: string; email: string; full_name: string }> {
    const isSuper = await this.isSuperAdmin(userId);
    if (isSuper) {
      throw new AppError(
        'PERMISSION',
        `The Super Admin account (${SUPER_ADMIN_EMAIL}) is permanently protected and cannot be deleted.`,
      );
    }
    return unwrap(supabase.rpc('delete_user', { p_user_id: userId }));
  },

  /**
   * Set or reset a user's password.
   *
   * Only administrators can change user passwords.
   * Other administrators cannot reset the Super Admin's password.
   */
  async updateUserPassword(
    userId: string,
    newPassword: string,
  ): Promise<{ id: string; email: string; full_name: string }> {
    const isSuper = await this.isSuperAdmin(userId);
    if (isSuper) {
      const { data: authData } = await supabase.auth.getUser();
      if (authData?.user?.id !== userId) {
        throw new AppError(
          'PERMISSION',
          'Other administrators cannot reset the Super Admin password.',
        );
      }
    }
    return unwrap(
      supabase.rpc('admin_set_user_password', {
        p_user_id: userId,
        p_new_password: newPassword,
      }),
    );
  },
};
