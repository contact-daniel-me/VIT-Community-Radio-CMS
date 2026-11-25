import { useMemo, useState } from 'react';
import { useAsync } from '@/hooks/useAsync';
import { useCurrentUser } from '@/hooks/useAuth';
import { useSuccessFeedback } from '@/hooks/useSuccessFeedback';
import { Banner, ConfirmButton, Empty, Loading, PageHeader } from '@/components/ui';
import { userService } from '@/services/userService';
import { activityService, describeAction, describeSubject } from '@/services/activityService';
import { ROLE_LABELS, ROLE_SUMMARY, isSuperAdmin } from '@/lib/permissions';
import { errorMessage } from '@/lib/errors';
import { formatDate, formatRelative } from '@/utils/datetime';
import { EditUserPasswordDialog } from '@/components/admin/EditUserPasswordDialog';
import type { ProfileRow, UserRole } from '@/types/database';

const ROLES: UserRole[] = ['ADMIN', 'PRODUCER', 'RJ', 'QC'];

export type UserFilterTab = 'ALL' | 'ADMIN' | 'PRODUCER' | 'RJ' | 'QC';

export interface UserRoleTabDef {
  key: UserFilterTab;
  label: string;
  role?: UserRole;
}

export const USER_ROLE_TABS: UserRoleTabDef[] = [
  { key: 'ALL', label: 'All Users' },
  { key: 'ADMIN', label: 'Administrators', role: 'ADMIN' },
  { key: 'PRODUCER', label: 'Producers', role: 'PRODUCER' },
  { key: 'RJ', label: 'Radio Jockeys', role: 'RJ' },
  { key: 'QC', label: 'Quality Control', role: 'QC' },
];

