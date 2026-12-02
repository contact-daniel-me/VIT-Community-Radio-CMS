import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useAsync } from '@/hooks/useAsync';
import { useAuth } from '@/hooks/useAuth';
import { StudioCalendar, StudioDayList } from '@/components/studio/StudioCalendar';
import { BookingDialog } from '@/components/studio/BookingDialog';
import { BookingManageDialog } from '@/components/studio/BookingManageDialog';
import { BookingNotesDialog } from '@/components/studio/BookingNotesDialog';
import { FunnyLoading, UnifiedStatusBadge } from '@/components/ui';
import { bookingService, type BookingWithPeople } from '@/services/bookingService';
import { can } from '@/lib/permissions';
import type { CalendarSlot } from '@/utils/studio';
import {
  STUDIOS,
  addDays,
  addMonths,
  addYears,
  extractBookingScript,
  formatBookingDate,
  formatSlotTime,
  getDisplayNotes,
  getDisplayShowName,
  getStudioLabel,
  getStudioShortLabel,
  hasStudioConflict,
  isoDate,
  mondayOf,
  normalizeStudioId,
  weekdaysFrom,
  type StudioFilter,
  type StudioId,
  type StudioSlotEntry,
} from '@/utils/studio';

interface SelectedSlot {
  date: string;
  start: string;
  end: string;
  studioName: StudioId;
  existingBooking?: BookingWithPeople | null;
}

interface PromptState {
  slot: CalendarSlot;
  studio: StudioSlotEntry;
}

/**
 * The studio calendar and historical bookings overview.
 *
 * Supports three independent studios (Studio 1, Studio 2, Studio 3), per-studio
 * filtering, administrator override/manual booking, and full booking management.
 */
