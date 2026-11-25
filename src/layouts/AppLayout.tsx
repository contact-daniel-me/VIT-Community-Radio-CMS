import { useEffect } from 'react';
import { Link, NavLink, Outlet } from 'react-router-dom';
import { useAuth } from '@/hooks/useAuth';
import { useTheme } from '@/hooks/useTheme';
import { Logo } from '@/components/site/Logo';
import { InstallAppButton } from '@/components/pwa';
import { can, getEffectiveRoleLabel } from '@/lib/permissions';
import type { UserRole } from '@/types/database';
import { YoyoToast } from '@/components/dashboard/YoyoToast';
import { yoyoNotificationService } from '@/services/yoyoNotificationService';

interface NavItem {
  to: string;
  label: string;
  visible: (role: UserRole) => boolean;
  hasIcon?: boolean;
}

/**
 * One navigation list, filtered by role. Hiding an item is a convenience, not
 * a control: every route and every service call is checked by the database.
 */
const NAV: NavItem[] = [
  { to: '/dashboard', label: 'Dashboard', visible: () => true },
  { to: '/studio/book', label: 'Studio', visible: () => true },
  { to: '/bookings', label: 'Bookings', visible: () => true },
  { to: '/admin/episodes', label: 'Episodes', visible: () => true },
  { to: '/qc', label: 'QC', visible: () => true },
  { to: '/audio', label: 'Audio Library', visible: (role) => can.viewAudioLibrary(role) },
  { to: '/users', label: 'Users', visible: (role) => can.manageUsers(role) },
  { to: '/badges', label: 'Badges', visible: () => true },
  { to: '/feedback', label: 'Feedback & Ideas', visible: (role) => !can.manageFeedback(role) },
  { to: '/settings', label: 'Settings', visible: () => true },
  { to: '/schedule/edit', label: 'Schedule', visible: (role) => can.schedule(role) },
  { to: '/programs', label: 'Programs', visible: (role) => can.manageProgram(role) },
  { to: '/admin/holidays', label: 'Holidays', visible: (role) => can.manageHolidays(role) },
  { to: '/admin/analytics', label: 'Analytics', visible: (role) => can.viewAnalytics(role), hasIcon: true },
];

export function AppLayout() {
  const { profile, signOut } = useAuth();
  const { theme, toggleTheme } = useTheme();

  useEffect(() => {
    if (!profile) return;
    const cleanup = yoyoNotificationService.initActivityWatcher(profile);
    return cleanup;
  }, [profile]);

  if (!profile) return null;

  return (
    <>
      <header className="app-header">
        <div className="app-header-inner app-header-row">
          <Link className="app-brand" to="/" aria-label="VIT Community Radio, public site">
            <Logo size={30} />
            <span className="app-brand-tag">CMS</span>
          </Link>
          <div className="app-user">
            <span>
              {profile.full_name} &middot; {getEffectiveRoleLabel(profile)}
            </span>
            <InstallAppButton />
            <button
              type="button"
              className="small"
              onClick={toggleTheme}
              aria-label={`Switch to ${theme === 'light' ? 'dark' : 'light'} theme`}
            >
              {theme === 'light' ? 'Dark' : 'Light'}
            </button>
            <button type="button" className="small" onClick={() => void signOut()}>
              Sign out
            </button>
          </div>
        </div>
      </header>

      <nav className="app-nav" aria-label="Main">
        <div className="app-nav-inner">
          {NAV.filter((item) => item.visible(profile.role)).map((item) => (
            <NavLink key={item.to} to={item.to} end>
              {item.hasIcon && (
                <svg
                  width="13"
                  height="13"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  style={{ marginRight: '5px', verticalAlign: '-1px' }}
                  aria-hidden="true"
                >
                  <line x1="18" y1="20" x2="18" y2="10" />
                  <line x1="12" y1="20" x2="12" y2="4" />
                  <line x1="6" y1="20" x2="6" y2="14" />
                </svg>
              )}
              {item.label}
            </NavLink>
          ))}
        </div>
      </nav>

      <main className="app-main">
        <Outlet />
      </main>

      <YoyoToast
        key={profile.id}
        userId={profile.id}
        fullName={profile.full_name}
        role={profile.role}
        profileCreatedAt={profile.created_at}
      />
    </>
  );
}