export function UsersPage() {
  const profile = useCurrentUser();
  const users = useAsync(() => userService.getUsers(), []);
  const activity = useAsync(() => activityService.getRecentActivity(20), []);

  const [roleFilter, setRoleFilter] = useState<UserFilterTab>('ALL');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [passwordUser, setPasswordUser] = useState<ProfileRow | null>(null);
  const { notifyApproval, notifySave } = useSuccessFeedback();

  const changeRole = async (userId: string, role: UserRole) => {
    setError(null);
    setNotice(null);
    try {
      await userService.updateUserRole(userId, role);
      setNotice('Role updated.');
      notifySave({ title: 'Role updated', detail: ROLE_LABELS[role], dedupeKey: `user-role:${userId}:${role}` });
      await Promise.all([users.reload(), activity.reload()]);
    } catch (cause) {
      setError(errorMessage(cause));
    }
  };

  const toggleActive = async (userId: string, active: boolean) => {
    setError(null);
    setNotice(null);
    const target = (users.data ?? []).find((u) => u.id === userId);
    const isPendingApproval = active && target && !target.active && !target.approved_at;
    try {
      await userService.setUserActive(userId, active);
      setNotice(
        active
          ? 'Account activated. They can sign in now.'
          : 'Account deactivated. Their access stops immediately.',
      );
      if (isPendingApproval) {
        notifyApproval({
          title: 'Account approved & activated',
          detail: target.full_name,
          dedupeKey: `approve-user:${userId}`,
        });
      } else {
        notifySave({
          title: active ? 'Account activated' : 'Account deactivated',
          detail: target?.full_name,
          dedupeKey: `user-active:${userId}:${active}`,
        });
      }
      await Promise.all([users.reload(), activity.reload()]);
    } catch (cause) {
      setError(errorMessage(cause));
    }
  };

  /**
   * Permanent removal, for the accounts an open registration form collects by
   * accident: typos, duplicates, people who never came back.
   *
   * No pre-check runs here. The database refuses an account that has station
   * records and says exactly what is attached, so the refusal is shown as-is
   * rather than second-guessed in the browser.
   */
  const removeUser = async (userId: string) => {
    setError(null);
    setNotice(null);
    try {
      const removed = await userService.deleteUser(userId);
      setNotice(`${removed.full_name} (${removed.email}) has been permanently deleted.`);
      notifySave({
        title: 'User deleted',
        detail: removed.full_name,
        dedupeKey: `user-delete:${userId}`,
      });
      await Promise.all([users.reload(), activity.reload()]);
    } catch (cause) {
      setError(errorMessage(cause));
    }
  };

  // Never activated = still waiting. Activated then switched off = removed.
  const allUsers = users.data ?? [];
  const pending = allUsers.filter((u) => !u.active && !u.approved_at);

  const counts = useMemo(() => {
    return {
      ALL: allUsers.length,
      ADMIN: allUsers.filter((u) => u.role === 'ADMIN').length,
      PRODUCER: allUsers.filter((u) => u.role === 'PRODUCER').length,
      RJ: allUsers.filter((u) => u.role === 'RJ').length,
      QC: allUsers.filter((u) => u.role === 'QC').length,
    };
  }, [allUsers]);

  const filteredUsers = useMemo(() => {
    return allUsers
      .filter((u) => {
        if (roleFilter !== 'ALL' && u.role !== roleFilter) return false;
        if (!searchQuery.trim()) return true;
        const q = searchQuery.toLowerCase();
        const isSuper = isSuperAdmin(u);
        const roleLabel = (isSuper ? 'super admin' : (ROLE_LABELS[u.role] ?? '')).toLowerCase();
        return (
          u.full_name.toLowerCase().includes(q) ||
          u.email.toLowerCase().includes(q) ||
          u.role.toLowerCase().includes(q) ||
          roleLabel.includes(q) ||
          (isSuper && (q.includes('super') || q.includes('vitcr')))
        );
      })
      .sort((a, b) => {
        const aPending = !a.active && !a.approved_at ? 0 : 1;
        const bPending = !b.active && !b.approved_at ? 0 : 1;
        return aPending - bPending || a.full_name.localeCompare(b.full_name);
      });
  }, [allUsers, roleFilter, searchQuery]);

  return (
    <>
      <PageHeader
        title="Users"
        description="Every account registered with the station, and what each can do."
      />

      <Banner>{error}</Banner>
      <Banner kind="success">{notice}</Banner>
      {pending.length > 0 && (
        <Banner kind="info">
          <strong>
            {pending.length} access request{pending.length === 1 ? '' : 's'} waiting.
          </strong>{' '}
          {pending.map((u) => u.full_name).join(', ')} registered and cannot see anything until
          you activate them. Set the right role first, then press Activate.
        </Banner>
      )}

      {/* Role filter tab navigation and search bar */}
      <div
        className="row spread align-center wrap"
        style={{ gap: '1rem', marginBottom: '1rem' }}
      >
        <div
          className="tabs"
          role="tablist"
          aria-label="Filter users by role"
          style={{ margin: 0 }}
        >
          {USER_ROLE_TABS.map((tab) => {
            const isActive = roleFilter === tab.key;
            return (
              <button
                key={tab.key}
                role="tab"
                type="button"
                aria-selected={isActive}
                className={`tab ${isActive ? 'is-active' : ''}`}
                onClick={() => setRoleFilter(tab.key)}
              >
                {tab.label}
                <span className="tab-count">{counts[tab.key]}</span>
              </button>
            );
          })}
        </div>
        <div style={{ flex: '1 1 260px', maxWidth: '380px' }}>
          <input
            type="search"
            placeholder="Search users..."
            aria-label="Search users"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            style={{ width: '100%' }}
          />
        </div>
      </div>

      <section className="card">
        {users.loading ? (
          <Loading />
        ) : users.error ? (
          <Banner>{users.error}</Banner>
        ) : filteredUsers.length === 0 ? (
          <Empty>
            {searchQuery.trim()
              ? `No users found matching "${searchQuery}".`
              : roleFilter === 'ALL'
                ? 'No registered users found.'
                : `No users currently assigned to ${
                    USER_ROLE_TABS.find((t) => t.key === roleFilter)?.label ?? 'this role'
                  }.`}
          </Empty>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Email</th>
                  <th>Role</th>
                  <th>Joined</th>
                  <th>Status</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {filteredUsers.map((user) => {
                  const isSelf = user.id === profile.id;
                  const isTargetSuperAdmin = isSuperAdmin(user);
                  return (
                    <tr key={user.id}>
                      <td>
                        <div style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem', flexWrap: 'wrap' }}>
                          <span style={{ fontWeight: isTargetSuperAdmin ? 600 : 'normal' }}>
                            {user.full_name}
                          </span>
                          {isSelf && <span className="muted small"> (you)</span>}
                          {isTargetSuperAdmin && (
                            <span
                              className="badge badge-super-admin"
                              style={{ fontSize: '0.72rem', padding: '0.12rem 0.45rem' }}
                              title="Permanent Super Administrator"
                            >
                              ★ Super Admin
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="small">
                        {user.email}
                        {isTargetSuperAdmin && (
                          <span
                            className="super-admin-pill-protected"
                            style={{ marginLeft: '0.45rem' }}
                            title="Protected Super Admin account"
                          >
                            Protected
                          </span>
                        )}
                      </td>
                      <td>
                        {isTargetSuperAdmin ? (
                          <select
                            value="SUPER_ADMIN"
                            disabled
                            aria-label={`Role for ${user.full_name} (Super Admin - Protected)`}
                            style={{
                              width: 'auto',
                              fontWeight: 600,
                              color: '#7c3aed',
                              borderColor: '#7c3aed',
                              backgroundColor: 'var(--surface-sunken)',
                              cursor: 'not-allowed',
                            }}
                            title="Super Admin role is permanently assigned and cannot be changed or downgraded"
                          >
                            <option value="SUPER_ADMIN">★ Super Admin</option>
                          </select>
                        ) : (
                          <select
                            value={user.role}
                            disabled={isSelf}
                            aria-label={`Role for ${user.full_name}`}
                            onChange={(e) => void changeRole(user.id, e.target.value as UserRole)}
                            style={{ width: 'auto' }}
                          >
                            {ROLES.map((role) => (
                              <option key={role} value={role}>
                                {ROLE_LABELS[role]}
                              </option>
                            ))}
                          </select>
                        )}
                      </td>
                      <td className="small muted">{formatDate(user.created_at)}</td>
                      <td>
                        {user.active ? (
                          <span className="badge badge-green">Active</span>
                        ) : user.approved_at ? (
                          <span className="badge badge-grey">Deactivated</span>
                        ) : (
                          <span className="badge badge-amber">Pending approval</span>
                        )}
                      </td>
                      <td className="actions">
                        {isTargetSuperAdmin ? (
                          <>
                            {isSelf ? (
                              <button
                                type="button"
                                className="small secondary"
                                onClick={() => setPasswordUser(user)}
                                title={`Edit password for ${user.full_name}`}
                              >
                                Password
                              </button>
                            ) : (
                              <span
                                className="badge badge-grey small"
                                style={{ fontSize: '0.72rem', opacity: 0.9 }}
                                title="Protected account: other administrators cannot deactivate, delete, or modify this account"
                              >
                                Protected
                              </span>
                            )}
                          </>
                        ) : (
                          <>
                            <button
                              type="button"
                              className="small secondary"
                              onClick={() => setPasswordUser(user)}
                              title={`Edit password for ${user.full_name}`}
                            >
                              Password
                            </button>
                            {!isSelf && (
                              <>
                                <ConfirmButton
                                  className="small"
                                  confirmLabel={user.active ? 'Deactivate?' : 'Activate?'}
                                  onConfirm={() => void toggleActive(user.id, !user.active)}
                                >
                                  {user.active
                                    ? 'Deactivate'
                                    : user.approved_at
                                      ? 'Activate'
                                      : 'Approve'}
                                </ConfirmButton>
                                <ConfirmButton
                                  className="small danger-action"
                                  confirmLabel="Delete for good?"
                                  onConfirm={() => void removeUser(user.id)}
                                >
                                  Delete
                                </ConfirmButton>
                              </>
                            )}
                          </>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        <p className="small muted" style={{ marginTop: '0.6rem' }}>
          The Super Admin account (<strong>vitcr@vit.ac.in</strong>) has permanent, unrestricted administrative access and is protected in the database &mdash;
          its role cannot be modified or downgraded, and the account cannot be deactivated or deleted by any administrator.
        </p>
        <p className="small muted" style={{ marginTop: '0.35rem' }}>
          You cannot change your own role, deactivate yourself or delete your own account &mdash;
          those rules are enforced in the database, so the station can never be locked out.
        </p>
        <p className="small muted" style={{ marginTop: '0.35rem' }}>
          <strong>Deactivate</strong> stops someone signing in but keeps them and their work on the
          record &mdash; use it for anyone who has presented, recorded or booked the studio.{' '}
          <strong>Delete</strong> removes the account for good and only works when nothing is
          attached to it, which makes it the right tool for duplicate or mistaken registrations. The
          deletion itself is kept in the activity log.
        </p>
      </section>

      <section className="card">
        <h2>What each role can do</h2>
        <div className="stack small">
          <div className="list-item">
            <strong style={{ color: '#7c3aed' }}>★ Super Admin</strong> &middot;{' '}
            <span className="muted">Permanent highest-privileged account for VIT Community Radio (vitcr@vit.ac.in). Unrestricted administrative access across all CMS functions with database-enforced protection.</span>
          </div>
          {ROLES.map((role) => (
            <div key={role} className="list-item">
              <strong>{ROLE_LABELS[role]}</strong> &middot;{' '}
              <span className="muted">{ROLE_SUMMARY[role]}</span>
            </div>
          ))}
        </div>
      </section>

      <section className="card">
        <div className="row spread align-center" style={{ marginBottom: '1rem' }}>
          <h2 style={{ margin: 0 }}>Activity log</h2>
          <ConfirmButton
            className="small danger outline"
            confirmLabel="Are you sure you want to clear? This cannot be undone."
            onConfirm={async () => {
              try {
                await activityService.clearAllActivity();
                await activity.reload();
              } catch (e) {
                setError(errorMessage(e));
              }
            }}
          >
            Clear log
          </ConfirmButton>
        </div>
        {activity.loading ? (
          <Loading />
        ) : (
          <div className="stack small">
            {(activity.data ?? []).map((entry) => (
              <div key={entry.id} className="list-item">
                <strong>{entry.user?.full_name ?? 'System'}</strong> {describeAction(entry.action)}{' '}
                <span className="muted">{describeSubject(entry)}</span>
                <span className="muted"> &middot; {formatRelative(entry.created_at)}</span>
              </div>
            ))}
          </div>
        )}
      </section>

      {passwordUser && (
        <EditUserPasswordDialog
          user={passwordUser}
          onClose={() => setPasswordUser(null)}
          onSuccess={(msg) => {
            setNotice(msg);
            notifySave({ title: 'Password updated', detail: passwordUser.full_name, dedupeKey: `user-pw:${passwordUser.id}` });
            void activity.reload();
          }}
        />
      )}
    </>
  );
}