export function StudioAvailability({ showHeading = true }: { showHeading?: boolean } = {}) {
  const { session, profile } = useAuth();
  const [monday, setMonday] = useState(() => mondayOf(new Date()));
  const [studioFilter, setStudioFilter] = useState<StudioFilter>('ALL');
  const [selected, setSelected] = useState<SelectedSlot | null>(null);
  const [prompt, setPrompt] = useState<PromptState | null>(null);
  const [managingBooking, setManagingBooking] = useState<BookingWithPeople | null>(null);
  const [viewingNotesBooking, setViewingNotesBooking] = useState<BookingWithPeople | null>(null);
  const [activeDay, setActiveDay] = useState(() => {
    const today = isoDate(new Date());
    const days = weekdaysFrom(mondayOf(new Date()));
    return days.includes(today) ? today : days[0];
  });

  const signedIn = Boolean(session && profile);
  const mayBook = profile ? can.bookStudio(profile.role) : false;
  const isAdmin = profile ? can.viewHistoricalCalendar(profile.role) : false;
  const today = isoDate(new Date());
  const thisWeek = mondayOf(new Date());
  const days = useMemo(() => weekdaysFrom(monday), [monday]);

  const week = useAsync(
    () => bookingService.getWeek(monday, profile?.id ?? null, studioFilter),
    [monday, profile?.id, studioFilter],
  );

  const weekBookings = useAsync(
    () =>
      isAdmin
        ? bookingService.getBookingsForRange(days[0], days[days.length - 1])
        : Promise.resolve([] as BookingWithPeople[]),
    [isAdmin, monday],
  );

  const activeBookings = useAsync(
    () =>
      isAdmin && activeDay
        ? bookingService.getBookingsForDate(activeDay, true)
        : Promise.resolve([] as BookingWithPeople[]),
    [isAdmin, activeDay],
  );

  useEffect(() => {
    if (!days.includes(activeDay)) setActiveDay(days[0]);
  }, [days, activeDay]);

  const refresh = useCallback(() => {
    void week.reload();
    if (isAdmin) {
      void activeBookings.reload();
      void weekBookings.reload();
    }
  }, [week, activeBookings, weekBookings, isAdmin]);

  const onSelect = (slot: CalendarSlot, studioEntry: StudioSlotEntry) => {
    setActiveDay(slot.date);

    if (isAdmin) {
      const allAdminBookings = [...(weekBookings.data ?? []), ...(activeBookings.data ?? [])];
      const matchedBooking = hasStudioConflict(
        allAdminBookings,
        slot.date,
        slot.start,
        slot.end,
        studioEntry.studioId,
      );

      if (matchedBooking) {
        setPrompt(null);
        setSelected(null);
        setManagingBooking(matchedBooking);
        return;
      }

      // Free or restricted unbooked studio slot: open booking form with date, time & studio pre-populated
      setPrompt(null);
      setSelected({
        date: slot.date,
        start: slot.start,
        end: slot.end,
        studioName: studioEntry.studioId,
        existingBooking: null,
      });
      return;
    }

    if (studioEntry.state === 'PAST' || studioEntry.state === 'BOOKED' || studioEntry.state === 'LUNCH') {
      setSelected(null);
      return;
    }
    if (studioEntry.state === 'BLOCKED') {
      setPrompt({ slot, studio: studioEntry });
      return;
    }
    if (!signedIn || !mayBook || studioEntry.state === 'MINE') {
      setPrompt({ slot, studio: studioEntry });
      return;
    }

    setPrompt(null);
    setSelected({
      date: slot.date,
      start: slot.start,
      end: slot.end,
      studioName: studioEntry.studioId,
    });
  };

  const activeDayObj = week.data?.find((d) => d.date === activeDay);
  const activeDayIsBlocked = activeDayObj?.isBlocked;
  const activeHolidayReason = activeDayObj?.holidayReason;

  const filteredDayBookings = useMemo(() => {
    const list = activeBookings.data ?? [];
    if (studioFilter === 'ALL') return list;
    return list.filter((b) => normalizeStudioId(b.studio_name) === studioFilter);
  }, [activeBookings.data, studioFilter]);

  return (
    <section className="section" id="studio">
      {showHeading && (
        <div className="section-head">
          <div>
            <p className="eyebrow">Book the radio studio</p>
            <h2 className="section-title">Studio availability</h2>
          </div>
          <p className="section-note">
            Monday&ndash;Sunday &middot; 9:00 AM&ndash;8:00 PM &middot; 30-minute slots &middot; 3 Studios
          </p>
        </div>
      )}

      <div className="card studio-card">
        <div className="studio-toolbar">
          <div className="studio-range">
            <h3 className="studio-week">
              {formatBookingDate(days[0], { short: true })} &ndash;{' '}
              {formatBookingDate(days[6], { short: true })}
            </h3>
            {monday === thisWeek ? (
              <span className="badge badge-red">This week</span>
            ) : monday < thisWeek ? (
              <span className="badge badge-grey">Historical</span>
            ) : (
              <span className="badge badge-blue">Upcoming</span>
            )}
          </div>

          <div className="studio-nav-container">
            {isAdmin && (
              <div className="studio-date-picker-wrap">
                <label htmlFor="studio-jump-date" className="studio-jump-label">
                  Jump to date:
                </label>
                <input
                  id="studio-jump-date"
                  type="date"
                  value={activeDay}
                  onChange={(e) => {
                    const picked = e.target.value;
                    if (picked) {
                      setMonday(mondayOf(new Date(`${picked}T12:00:00`)));
                      setActiveDay(picked);
                    }
                  }}
                  className="studio-date-picker-input"
                  title="Jump directly to any date, month, or year"
                />
                <button
                  type="button"
                  className="btn btn-outline small"
                  style={{ marginLeft: '0.5rem', whiteSpace: 'nowrap' }}
                  onClick={() => {
                    setSelected({
                      date: activeDay,
                      start: '08:30',
                      end: '09:00',
                      studioName: studioFilter === 'ALL' ? 'Studio 1' : studioFilter,
                      existingBooking: null,
                    });
                  }}
                  title="Manually book any slot including off-hours"
                >
                  ⚡ Manual Booking
                </button>
              </div>
            )}

            <div className="studio-nav">
              {isAdmin && (
                <>
                  <button
                    type="button"
                    className="btn btn-ghost small"
                    onClick={() => setMonday(addYears(monday, -1))}
                    title="Navigate back 1 year"
                    aria-label="Previous year"
                  >
                    &laquo; Year
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost small"
                    onClick={() => setMonday(addMonths(monday, -1))}
                    title="Navigate back 1 month"
                    aria-label="Previous month"
                  >
                    &lsaquo; Month
                  </button>
                </>
              )}
              <button
                type="button"
                className="btn btn-ghost small"
                onClick={() => setMonday(addDays(monday, -7))}
                title="Go back 1 week"
                aria-label="Previous week"
              >
                &larr; Prev Week
              </button>
              <button
                type="button"
                className="btn btn-ghost small"
                onClick={() => {
                  setMonday(thisWeek);
                  setActiveDay(today);
                }}
                disabled={monday === thisWeek && activeDay === today}
                title="Jump to current week and today"
              >
                This week
              </button>
              <button
                type="button"
                className="btn btn-ghost small"
                onClick={() => setMonday(addDays(monday, 7))}
                title="Go forward 1 week"
                aria-label="Next week"
              >
                Next Week &rarr;
              </button>
              {isAdmin && (
                <>
                  <button
                    type="button"
                    className="btn btn-ghost small"
                    onClick={() => setMonday(addMonths(monday, 1))}
                    title="Navigate forward 1 month"
                    aria-label="Next month"
                  >
                    Month &rsaquo;
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost small"
                    onClick={() => setMonday(addYears(monday, 1))}
                    title="Navigate forward 1 year"
                    aria-label="Next year"
                  >
                    Year &raquo;
                  </button>
                </>
              )}
            </div>
          </div>
        </div>

        {/* Studio Filter Bar */}
        <div className="studio-filter-bar" role="group" aria-label="Filter calendar by studio">
          <span className="studio-filter-label">Studio filter:</span>
          <div className="studio-filter-pills">
            <button
              type="button"
              className={`studio-filter-pill ${studioFilter === 'ALL' ? 'is-active' : ''}`}
              aria-pressed={studioFilter === 'ALL'}
              onClick={() => setStudioFilter('ALL')}
            >
              All Studios
            </button>
            {STUDIOS.map((s) => (
              <button
                key={s.id}
                type="button"
                className={`studio-filter-pill ${studioFilter === s.id ? 'is-active' : ''}`}
                aria-pressed={studioFilter === s.id}
                onClick={() => setStudioFilter(s.id)}
              >
                {s.fullLabel}
              </button>
            ))}
          </div>
        </div>

        {week.loading ? (
          <div className="cal-skeleton" aria-hidden="true">
            {Array.from({ length: 5 }).map((_, row) => (
              <div key={row} className="cal-skeleton-row">
                {Array.from({ length: 6 }).map((__, col) => (
                  <span key={col} className="cal-skeleton-cell" />
                ))}
              </div>
            ))}
            <FunnyLoading variant="inline" label="Loading studio availability..." category="radio" />
          </div>
        ) : week.error ? (
          <p className="section-empty" style={{ padding: '1.6rem 1.1rem' }}>
            Studio availability is unavailable right now. Please try again shortly.
          </p>
        ) : (
          <>
            <div className="studio-desktop">
              <StudioCalendar
                week={week.data ?? []}
                selected={selected}
                onSelect={onSelect}
                activeDate={activeDay}
                onPickDate={setActiveDay}
                isAdmin={isAdmin}
                today={today}
                studioFilter={studioFilter}
                adminBookings={weekBookings.data ?? []}
              />
            </div>
            <div className="studio-mobile">
              <StudioDayList
                week={week.data ?? []}
                activeDate={activeDay}
                onPickDate={setActiveDay}
                selected={selected}
                onSelect={onSelect}
                isAdmin={isAdmin}
                today={today}
                studioFilter={studioFilter}
                adminBookings={weekBookings.data ?? []}
              />
            </div>
          </>
        )}

        <ul className="cal-legend">
          <li><span className="key slot-available" aria-hidden="true">+</span> Available</li>
          <li><span className="key slot-notice" aria-hidden="true">!</span> Inside 24 hours</li>
          <li><span className="key slot-booked" aria-hidden="true">×</span> Booked</li>
          <li><span className="key slot-blocked" aria-hidden="true">⊘</span> Blocked</li>
          {signedIn && (
            <li><span className="key slot-mine" aria-hidden="true">●</span> Yours</li>
          )}
          <li><span className="key slot-past" aria-hidden="true">–</span> Past</li>
        </ul>
      </div>

      {/* Historical and date-specific bookings inspection panel for administrators */}
      {isAdmin && (
        <div className="card studio-historical-card" style={{ marginTop: '1.5rem' }}>
          <div
            className="card-header spread align-center wrap"
            style={{ gap: '0.75rem', marginBottom: '1rem', borderBottom: '1px solid var(--border)', paddingBottom: '0.85rem' }}
          >
            <div>
              <div className="row align-center wrap" style={{ gap: '0.5rem' }}>
                <h3 style={{ margin: 0, fontSize: '1.05rem', fontWeight: 650 }}>
                  Studio Bookings &middot; {formatBookingDate(activeDay)}
                  {studioFilter !== 'ALL' ? ` (${getStudioLabel(studioFilter)})` : ''}
                </h3>
                {activeDay < today ? (
                  <span className="badge badge-grey">Historical</span>
                ) : activeDay === today ? (
                  <span className="badge badge-red">Today</span>
                ) : (
                  <span className="badge badge-blue">Upcoming</span>
                )}
              </div>
              <p
                style={{
                  margin: '0.25rem 0 0 0',
                  fontSize: '0.82rem',
                  color: 'var(--ink-faint)',
                }}
              >
                Comprehensive records of studio sessions, studio allocations, RJs, and statuses for this date.
              </p>
            </div>

            <div className="row align-center" style={{ gap: '0.5rem' }}>
              <Link to="/bookings" className="btn btn-outline small">
                All studio bookings &rarr;
              </Link>
            </div>
          </div>

          {activeDayIsBlocked && (
            <div
              className="banner banner-info"
              style={{ margin: '0 0 1rem 0', fontSize: '0.86rem' }}
              role="status"
            >
              <strong>Studio closed / Blocked:</strong>{' '}
              {activeHolidayReason ||
                'Studio bookings were unavailable on this date due to a holiday or scheduled maintenance.'}
            </div>
          )}

          {activeBookings.loading ? (
            <p className="loading" style={{ padding: '1.5rem 0' }}>
              Loading bookings for {formatBookingDate(activeDay)}&hellip;
            </p>
          ) : activeBookings.error ? (
            <p className="section-empty">Could not load bookings for this date.</p>
          ) : filteredDayBookings.length === 0 ? (
            <div
              className="studio-empty-day"
              style={{
                padding: '2.5rem 1rem',
                textAlign: 'center',
                background: 'var(--bg-sunk)',
                borderRadius: 'var(--r-md)',
              }}
            >
              <p style={{ fontWeight: 650, fontSize: '0.98rem', color: 'var(--ink)' }}>
                No bookings on this date{studioFilter !== 'ALL' ? ` for ${getStudioLabel(studioFilter)}` : ''}
              </p>
              <p
                style={{
                  fontSize: '0.84rem',
                  color: 'var(--ink-faint)',
                  maxWidth: '440px',
                  margin: '0.35rem auto 0 auto',
                }}
              >
                {activeDay < today
                  ? `There were no studio recording sessions recorded on ${formatBookingDate(activeDay)}.`
                  : `No studio recording sessions are currently booked for ${formatBookingDate(activeDay)}.`}
              </p>
            </div>
          ) : (
            <div className="table-responsive">
              <table className="table studio-historical-table">
                <thead>
                  <tr>
                    <th>Time Slot</th>
                    <th>Studio</th>
                    <th>Reference</th>
                    <th>Show / Episode Title</th>
                    <th>RJ / Host</th>
                    <th>Editor</th>
                    <th>Status</th>
                    <th>Notes</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredDayBookings.map((b) => {
                    const showName = getDisplayShowName(
                      b.program?.name,
                      b.notes,
                      b.episode?.title,
                    );
                    const cleanNotes = getDisplayNotes(b.notes);
                    const script = extractBookingScript(b.notes);
                    const hasNotes = Boolean(b.notes && b.notes.trim());
                    const preview =
                      cleanNotes ||
                      (script
                        ? script.type === 'file'
                          ? `Script file: ${script.content}`
                          : script.content
                        : b.notes?.trim());
                    return (
                      <tr
                        key={b.id}
                        className={b.status === 'CANCELLED' ? 'row-cancelled' : undefined}
                      >
                        <td
                          style={{
                            whiteSpace: 'nowrap',
                            fontWeight: 600,
                            fontFamily: 'var(--font-mono)',
                            fontSize: '0.84rem',
                          }}
                        >
                          {formatSlotTime(b.start_time.slice(0, 5))} &ndash;{' '}
                          {formatSlotTime(b.end_time.slice(0, 5))}
                        </td>
                        <td style={{ whiteSpace: 'nowrap' }}>
                          <span className="studio-pill" title={getStudioLabel(b.studio_name)}>
                            {getStudioShortLabel(b.studio_name)}
                          </span>
                        </td>
                        <td style={{ whiteSpace: 'nowrap' }}>
                          <span
                            className="ref-tag"
                            style={{
                              fontFamily: 'var(--font-mono)',
                              fontSize: '0.82rem',
                              fontWeight: 600,
                              whiteSpace: 'nowrap',
                            }}
                          >
                            {b.reference}
                          </span>
                        </td>
                        <td>
                          <div style={{ fontWeight: 600 }}>{showName}</div>
                          {b.episode?.title &&
                            b.program?.name &&
                            b.episode.title !== b.program.name && (
                              <div
                                style={{ fontSize: '0.78rem', color: 'var(--ink-faint)' }}
                              >
                                {b.program.name}
                              </div>
                            )}
                        </td>
                        <td style={{ maxWidth: '190px' }}>
                          <div style={{ fontWeight: 550, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                            {b.rj?.full_name || 'Unassigned'}
                          </div>
                          {b.rj?.email && (
                            <div
                              style={{
                                fontSize: '0.78rem',
                                color: 'var(--ink-faint)',
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                                whiteSpace: 'nowrap',
                              }}
                              title={b.rj.email}
                            >
                              {b.rj.email}
                            </div>
                          )}
                        </td>
                        <td style={{ whiteSpace: 'nowrap' }}>
                          {b.self_edit ? (
                            <span className="badge badge-grey">Self-edit</span>
                          ) : b.editor?.full_name ? (
                            <span>{b.editor.full_name}</span>
                          ) : (
                            <span style={{ color: 'var(--ink-faint)' }}>&mdash;</span>
                          )}
                        </td>
                        <td style={{ whiteSpace: 'nowrap' }}>
                          <UnifiedStatusBadge booking={b} episode={b.episode} />
                        </td>
                        <td className="studio-notes-col">
                          {hasNotes ? (
                            <div className="studio-notes-cell">
                              <span
                                className="studio-notes-preview"
                                title="Click to view full notes and script"
                                onClick={() => setViewingNotesBooking(b)}
                              >
                                {preview}
                              </span>
                              <button
                                type="button"
                                className="studio-notes-view-btn"
                                title="View full notes"
                                aria-label={`View notes for ${b.reference}`}
                                onClick={() => setViewingNotesBooking(b)}
                              >
                                <svg
                                  viewBox="0 0 24 24"
                                  width="13"
                                  height="13"
                                  fill="none"
                                  stroke="currentColor"
                                  strokeWidth="2"
                                  strokeLinecap="round"
                                  strokeLinejoin="round"
                                  aria-hidden="true"
                                >
                                  <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
                                  <circle cx="12" cy="12" r="3" />
                                </svg>
                                <span>View</span>
                              </button>
                            </div>
                          ) : (
                            <span style={{ color: 'var(--ink-faint)' }}>&mdash;</span>
                          )}
                        </td>
                        <td style={{ whiteSpace: 'nowrap' }}>
                          <button
                            type="button"
                            className="btn btn-outline small"
                            onClick={() => setManagingBooking(b)}
                          >
                            Manage
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {prompt && (
        <div className="studio-prompt" role="status">
          {prompt.studio.state === 'BLOCKED' ? (
            <>
              <p className="studio-prompt-title">
                Studio closed &middot; {formatBookingDate(prompt.slot.date)}
              </p>
              <p>
                Studio bookings are unavailable on this date due to a holiday or scheduled closure.
              </p>
              <button type="button" className="btn btn-ghost" onClick={() => setPrompt(null)}>
                Dismiss
              </button>
            </>
          ) : !signedIn ? (
            <>
              <p className="studio-prompt-title">
                {formatBookingDate(prompt.slot.date)} &middot; {formatSlotTime(prompt.slot.start)} &middot;{' '}
                {prompt.studio.fullLabel}
              </p>
              <p>
                Studio slots are booked by the station team. Sign in to reserve this studio, or
                request access if you are new.
              </p>
              <div className="row">
                <Link to="/login" className="btn btn-solid">Sign in to book</Link>
                <Link to="/register" className="btn btn-outline">Request access</Link>
                <button type="button" className="btn btn-ghost" onClick={() => setPrompt(null)}>
                  Dismiss
                </button>
              </div>
            </>
          ) : prompt.studio.state === 'MINE' ? (
            <>
              <p className="studio-prompt-title">
                This slot is already yours ({prompt.studio.fullLabel})
              </p>
              <p>
                <Link to="/bookings">See it under My bookings</Link> to review or cancel it.
              </p>
              <button type="button" className="btn btn-ghost" onClick={() => setPrompt(null)}>
                Dismiss
              </button>
            </>
          ) : (
            <>
              <p className="studio-prompt-title">Your role cannot book the studio</p>
              <p>Ask a station administrator if you need booking access.</p>
              <button type="button" className="btn btn-ghost" onClick={() => setPrompt(null)}>
                Dismiss
              </button>
            </>
          )}
        </div>
      )}

      {selected && profile && (
        <BookingDialog
          slot={{
            date: selected.date,
            start: selected.start,
            end: selected.end,
            studioName: selected.studioName,
          }}
          profile={profile}
          isAdmin={isAdmin}
          existingBooking={selected.existingBooking ?? null}
          onClose={() => setSelected(null)}
          onBooked={refresh}
        />
      )}

      {managingBooking && isAdmin && (
        <BookingManageDialog
          booking={managingBooking}
          onClose={() => setManagingBooking(null)}
          onChanged={refresh}
          onCreateOverride={() => {
            const b = managingBooking;
            setManagingBooking(null);
            setSelected({
              date: b.booking_date,
              start: b.start_time.slice(0, 5),
              end: b.end_time.slice(0, 5),
              studioName: normalizeStudioId(b.studio_name),
              existingBooking: b,
            });
          }}
        />
      )}

      {viewingNotesBooking && (
        <BookingNotesDialog
          booking={{
            reference: viewingNotesBooking.reference,
            showTitle: getDisplayShowName(
              viewingNotesBooking.program?.name,
              viewingNotesBooking.notes,
              viewingNotesBooking.episode?.title,
            ),
            rjName: viewingNotesBooking.rj?.full_name,
            rjEmail: viewingNotesBooking.rj?.email,
            date: viewingNotesBooking.booking_date,
            startTime: viewingNotesBooking.start_time,
            endTime: viewingNotesBooking.end_time,
            status: viewingNotesBooking.status,
            notes: viewingNotesBooking.notes,
            editorName: viewingNotesBooking.self_edit
              ? 'Self-edit'
              : viewingNotesBooking.editor?.full_name,
          }}
          onClose={() => setViewingNotesBooking(null)}
        />
      )}
    </section>
  );
}
