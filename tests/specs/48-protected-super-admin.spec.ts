import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { createTestDb, expectFailure, type TestDb } from '../harness/db';
import {
  can,
  getEffectiveRoleLabel,
  isSuperAdmin,
  SUPER_ADMIN_EMAIL,
} from '@/lib/permissions';
import { userService } from '@/services/userService';

const ROOT = path.resolve(__dirname, '../../');

function readSrc(relPath: string): string {
  return fs.readFileSync(path.join(ROOT, relPath), 'utf8');
}

describe('Protected Super Admin Role & Constraints (Feature Spec 48)', () => {
  const usersPageTsx = readSrc('src/pages/UsersPage.tsx');
  const appLayoutTsx = readSrc('src/layouts/AppLayout.tsx');
  const settingsPageTsx = readSrc('src/pages/SettingsPage.tsx');
  const userServiceTs = readSrc('src/services/userService.ts');
  const permissionsTs = readSrc('src/lib/permissions.ts');
  const appCss = readSrc('src/styles/app.css');
  const migrationSql = readSrc('supabase/migrations/20261125000001_protected_super_admin.sql');

  let db: TestDb;
  let superAdminId: string;
  let otherAdminId: string;
  let regularRjId: string;

  beforeAll(async () => {
    db = await createTestDb();
    superAdminId = await db.createUser({
      email: SUPER_ADMIN_EMAIL,
      fullName: 'VIT Community Radio Admin',
      role: 'ADMIN',
    });
    otherAdminId = await db.createUser({
      email: 'secondary-admin@vit.ac.in',
      fullName: 'Secondary Admin',
      role: 'ADMIN',
    });
    regularRjId = await db.createUser({
      email: 'rj-test@vit.ac.in',
      fullName: 'Test RJ',
      role: 'RJ',
    });
  });

  afterAll(async () => {
    await db.close();
  });

  describe('1. Super Admin Designation & Identification', () => {
    it('defines SUPER_ADMIN_EMAIL as vitcr@vit.ac.in', () => {
      expect(SUPER_ADMIN_EMAIL).toBe('vitcr@vit.ac.in');
      expect(permissionsTs).toContain("SUPER_ADMIN_EMAIL = 'vitcr@vit.ac.in'");
    });

    it('identifies Super Admin account case-insensitively', () => {
      expect(isSuperAdmin('vitcr@vit.ac.in')).toBe(true);
      expect(isSuperAdmin('VITCR@VIT.AC.IN')).toBe(true);
      expect(isSuperAdmin('  vitcr@vit.ac.in  ')).toBe(true);
      expect(isSuperAdmin({ email: 'vitcr@vit.ac.in' })).toBe(true);
      expect(isSuperAdmin({ email: 'Vitcr@Vit.ac.in' })).toBe(true);
    });

    it('does not identify other accounts as Super Admin', () => {
      expect(isSuperAdmin('other-admin@vit.ac.in')).toBe(false);
      expect(isSuperAdmin('admin@vit.ac.in')).toBe(false);
      expect(isSuperAdmin(null)).toBe(false);
      expect(isSuperAdmin(undefined)).toBe(false);
      expect(isSuperAdmin('')).toBe(false);
    });

    it('returns "Super Admin" for getEffectiveRoleLabel', () => {
      expect(getEffectiveRoleLabel('vitcr@vit.ac.in')).toBe('Super Admin');
      expect(getEffectiveRoleLabel({ email: 'vitcr@vit.ac.in', role: 'ADMIN' })).toBe('Super Admin');
      expect(getEffectiveRoleLabel({ email: 'other@vit.ac.in', role: 'ADMIN' })).toBe('Administrator');
      expect(getEffectiveRoleLabel({ email: 'rj@vit.ac.in', role: 'RJ' })).toBe('Radio Jockey');
    });

    it('exposes isSuperAdmin check in permissions can object', () => {
      expect(can.isSuperAdmin('vitcr@vit.ac.in')).toBe(true);
      expect(can.isSuperAdmin('other@vit.ac.in')).toBe(false);
    });
  });

  describe('2. Admin Management UI (UsersPage)', () => {
    it('renders Super Admin visual indicator and badge', () => {
      expect(usersPageTsx).toContain('badge-super-admin');
      expect(usersPageTsx).toContain('★ Super Admin');
      expect(appCss).toContain('.badge-super-admin');
    });

    it('renders protected account pill in email column', () => {
      expect(usersPageTsx).toContain('super-admin-pill-protected');
      expect(usersPageTsx).toContain('Protected');
      expect(appCss).toContain('.super-admin-pill-protected');
    });

    it('disables the role-change dropdown for the Super Admin account', () => {
      expect(usersPageTsx).toContain('isTargetSuperAdmin');
      expect(usersPageTsx).toContain('value="SUPER_ADMIN"');
      expect(usersPageTsx).toContain('disabled');
      expect(usersPageTsx).toContain('Super Admin role is permanently assigned');
    });

    it('does not render Deactivate or Delete actions for Super Admin', () => {
      expect(usersPageTsx).toContain('isTargetSuperAdmin ? (');
      expect(usersPageTsx).toContain('Protected account: other administrators cannot deactivate, delete');
    });

    it('displays informational explanation of database protection', () => {
      expect(usersPageTsx).toContain('The Super Admin account (<strong>vitcr@vit.ac.in</strong>)');
      expect(usersPageTsx).toContain('cannot be deactivated or deleted');
    });

    it('updates AppLayout header to display Super Admin', () => {
      expect(appLayoutTsx).toContain('getEffectiveRoleLabel(profile)');
    });

    it('updates SettingsPage to reflect Super Admin status', () => {
      expect(settingsPageTsx).toContain('getEffectiveRoleLabel(profile)');
      expect(settingsPageTsx).toContain('Permanent Super Administrator with full, unrestricted administrative access');
    });
  });

  describe('3. Service/API Layer Protection (userService)', () => {
    it('defines isSuperAdmin helper on userService', () => {
      expect(userServiceTs).toContain('isSuperAdmin(userId: string)');
    });

    it('userService.updateUserRole blocks downgrading Super Admin', async () => {
      expect(userServiceTs).toContain('role is permanent and cannot be modified or downgraded');
      // Mock supabase response for isSuperAdmin check
      const spy = vi.spyOn(userService, 'isSuperAdmin').mockResolvedValueOnce(true);
      await expect(userService.updateUserRole(superAdminId, 'RJ')).rejects.toThrow(
        /cannot be modified or downgraded/i,
      );
      spy.mockRestore();
    });

    it('userService.setUserActive blocks deactivating Super Admin', async () => {
      expect(userServiceTs).toContain('is permanently protected and cannot be deactivated');
      const spy = vi.spyOn(userService, 'isSuperAdmin').mockResolvedValueOnce(true);
      await expect(userService.setUserActive(superAdminId, false)).rejects.toThrow(
        /cannot be deactivated/i,
      );
      spy.mockRestore();
    });

    it('userService.deleteUser blocks deleting Super Admin', async () => {
      expect(userServiceTs).toContain('is permanently protected and cannot be deleted');
      const spy = vi.spyOn(userService, 'isSuperAdmin').mockResolvedValueOnce(true);
      await expect(userService.deleteUser(superAdminId)).rejects.toThrow(
        /cannot be deleted/i,
      );
      spy.mockRestore();
    });
  });

  describe('4. Database-Level Security & Trigger Enforcement', () => {
    it('contains migration script with database triggers and RPCs', () => {
      expect(migrationSql).toContain('app.guard_profile_update()');
      expect(migrationSql).toContain('app.guard_profile_delete()');
      expect(migrationSql).toContain('public.delete_user(');
      expect(migrationSql).toContain('public.admin_set_user_password(');
      expect(migrationSql).toContain('vitcr@vit.ac.in');
    });

    it('rejects role modification of Super Admin by other administrator', async () => {
      await expectFailure(
        () =>
          db.asUser(
            otherAdminId,
            `update public.profiles set role = 'RJ' where id = $1`,
            [superAdminId],
          ),
        /Super Admin account .* cannot be modified or downgraded/i,
      );
    });

    it('rejects deactivation of Super Admin by other administrator', async () => {
      await expectFailure(
        () =>
          db.asUser(
            otherAdminId,
            `update public.profiles set active = false where id = $1`,
            [superAdminId],
          ),
        /Super Admin account .* cannot be deactivated/i,
      );
    });

    it('rejects direct profile modification of Super Admin by other administrator', async () => {
      await expectFailure(
        () =>
          db.asUser(
            otherAdminId,
            `update public.profiles set full_name = 'Hacked Admin' where id = $1`,
            [superAdminId],
          ),
        /Other administrators cannot modify the Super Admin account/i,
      );
    });

    it('rejects delete_user RPC call against Super Admin', async () => {
      await expectFailure(
        () =>
          db.asUser(
            otherAdminId,
            `select public.delete_user($1)`,
            [superAdminId],
          ),
        /Super Admin account .* cannot be deleted/i,
      );
    });

    it('rejects direct DELETE on public.profiles for Super Admin', async () => {
      // 1. By another admin: blocked by table permissions
      await expectFailure(
        () =>
          db.asUser(
            otherAdminId,
            `delete from public.profiles where id = $1`,
            [superAdminId],
          ),
        /permission denied|cannot be deleted/i,
      );

      // 2. Even by system/migration role: blocked by profiles_guard_delete trigger
      await expectFailure(
        () => db.sql(`delete from public.profiles where id = $1`, [superAdminId]),
        /Super Admin account .* cannot be deleted/i,
      );
    });

    it('rejects password reset on Super Admin by other administrator', async () => {
      await expectFailure(
        () =>
          db.asUser(
            otherAdminId,
            `select public.admin_set_user_password($1, 'hackedpassword123')`,
            [superAdminId],
          ),
        /Other administrators cannot reset the Super Admin password/i,
      );
    });

    it('preserves normal admin management capabilities for other accounts', async () => {
      // otherAdmin can change regularRj's role to QC
      const updated = await db.asUser<{ role: string }>(
        otherAdminId,
        `update public.profiles set role = 'QC' where id = $1 returning role`,
        [regularRjId],
      );
      expect(updated[0].role).toBe('QC');

      // otherAdmin can deactivate regularRj
      const deactivated = await db.asUser<{ active: boolean }>(
        otherAdminId,
        `update public.profiles set active = false where id = $1 returning active`,
        [regularRjId],
      );
      expect(deactivated[0].active).toBe(false);

      // otherAdmin can reactivate regularRj
      const reactivated = await db.asUser<{ active: boolean }>(
        otherAdminId,
        `update public.profiles set active = true where id = $1 returning active`,
        [regularRjId],
      );
      expect(reactivated[0].active).toBe(true);

      // otherAdmin can change regularRj password
      const pwResult = await db.asUser<{ admin_set_user_password: { email: string } }>(
        otherAdminId,
        `select public.admin_set_user_password($1, 'brandnewpassword123') as admin_set_user_password`,
        [regularRjId],
      );
      expect(pwResult[0].admin_set_user_password.email).toBe('rj-test@vit.ac.in');
    });
  });
});
