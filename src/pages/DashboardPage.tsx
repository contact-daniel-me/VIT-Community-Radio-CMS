import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useAsync } from '@/hooks/useAsync';
import { useCurrentUser } from '@/hooks/useAuth';
import { useScheduledTransitionRefresh } from '@/hooks/useScheduledTransitionRefresh';
import { useStationStatus } from '@/hooks/useStationStatus';
import { Banner, FunnyLoading, PublishStatusBadge, UnifiedStatusBadge } from '@/components/ui';
import { AnnouncementsCard } from '@/components/studio/AnnouncementsCard';
import { qcService, resolveEpisodePublishStatus } from '@/services/qcService';
import { announcementService, computeAnnouncementLifecycleStatus } from '@/services/announcementService';
import { episodeService, type EpisodeWithRelations } from '@/services/episodeService';
import { bookingService, type BookingWithPeople } from '@/services/bookingService';
import { scheduleService } from '@/services/scheduleService';
import { dashboardMetricsService, type DashboardMetrics } from '@/services/dashboardMetricsService';
import { isStudioTourBooking, slotStartsAt } from '@/utils/studio';
import { can } from '@/lib/permissions';
import { formatTime, formatDate, formatDateTime, stationDay } from '@/utils/datetime';
import { MetricCard, MetricCardSkeleton, CompactEmptyState, QuickAction, PipelineVisual } from '@/components/ui/DashboardCards';
import { extractFirstName } from '@/services/greetingService';
import { supabase } from '@/lib/supabase';
import type { ContentLifecycleBucket, PublicScheduleRow, AnnouncementRow, ScheduleRow } from '@/types/database';

const CalendarIcon = () => (<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="4" width="18" height="18" rx="2" ry="2"></rect><line x1="16" y1="2" x2="16" y2="6"></line><line x1="8" y1="2" x2="8" y2="6"></line><line x1="3" y1="10" x2="21" y2="10"></line></svg>);
const ClockIcon = () => (<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="10"></circle><polyline points="12 6 12 12 16 14"></polyline></svg>);
const CloudUploadIcon = () => (<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><polyline points="17 8 12 3 7 8"></polyline><line x1="12" y1="3" x2="12" y2="15"></line></svg>);
const CheckCircleIcon = () => (<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"></path><polyline points="22 4 12 14.01 9 11.01"></polyline></svg>);
const PodcastIcon = () => (<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3z"></path><path d="M19 10v2a7 7 0 0 1-14 0v-2"></path><line x1="12" y1="19" x2="12" y2="23"></line><line x1="8" y1="23" x2="16" y2="23"></line></svg>);
const FolderIcon = () => (<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"></path></svg>);
const MusicIcon = () => (<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M9 18V5l12-2v13"></path><circle cx="6" cy="18" r="3"></circle><circle cx="18" cy="16" r="3"></circle></svg>);

function getShowTitle(programName?: string | null, notes?: string | null, episodeTitle?: string | null): string {
  if (episodeTitle?.trim()) return episodeTitle.trim();
  if (notes) {
    const match = notes.match(/^\[(?:Show|Other Show|Special Link|Studio Tour):\s*([^\]]+)\]/i);
    if (match) return match[1].trim();
  }
  return programName ?? 'Studio Session';
}

function SectionLoadingSkeleton({ rows = 3 }: { rows?: number }) {
  return (
    <div className="stack" style={{ gap: '0.75rem', padding: '0.5rem 0' }} aria-hidden="true">
      {Array.from({ length: rows }).map((_, i) => (
        <div key={i} className="row spread align-center" style={{ gap: '1rem' }}>
          <div style={{ flex: 1 }}>
            <div className="episode-skeleton-line" style={{ height: '14px', width: '60%', marginBottom: '6px' }} />
            <div className="episode-skeleton-line" style={{ height: '10px', width: '35%' }} />
          </div>
          <div className="episode-skeleton-line" style={{ height: '24px', width: '64px', borderRadius: '4px' }} />
        </div>
      ))}
    </div>
  );
}

export function DashboardPage() {
  const profile = useCurrentUser();
  const station = useStationStatus();
  const [lifecycleTab, setLifecycleTab] = useState<
    'ALL' | 'DRAFT' | 'NOT_SCHEDULED' | 'SCHEDULED' | 'PUBLISHED' | 'EXPIRED' | 'FAILED'
  >('PUBLISHED');
  const [lifecycleSearch, setLifecycleSearch] = useState('');

  // 1. PRIMARY METRICS & CRITICAL CONTENT (FAST, NON-BLOCKING)
  const primaryDashboard = useAsync(async () => {
    const today = stationDay();

    const [
      pendingQc,
      recentEpisodes,
      myBookings,
      metrics,
      expiringAudio,
      upcomingBookings,
      todaysSchedule,
      totalEpisodesResult,
      pendingRequests,
    ] = await Promise.all([
      can.reviewQC(profile.role) ? qcService.getPendingQC().catch(() => []) : Promise.resolve([]),
      episodeService
        .getEpisodes({
          limit: 5,
          ...(profile.role === 'RJ' ? { mineOnly: profile.id } : {}),
        })
        .catch(() => []),
      bookingService.getMyBookings(profile.id).catch(() => []),
      profile.role === 'RJ'
        ? dashboardMetricsService.getRJMetrics(profile.id).catch(() => ({
            pipeline: { booked: 0, approved: 0, audio_upload: 0, final_upload: 0, qc_done: 0 },
            todays_slots: 0,
            pending_qc: 0,
          }))
        : dashboardMetricsService.getMetrics().catch(() => ({
            pipeline: { booked: 0, approved: 0, audio_upload: 0, final_upload: 0, qc_done: 0 },
            todays_slots: 0,
            pending_qc: 0,
          })),
      dashboardMetricsService.getExpiringRawAudio().catch(() => []),
      bookingService
        .getUpcomingBookings(5, (profile.role === 'RJ' || profile.role === 'QC') ? profile.id : undefined)
        .catch(() => []),
      can.schedule(profile.role)
        ? scheduleService.getTodaySchedule(today).catch(() => [])
        : Promise.resolve([]),
      profile.role === 'RJ'
        ? supabase
            .from('episodes')
            .select('id', { count: 'exact', head: true })
            .eq('created_by', profile.id)
            .then((r) => ({ count: r.count || 0 }), () => ({ count: 0 }))
        : supabase
            .from('episodes')
            .select('id', { count: 'exact', head: true })
            .then((r) => ({ count: r.count || 0 }), () => ({ count: 0 })),
      can.manageProgram(profile.role) ? bookingService.getPendingRequests().catch(() => []) : Promise.resolve([]),
    ]);

    const awaitingUpload = myBookings.filter(
      (b: BookingWithPeople) =>
        b.status !== 'CANCELLED' &&
        !b.episode_id &&
        !isStudioTourBooking(b) &&
        slotStartsAt(b.booking_date, b.start_time.slice(0, 5)).getTime() <= Date.now(),
    );

    const activeUpcoming = upcomingBookings.filter((b: BookingWithPeople) => b.status !== 'CANCELLED');

    return {
      pendingQc,
      recentEpisodes,
      awaitingUpload,
      metrics,
      expiringAudio,
      upcomingBookings: activeUpcoming,
      todaysSchedule,
      totalEpisodes: totalEpisodesResult.count || 0,
      pendingRequests,
    };
  }, [profile.id, profile.role]);

  // 2. CONTENT LIFECYCLE DATA (BOUNDED, LAZILY LOADED & INDEPENDENT)
  const lifecycleData = useAsync(async () => {
    // Bounded fetch: max 25 episodes and 20 announcements (instead of unbounded database dump)
    const [lifecycleEpisodes, lifecycleAnnouncements] = await Promise.all([
      episodeService
        .getEpisodes({
          limit: 25,
          ...(profile.role === 'RJ' ? { mineOnly: profile.id } : {}),
        })
        .catch(() => [] as EpisodeWithRelations[]),
      announcementService.getAllAnnouncements().catch(() => [] as AnnouncementRow[]),
    ]);

    const episodeIds = lifecycleEpisodes.map((e) => e.id);
    const episodeSchedules = await episodeService
      .getEpisodeScheduleSummaries(episodeIds.length > 0 ? episodeIds : undefined)
      .catch(() => new Map());

    return { lifecycleEpisodes, lifecycleAnnouncements, episodeSchedules };
  }, [profile.id, profile.role]);

  const lifecycleItems = useMemo(() => {
    const data = lifecycleData.data;
    if (!data) return [];
    const now = new Date();
    const items: {
      id: string;
      kind: 'Episode' | 'Announcement';
      title: string;
      status: ContentLifecycleBucket;
      scheduledAt: string | null;
      publishedAt: string | null;
      expiresAt: string | null;
      error: string | null;
      to: string;
    }[] = [];

    for (const ep of data.lifecycleEpisodes) {
      if (ep.status === 'ARCHIVED') continue;
      const epSchedules: Pick<ScheduleRow, 'id' | 'episode_id' | 'status' | 'start_time' | 'end_time'>[] =
        data.episodeSchedules.get(ep.id) ?? [];
      const status = resolveEpisodePublishStatus(ep, now, epSchedules);
      if (status === 'ARCHIVED') continue;
      const completedBroadcast = epSchedules.find((s) => s.status === 'COMPLETED');
      const activeBroadcast = epSchedules.find((s) => s.status === 'SCHEDULED' || s.status === 'ON_AIR');
      items.push({
        id: `ep-${ep.id}`,
        kind: 'Episode',
        title: ep.title,
        status,
        scheduledAt: ep.scheduled_at ?? ep.homepage_publish_at ?? activeBroadcast?.start_time ?? null,
        publishedAt:
          ep.published_at ??
          (status === 'PUBLISHED'
            ? (ep.homepage_publish_at ?? completedBroadcast?.end_time ?? completedBroadcast?.start_time ?? ep.reviewed_at ?? ep.updated_at)
            : null),
        expiresAt: ep.expires_at ?? ep.homepage_expires_at ?? null,
        error: ep.publish_error ?? null,
        to: `/admin/episodes/${ep.id}`,
      });
    }

    for (const ann of data.lifecycleAnnouncements) {
      const status = computeAnnouncementLifecycleStatus(ann, now) as ContentLifecycleBucket;
      if (status === 'ARCHIVED') continue;
      items.push({
        id: `ann-${ann.id}`,
        kind: 'Announcement',
        title: ann.title,
        status,
        scheduledAt: ann.scheduled_at,
        publishedAt: ann.published_at,
        expiresAt: ann.expires_at,
        error: ann.publish_error ?? null,
        to: '/announcements',
      });
    }

    return items;
  }, [lifecycleData.data]);

  const lifecycleCounts = useMemo(() => {
    let draft = 0;
    let notScheduled = 0;
    let scheduled = 0;
    let published = 0;
    let expired = 0;
    let failed = 0;
    for (const item of lifecycleItems) {
      if (item.status === 'DRAFT') draft++;
      else if (item.status === 'NOT_SCHEDULED') notScheduled++;
      else if (item.status === 'SCHEDULED') scheduled++;
      else if (item.status === 'PUBLISHED') published++;
      else if (item.status === 'EXPIRED') expired++;
      else if (item.status === 'FAILED') failed++;
    }
    return { all: lifecycleItems.length, draft, notScheduled, scheduled, published, expired, failed };
  }, [lifecycleItems]);

  const visibleLifecycleItems = useMemo(() => {
    const q = lifecycleSearch.trim().toLowerCase();
    return lifecycleItems
      .filter((item) => lifecycleTab === 'ALL' || item.status === lifecycleTab)
      .filter((item) => !q || item.title.toLowerCase().includes(q) || item.kind.toLowerCase().includes(q));
  }, [lifecycleItems, lifecycleTab, lifecycleSearch]);

  const boundaryTimestamps = useMemo(
    () => lifecycleItems.flatMap((i) => [i.scheduledAt, i.expiresAt]),
    [lifecycleItems],
  );
  useScheduledTransitionRefresh(boundaryTimestamps, () => {
    void lifecycleData.reload();
  });

  const todayStr = new Intl.DateTimeFormat('en-IN', {
    weekday: 'long',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  }).format(new Date());

  const isPrimaryLoading = primaryDashboard.loading && !primaryDashboard.data;
  const metrics: DashboardMetrics = primaryDashboard.data?.metrics ?? {
    pipeline: { booked: 0, approved: 0, audio_upload: 0, final_upload: 0, qc_done: 0 },
    todays_slots: 0,
    pending_qc: 0,
  };
  const awaitingUpload = primaryDashboard.data?.awaitingUpload ?? [];
  const upcomingBookings = primaryDashboard.data?.upcomingBookings ?? [];
  const todaysSchedule = primaryDashboard.data?.todaysSchedule ?? [];
  const pendingRequests = primaryDashboard.data?.pendingRequests ?? [];
  const recentEpisodes = primaryDashboard.data?.recentEpisodes ?? [];
  const pendingQc = primaryDashboard.data?.pendingQc ?? [];
  const expiringAudio = primaryDashboard.data?.expiringAudio ?? [];
  const totalEpisodes = primaryDashboard.data?.totalEpisodes ?? 0;

  const firstName = extractFirstName(profile.full_name);

  const showSchedule = can.schedule(profile.role);
  const showPendingQc = can.reviewQC(profile.role);

  const scheduleSpanClass = showPendingQc
    ? 'dash-span-12 dash-md-6 dash-lg-3'
    : 'dash-span-12 dash-md-5 dash-lg-4';
  const bookingsSpanClass =
    showSchedule && showPendingQc
      ? 'dash-span-12 dash-md-6 dash-lg-5'
      : showSchedule
        ? 'dash-span-12 dash-md-7 dash-lg-8'
        : showPendingQc
          ? 'dash-span-12 dash-md-7 dash-lg-7'
          : 'dash-span-12';
  const pendingQcSpanClass = showSchedule
    ? 'dash-span-12 dash-md-12 dash-lg-4'
    : 'dash-span-12 dash-md-5 dash-lg-5';

  return (
    <div className="dash-shell">
      {/* 1. WELCOME HEADER */}
      <header className="dash-header">
        <div className="dash-header-welcome">
          <h1 className="dash-title">Good day, {firstName}</h1>
          <p className="muted dash-subtitle">
            Here's what's happening at VIT Community Radio today.
          </p>
        </div>

        <div className="dash-header-meta">
          <div className="dash-date-block">
            <svg
              width="28"
              height="28"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
              strokeLinejoin="round"
              style={{ opacity: 0.78, flexShrink: 0 }}
            >
              <rect x="3" y="4" width="18" height="18" rx="2" ry="2"></rect>
              <line x1="16" y1="2" x2="16" y2="6"></line>
              <line x1="8" y1="2" x2="8" y2="6"></line>
              <line x1="3" y1="10" x2="21" y2="10"></line>
            </svg>
            <div>
              <div style={{ fontWeight: 650, fontSize: '0.94rem', color: 'var(--ink)' }}>{todayStr}</div>
              <div className="small muted">{formatTime(new Date().toISOString())} (IST)</div>
            </div>
          </div>

          <div className="dash-quote-block">
            <div>"Radio connects hearts"</div>
            <div className="small muted">&ndash; VIT Community Radio</div>
          </div>
        </div>
      </header>

      {station.error && <Banner>{station.error}</Banner>}
      {primaryDashboard.error && (
        <Banner>
          Some dashboard metrics could not be loaded. Showing cached status.{' '}
          <button
            type="button"
            onClick={() => void primaryDashboard.reload()}
            style={{ textDecoration: 'underline', background: 'none', border: 'none', cursor: 'pointer' }}
          >
            Retry
          </button>
        </Banner>
      )}

      {/* UPLOAD NUDGE */}
      {awaitingUpload.length > 0 && (
        <section className="card fade-in metric-pink dash-nudge">
          <div className="dash-row-main">
            <h2 style={{ margin: '0 0 0.15rem', fontSize: '1rem' }}>
              {awaitingUpload.length === 1
                ? 'One session is waiting for its recording'
                : `${awaitingUpload.length} sessions are waiting for their recordings`}
            </h2>
            <p className="small" style={{ opacity: 0.9, margin: 0 }}>
              {awaitingUpload
                .slice(0, 3)
                .map((b: BookingWithPeople) => `${getShowTitle(b.program?.name, b.notes)} (${b.reference})`)
                .join(', ')}
              {awaitingUpload.length > 3 ? ' and more' : ''}
            </p>
          </div>
          <Link to="/bookings" className="button primary small" style={{ flexShrink: 0, whiteSpace: 'nowrap' }}>
            Upload audio
          </Link>
        </section>
      )}

      {/* 2. STATISTICS CARDS ROW */}
      <section className="dash-metrics-grid" aria-label="Station overview statistics">
        {isPrimaryLoading ? (
          <>
            <MetricCardSkeleton />
            <MetricCardSkeleton />
            <MetricCardSkeleton />
            <MetricCardSkeleton />
            <MetricCardSkeleton />
            <MetricCardSkeleton />
          </>
        ) : (
          <>
            <MetricCard
              title="Today's Slots"
              value={metrics.todays_slots}
              status="booked"
              icon={<CalendarIcon />}
              to="/bookings"
            />
            {can.manageProgram(profile.role) && (
              <MetricCard
                title="Pending Requests"
                value={pendingRequests.length}
                status="qc"
                icon={<ClockIcon />}
                to="/bookings"
              />
            )}
            <MetricCard
              title="Pending QC"
              value={metrics.pending_qc}
              status="approved"
              icon={<ClockIcon />}
              to={can.reviewQC(profile.role) ? '/qc' : '/admin/episodes'}
            />
            <MetricCard
              title="Final Uploaded"
              value={metrics.pipeline.final_upload}
              status="final"
              icon={<CloudUploadIcon />}
              to="/admin/episodes"
            />
            <MetricCard
              title="QC Done"
              value={metrics.pipeline.qc_done}
              status="qc"
              icon={<CheckCircleIcon />}
              to="/admin/episodes"
            />
            <MetricCard
              title="Total Episodes"
              value={totalEpisodes}
              status="total"
              icon={<PodcastIcon />}
              to="/admin/episodes"
            />
          </>
        )}
      </section>

      {/* 3. STATION ANNOUNCEMENTS & PRODUCTION PIPELINE */}
      <div className="dash-grid dash-grid--row">
        <div className="dash-span-12 dash-lg-5">
          <AnnouncementsCard />
        </div>
        <div className="dash-span-12 dash-lg-7">
          {isPrimaryLoading ? (
            <section className="card dash-card">
              <div className="episode-skeleton-line" style={{ height: '18px', width: '35%', marginBottom: '1rem' }} />
              <SectionLoadingSkeleton rows={2} />
            </section>
          ) : (
            <PipelineVisual metrics={metrics.pipeline} />
          )}
        </div>
      </div>

      {/* 4. TODAY'S SCHEDULE, UPCOMING BOOKINGS & PENDING QC */}
      <div className="dash-grid">
        {showSchedule && (
          <section className={`card fade-in dash-card ${scheduleSpanClass}`}>
            <div className="dash-card-head">
              <h2 className="dash-card-title">Today's Schedule</h2>
              <Link to="/schedule" className="dash-card-link">
                View full schedule &rarr;
              </Link>
            </div>
            {isPrimaryLoading ? (
              <SectionLoadingSkeleton rows={3} />
            ) : todaysSchedule.length === 0 ? (
              <CompactEmptyState message="Nothing scheduled today." actionText="Book a studio slot" actionLink="/bookings" />
            ) : (
              <div className="dash-list">
                {todaysSchedule.slice(0, 5).map((slot: PublicScheduleRow) => {
                  const title = slot.program_name ?? 'Live Broadcast';
                  return (
                    <div key={slot.id} className="dash-row">
                      <div className="dash-row-main">
                        <div className="dash-row-meta">
                          {formatTime(slot.start_time)} &ndash; {formatTime(slot.end_time)}
                        </div>
                        <strong className="dash-row-title" title={title}>
                          {title}
                        </strong>
                        {slot.episode_title && (
                          <div className="dash-row-sub" title={slot.episode_title}>
                            {slot.episode_title}
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        )}

        <section className={`card fade-in dash-card ${bookingsSpanClass}`}>
          <div className="dash-card-head">
            <h2 className="dash-card-title">Upcoming Bookings</h2>
            <Link to="/bookings" className="dash-card-link">
              View all &rarr;
            </Link>
          </div>
          {isPrimaryLoading ? (
            <SectionLoadingSkeleton rows={4} />
          ) : upcomingBookings.length === 0 ? (
            <CompactEmptyState message="No upcoming bookings." />
          ) : (
            <div className="dash-booking-list">
              {upcomingBookings.map((b: BookingWithPeople) => {
                const showTitle = getShowTitle(b.program?.name, b.notes, b.episode?.title);
                const dateLabel = formatDate(b.booking_date);
                const startLabel = formatTime(b.booking_date + 'T' + b.start_time);
                const endLabel = formatTime(b.booking_date + 'T' + b.end_time);

                return (
                  <div key={b.id} className="dash-booking-row">
                    <div className="dash-booking-main">
                      <div className="dash-booking-meta">
                        {dateLabel} &middot; {startLabel} &ndash; {endLabel}
                      </div>
                      <strong className="dash-booking-title" title={showTitle}>
                        {showTitle}
                      </strong>
                      {b.episode && (
                        <div className="dash-booking-sub">{b.episode.status}</div>
                      )}
                    </div>
                    <div className="dash-booking-actions">
                      <UnifiedStatusBadge booking={b} episode={b.episode} />
                      <Link to="/bookings" className="btn btn-outline small dash-manage-btn">
                        Manage
                      </Link>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {showPendingQc && (
          <section className={`card fade-in dash-card ${pendingQcSpanClass}`}>
            <div className="dash-card-head">
              <h2 className="dash-card-title">Pending QC</h2>
              <Link to="/qc" className="dash-card-link">
                Review all &rarr;
              </Link>
            </div>
            {isPrimaryLoading ? (
              <SectionLoadingSkeleton rows={3} />
            ) : pendingQc.length === 0 ? (
              <CompactEmptyState message="QC Done is clear" />
            ) : (
              <div className="dash-list">
                {pendingQc.slice(0, 4).map((ep: EpisodeWithRelations) => (
                  <div key={ep.id} className="dash-row">
                    <div className="dash-row-lead">
                      <div className="dash-mini-icon">
                        <MusicIcon />
                      </div>
                      <div className="dash-row-main">
                        <Link to={`/admin/episodes/${ep.id}`} className="dash-row-title dash-row-link" title={ep.title}>
                          {ep.title}
                        </Link>
                        <div className="dash-row-meta">
                          {formatDate(ep.created_at)} &middot;{' '}
                          {ep.duration_seconds
                            ? new Date(ep.duration_seconds * 1000).toISOString().substr(11, 8)
                            : '--:--:--'}
                        </div>
                      </div>
                    </div>
                    <div className="dash-row-actions">
                      <UnifiedStatusBadge episode={ep} />
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        )}
      </div>

      {/* 5. QUICK ACTIONS (COMPACT HORIZONTAL GROUP) */}
      <section className="card fade-in dash-card" aria-label="Quick actions">
        <div className="dash-card-head" style={{ marginBottom: '0.6rem' }}>
          <h2 className="dash-card-title">Quick Actions</h2>
        </div>
        <div className="dash-quick-grid">
          <QuickAction to="/bookings" label="Book Studio" icon={<CalendarIcon />} colorClass="metric-red" />
          <QuickAction to="/bookings" label="Upload Audio" icon={<CloudUploadIcon />} colorClass="metric-pink" />
          <QuickAction to="/admin/episodes" label="Final Uploaded" icon={<FolderIcon />} colorClass="metric-pink" />
          {showPendingQc && (
            <QuickAction to="/qc" label="Review QC" icon={<CheckCircleIcon />} colorClass="metric-green" />
          )}
          <QuickAction to="/admin/episodes" label="Manage Episodes" icon={<MusicIcon />} colorClass="metric-purple" />
        </div>
      </section>

      {/* 6. RECENT EPISODES & STORAGE & RETENTION */}
      <div className="dash-grid">
        <section className="card fade-in dash-card dash-span-12 dash-md-7 dash-lg-8">
          <div className="dash-card-head">
            <h2 className="dash-card-title">Recent Episodes</h2>
            <Link to="/admin/episodes" className="dash-card-link">
              View all &rarr;
            </Link>
          </div>
          {isPrimaryLoading ? (
            <SectionLoadingSkeleton rows={4} />
          ) : recentEpisodes.length === 0 ? (
            <CompactEmptyState message="No recent episodes." />
          ) : (
            <div className="dash-list">
              {recentEpisodes.map((ep: EpisodeWithRelations) => (
                <div key={ep.id} className="dash-row">
                  <div className="dash-row-main">
                    <Link
                      to={`/admin/episodes/${ep.id}`}
                      className="dash-row-title dash-row-link"
                      title={ep.title}
                    >
                      {ep.title}
                    </Link>
                    <div className="dash-row-meta">
                      {formatDate(ep.created_at)} &middot;{' '}
                      {ep.duration_seconds
                        ? new Date(ep.duration_seconds * 1000).toISOString().substr(11, 8)
                        : '--:--:--'}
                    </div>
                  </div>
                  <div className="dash-row-actions">
                    <UnifiedStatusBadge episode={ep} />
                    <Link to={`/admin/episodes/${ep.id}`} className="btn btn-outline small dash-manage-btn">
                      Manage
                    </Link>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        {expiringAudio.length > 0 ? (
          <section className="card fade-in dash-card dash-retention-warn dash-span-12 dash-md-5 dash-lg-4">
            <div className="dash-card-head" style={{ marginBottom: '0.5rem' }}>
              <h2 className="dash-card-title">Storage &amp; Retention</h2>
            </div>
            <div className="small" style={{ color: 'var(--warn)', fontWeight: 650, marginBottom: '0.3rem' }}>
              ⚠ {expiringAudio.length} raw audio files expire within 7 days
            </div>
            <p className="muted small" style={{ margin: '0 0 0.85rem', lineHeight: 1.45 }}>
              Raw files are automatically deleted after 30 days.
            </p>
            <Link to="/admin/episodes" className="btn btn-outline small" style={{ width: '100%', justifyContent: 'center' }}>
              View Episodes &rarr;
            </Link>
          </section>
        ) : (
          <section className="card fade-in dash-card dash-span-12 dash-md-5 dash-lg-4">
            <div className="dash-card-head" style={{ marginBottom: '0.5rem' }}>
              <h2 className="dash-card-title">Storage &amp; Retention</h2>
            </div>
            <p className="muted small" style={{ margin: 0, lineHeight: 1.45 }}>
              All raw audio files are within their 30-day retention period.
            </p>
          </section>
        )}
      </div>

      {/* 7. CONTENT PUBLISHING LIFECYCLE (FULL WIDTH) */}
      <section className="card fade-in dash-card">
        <div className="row spread wrap align-center" style={{ gap: '0.75rem', marginBottom: '1rem' }}>
          <div>
            <h2 style={{ margin: '0 0 0.2rem', fontSize: '1.15rem' }}>Content Publishing Lifecycle</h2>
            <p className="small muted" style={{ margin: 0 }}>
              Draft &rarr; Not Scheduled &rarr; Scheduled &rarr; Published &rarr; Expired tracking across episodes and
              announcements.
            </p>
          </div>
          <input
            type="search"
            value={lifecycleSearch}
            onChange={(e) => setLifecycleSearch(e.target.value)}
            placeholder="Search content..."
            aria-label="Search publishing lifecycle content"
            style={{
              padding: '0.4rem 0.65rem',
              borderRadius: 'var(--r-sm)',
              border: '1px solid var(--line)',
              fontSize: '0.88rem',
              minWidth: '210px',
            }}
          />
        </div>

        <div className="tabs-nav-wrap" style={{ marginBottom: '1rem' }}>
          <div className="tabs" role="tablist" aria-label="Content publishing lifecycle sections" style={{ margin: 0 }}>
            {(
              [
                { key: 'DRAFT', label: 'Draft', count: lifecycleCounts.draft },
                { key: 'NOT_SCHEDULED', label: 'Not Scheduled', count: lifecycleCounts.notScheduled },
                { key: 'SCHEDULED', label: 'Scheduled', count: lifecycleCounts.scheduled },
                { key: 'PUBLISHED', label: 'Published', count: lifecycleCounts.published },
                { key: 'EXPIRED', label: 'Expired', count: lifecycleCounts.expired },
                { key: 'FAILED', label: 'Failed', count: lifecycleCounts.failed },
                { key: 'ALL', label: 'All', count: lifecycleCounts.all },
              ] as const
            ).map((item) => (
              <button
                key={item.key}
                type="button"
                role="tab"
                aria-selected={lifecycleTab === item.key}
                className={`tab ${lifecycleTab === item.key ? 'is-active' : ''}`}
                onClick={() => setLifecycleTab(item.key)}
              >
                {item.label}
                <span className="tab-count">{item.count}</span>
              </button>
            ))}
          </div>
        </div>

        {lifecycleData.loading && !lifecycleData.data ? (
          <FunnyLoading label="Loading publishing lifecycle records..." category="radio" />
        ) : visibleLifecycleItems.length === 0 ? (
          <CompactEmptyState message="No content items in this lifecycle stage." />
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Content</th>
                  <th>Type</th>
                  <th>Status</th>
                  <th>Timeline / Details</th>
                  <th style={{ textAlign: 'right' }}>Action</th>
                </tr>
              </thead>
              <tbody>
                {visibleLifecycleItems.slice(0, 12).map((item) => (
                  <tr key={item.id}>
                    <td>
                      <Link to={item.to} style={{ fontWeight: 600 }}>
                        {item.title}
                      </Link>
                    </td>
                    <td className="small muted">{item.kind}</td>
                    <td>
                      <PublishStatusBadge status={item.status} />
                    </td>
                    <td className="small">
                      {item.status === 'FAILED' && (
                        <span style={{ color: 'var(--accent)' }}>{item.error ?? 'Publishing failed'}</span>
                      )}
                      {item.status === 'PUBLISHED' && (
                        <span>
                          Published {item.publishedAt ? formatDateTime(item.publishedAt) : '--'}
                          {item.expiresAt ? (
                            <span className="muted"> &middot; Expires {formatDateTime(item.expiresAt)}</span>
                          ) : (
                            <span className="muted"> &middot; No expiry</span>
                          )}
                        </span>
                      )}
                      {item.status === 'SCHEDULED' && (
                        <span>
                          Scheduled for {item.scheduledAt ? formatDateTime(item.scheduledAt) : '--'}
                          {item.expiresAt && (
                            <span className="muted"> &middot; Expires {formatDateTime(item.expiresAt)}</span>
                          )}
                        </span>
                      )}
                      {item.status === 'EXPIRED' && (
                        <span>
                          Expired {item.expiresAt ? formatDateTime(item.expiresAt) : '--'}
                          {item.publishedAt && (
                            <span className="muted"> &middot; Published {formatDateTime(item.publishedAt)}</span>
                          )}
                        </span>
                      )}
                      {item.status === 'NOT_SCHEDULED' && (
                        <span className="muted">QC approved &middot; Ready to schedule or publish</span>
                      )}
                      {item.status === 'DRAFT' && (
                        <span className="muted">Saved draft or awaiting QC approval</span>
                      )}
                    </td>
                    <td style={{ textAlign: 'right' }}>
                      <Link to={item.to} className="btn btn-outline small">
                        Open
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
