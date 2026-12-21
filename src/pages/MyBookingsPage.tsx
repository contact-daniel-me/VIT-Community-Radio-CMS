import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useAsync } from '@/hooks/useAsync';
import { useCurrentUser } from '@/hooks/useAuth';
import { useSuccessFeedback } from '@/hooks/useSuccessFeedback';
import { Banner, ConfirmButton, Empty, Loading, PageHeader, UnifiedStatusBadge, getUnifiedStatusClass } from '@/components/ui';
import { bookingService, type BookingWithPeople } from '@/services/bookingService';
import { RecordingDialog } from '@/components/studio/RecordingDialog';
import { mixotaService } from '@/services/mixotaService';
import { errorMessage } from '@/lib/errors';
import { can } from '@/lib/permissions';
import { formatDateTime } from '@/utils/datetime';
import {
  formatBookingDate,
  formatSlotTime,
  extractBookingScript,
  getDisplayNotes,
  getDisplayShowName,
  getStudioLabel,
  getStudioShortLabel,
  isStudioTourBooking,
  slotStartsAt,
} from '@/utils/studio';
import type { StudioBookingRequestRow } from '@/types/database';

type Tab = 'upcoming' | 'past' | 'cancelled' | 'requests';

const getDisplayScript = extractBookingScript;

export function MyBookingsPage() {
  const profile = useCurrentUser();
  const [tab, setTab] = useState<Tab>('upcoming');
  const [openId, setOpenId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [uploadFor, setUploadFor] = useState<BookingWithPeople | null>(null);
  const [cancelReason, setCancelReason] = useState<string>('');
  const [searchQuery, setSearchQuery] = useState('');
  const { notifyApproval, notifySave } = useSuccessFeedback();

  // Admins and producers oversee the whole studio; everyone else sees their own.
  const oversees = can.manageProgram(profile.role);
  const bookings = useAsync(
    () => (oversees ? bookingService.getAllBookings() : bookingService.getMyBookings(profile.id)),
    [profile.id, oversees],
  );

  const requests = useAsync(
    () => (oversees ? bookingService.getPendingRequests() : bookingService.getUserRequests(profile.id)),
    [profile.id, oversees],
  );

  const groups = useMemo(() => {
    const all = bookings.data ?? [];
    const allReqs = requests.data ?? [];
    const now = Date.now();
    const started = (b: BookingWithPeople) =>
      slotStartsAt(b.booking_date, b.start_time.slice(0, 5)).getTime() <= now;

    return {
      upcoming: all
        .filter((b) => b.status === 'CONFIRMED' && !started(b))
        .sort((a, b) => a.booking_date.localeCompare(b.booking_date)),
      past: all.filter((b) => b.status !== 'CANCELLED' && started(b)),
      cancelled: all.filter((b) => b.status === 'CANCELLED'),
      requests: allReqs.filter((r) => r.status === 'PENDING' || r.status === 'REJECTED'),
    };
  }, [bookings.data, requests.data]);

  const cancel = async (booking: BookingWithPeople) => {
    setBusyId(booking.id);
    setError(null);
    setNotice(null);
    try {
      await bookingService.cancelBooking(booking.id, cancelReason);
      setNotice(`${booking.reference} cancelled. The slot is free for someone else.`);
      notifySave({
        title: 'Booking cancelled',
        detail: booking.reference,
        dedupeKey: `cancel-booking:${booking.id}`,
      });
      setCancelReason('');
      await bookings.reload();
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusyId(null);
    }
  };

  const cancelRequest = async (request: StudioBookingRequestRow) => {
    setBusyId(request.id);
    setError(null);
    setNotice(null);
    try {
      await bookingService.cancelRequest(request.id, profile.id);
      setNotice(`Request cancelled.`);
      notifySave({ title: 'Request cancelled', dedupeKey: `cancel-req:${request.id}` });
      await requests.reload();
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusyId(null);
    }
  };

  const approveRequest = async (request: StudioBookingRequestRow) => {
    setBusyId(request.id);
    setError(null);
    setNotice(null);
    try {
      await bookingService.approveRequest(request.id, profile.id);
      setNotice(`Request approved and booking confirmed.`);
      notifyApproval({
        title: 'Booking request approved',
        detail: `${formatBookingDate(request.booking_date, { short: true })} · ${formatSlotTime(request.start_time.slice(0, 5))}`,
        dedupeKey: `approve-booking-req:${request.id}`,
      });
      await requests.reload();
      await bookings.reload();
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusyId(null);
    }
  };

  const rejectRequest = async (request: StudioBookingRequestRow) => {
    if (!cancelReason) {
      setError('Please provide a reason for rejecting the request.');
      return;
    }
    setBusyId(request.id);
    setError(null);
    setNotice(null);
    try {
      await bookingService.rejectRequest(request.id, profile.id, cancelReason);
      setNotice(`Request rejected.`);
      notifySave({ title: 'Request rejected', dedupeKey: `reject-req:${request.id}` });
      setCancelReason('');
      await requests.reload();
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusyId(null);
    }
  };

  const reapprove = async (booking: BookingWithPeople) => {
    setBusyId(booking.id);
    setError(null);
    setNotice(null);
    try {
      await bookingService.reapproveBooking(booking.id);
      setNotice(`${booking.reference} reapproved successfully.`);
      notifyApproval({
        title: 'Booking reapproved',
        detail: booking.reference,
        dedupeKey: `reapprove-booking:${booking.id}`,
      });
      await bookings.reload();
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusyId(null);
    }
  };

  const permanentlyDelete = async (booking: BookingWithPeople) => {
    setBusyId(booking.id);
    setError(null);
    setNotice(null);
    try {
      await bookingService.permanentlyDeleteBooking(booking.id);
      setNotice(`${booking.reference} has been permanently deleted.`);
      notifySave({
        title: 'Booking permanently deleted',
        detail: booking.reference,
        dedupeKey: `delete-booking:${booking.id}`,
      });
      await bookings.reload();
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusyId(null);
    }
  };

  const permanentlyDeleteRequest = async (request: StudioBookingRequestRow) => {
    setBusyId(request.id);
    setError(null);
    setNotice(null);
    try {
      await bookingService.permanentlyDeleteRequest(request.id);
      setNotice(`Request has been permanently deleted.`);
      notifySave({ title: 'Request deleted', dedupeKey: `delete-req:${request.id}` });
      await requests.reload();
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusyId(null);
    }
  };

  const filteredList = useMemo(() => {
    const list = groups[tab];
    if (!searchQuery.trim()) return list;
    const q = searchQuery.toLowerCase();
    return list.filter((item: any) => {
      const b = item as BookingWithPeople;
      const r = item as (StudioBookingRequestRow & { program?: { name: string }, user?: { full_name: string } });
      const programName = (r.program?.name || b.program?.name || '').toLowerCase();
      const ref = (b.reference || '').toLowerCase();
      const rjName = (r.user?.full_name || b.rj?.full_name || '').toLowerCase();
      const studioLabel = getStudioLabel(item.studio_name).toLowerCase();
      return programName.includes(q) || ref.includes(q) || rjName.includes(q) || studioLabel.includes(q);
    });
  }, [groups, tab, searchQuery]);

  return (
    <>
      <PageHeader
        title={oversees ? 'Studio bookings' : 'My bookings'}
        description={
          oversees
            ? 'Every studio reservation, newest first.'
            : 'Your studio reservations and their references.'
        }
        actions={
          <Link to="/studio" className="btn btn-solid small">
            Book the studio
          </Link>
        }
      />

      <Banner>{error}</Banner>
      <Banner kind="success">{notice}</Banner>

      <div className="row spread align-center wrap" style={{ gap: '1rem', marginBottom: '1rem' }}>
        <div className="tabs" role="tablist" aria-label="Booking groups" style={{ margin: 0 }}>
          {(['upcoming', 'requests', 'past', 'cancelled'] as Tab[]).map((key) => (
            <button
              key={key}
              role="tab"
              type="button"
              aria-selected={tab === key}
              className={`tab ${tab === key ? 'is-active' : ''}`}
              onClick={() => setTab(key)}
            >
              {key[0].toUpperCase() + key.slice(1)}
              <span className="tab-count">{groups[key].length}</span>
            </button>
          ))}
        </div>
        <div style={{ flex: '1 1 300px', maxWidth: '400px' }}>
          <input
            type="search"
            placeholder="Search by program, RJ, or reference..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            style={{ width: '100%' }}
          />
        </div>
      </div>

      {bookings.loading ? (
        <Loading label="Loading bookings…" />
      ) : bookings.error ? (
        <Banner>{bookings.error}</Banner>
      ) : filteredList.length === 0 ? (
        <section className="card">
          <Empty>
            {tab === 'upcoming' ? (
              <>
                Nothing booked yet. <Link to="/studio">Pick a studio slot</Link> to get started.
              </>
            ) : tab === 'requests' ? (
              'No pending or rejected requests.'
            ) : tab === 'past' ? (
              'No past sessions yet.'
            ) : (
              'No cancelled bookings.'
            )}
          </Empty>
        </section>
      ) : (
        <div className="booking-list">
          {filteredList.map((item: any) => {
            const isRequest = item.status === 'PENDING' || item.status === 'REJECTED';
            const booking = item as BookingWithPeople;
            const request = item as (StudioBookingRequestRow & { program?: { name: string }, user?: { full_name: string } });
            
            const open = openId === item.id;
            const startsAt = slotStartsAt(item.booking_date, item.start_time.slice(0, 5));
            const canUpload = !isRequest && booking.status !== 'CANCELLED';
            const cancellable =
              !isRequest &&
              booking.status === 'CONFIRMED' &&
              (startsAt.getTime() > Date.now() || oversees) &&
              (booking.rj_id === profile.id || oversees);

            return (
              <article key={item.id} className={`booking-card ${isRequest ? '' : getUnifiedStatusClass({ booking, episode: booking.episode })}`}>
                <div className="booking-main">
                  <div className="booking-when">
                    <span className="booking-date">
                      {formatBookingDate(item.booking_date, { short: true })}
                    </span>
                    <span className="booking-time">
                      {formatSlotTime(item.start_time.slice(0, 5))} &ndash;{' '}
                      {formatSlotTime(item.end_time.slice(0, 5))}
                    </span>
                  </div>

                  <div className="booking-what">
                    <h3 className="booking-show">
                      {isRequest
                        ? getDisplayShowName(request.program?.name, request.notes)
                        : getDisplayShowName(booking.program?.name, booking.notes, booking.episode?.title)}
                    </h3>
                    <p className="booking-meta">
                      {!isRequest && <span className="booking-ref">{booking.reference}</span>}
                      {!isRequest && <span className="dot">&middot;</span>}
                      <span className="studio-pill" title={getStudioLabel(item.studio_name)}>
                        {getStudioShortLabel(item.studio_name)}
                      </span>
                      <span className="dot">&middot;</span>
                      {item.language.charAt(0) + item.language.slice(1).toLowerCase()}
                      {oversees && (isRequest ? request.user : booking.rj) && (
                        <>
                          <span className="dot">&middot;</span>
                          {isRequest ? request.user?.full_name : booking.rj?.full_name}
                        </>
                      )}
                    </p>
                  </div>

                  <div className="booking-side">
                    {isRequest ? (
                      <span className={`badge ${request.status === 'PENDING' ? 'badge-amber' : 'badge-red'}`}>
                        {request.status === 'PENDING' ? 'Pending Approval' : 'Rejected'}
                      </span>
                    ) : (
                      <UnifiedStatusBadge booking={booking} episode={booking.episode} />
                    )}
                    {!isRequest && booking.origin === 'ADMIN_OVERRIDE' && (
                      <span className="badge badge-amber">Override</span>
                    )}
                    {!isRequest && isStudioTourBooking(booking) ? (
                      booking.episode_id ? (
                        <Link
                          to={`/admin/episodes/${booking.episode_id}`}
                          className="btn btn-outline small"
                        >
                          Open recording
                        </Link>
                      ) : null
                    ) : (
                      canUpload && (booking.rj_id === profile.id || can.adminForceUploadAudio(profile.role)) && (
                        booking.episode_id ? (
                          <div className="row align-center" style={{ gap: '0.4rem' }}>
                            <Link
                              to={`/admin/episodes/${booking.episode_id}`}
                              className="btn btn-outline small"
                            >
                              Open recording
                            </Link>
                            {(booking.episode?.audio_file_id || booking.episode?.final_audio_file_id) && (
                              <button
                                type="button"
                                className="btn btn-outline small"
                                title="Open in Mixota Audio Editor"
                                onClick={() => {
                                  const recId = booking.episode!.final_audio_file_id || booking.episode!.audio_file_id!;
                                  void mixotaService.openInMixota({
                                    recordingId: recId,
                                    episodeId: booking.episode_id!,
                                    title: booking.episode?.title || booking.program?.name,
                                    targetField: 'final_audio_file_id',
                                  });
                                }}
                              >
                                Edit in Mixota
                              </button>
                            )}
                          </div>
                        ) : (
                          <button
                            type="button"
                            className="btn btn-solid small"
                            onClick={() => setUploadFor(booking)}
                          >
                            Upload audio
                          </button>
                        )
                      )
                    )}

                    <button
                      type="button"
                      className="btn btn-outline small"
                      aria-expanded={open}
                      onClick={() => setOpenId(open ? null : item.id)}
                    >
                      {open ? 'Hide details' : 'Manage'}
                    </button>

                    {(item.status === 'CANCELLED' || item.status === 'REJECTED') && (
                      <ConfirmButton
                        className="small danger"
                        confirmLabel="Delete permanently?"
                        disabled={busyId === item.id}
                        onConfirm={() => void (isRequest ? permanentlyDeleteRequest(request) : permanentlyDelete(booking))}
                      >
                        {busyId === item.id ? 'Deleting…' : 'Delete permanently'}
                      </ConfirmButton>
                    )}
                  </div>
                </div>

                {open && (
                  <div className="booking-detail">
                    <dl className="review">
                      {!isRequest && <Detail label="Reference" value={booking.reference} />}
                      <Detail label="Studio" value={getStudioLabel(item.studio_name)} />
                      <Detail label="Date" value={formatBookingDate(item.booking_date)} />
                      <Detail
                        label="Time"
                        value={`${formatSlotTime(item.start_time.slice(0, 5))} – ${formatSlotTime(
                          item.end_time.slice(0, 5),
                        )} (30 min)`}
                      />
                      <div className="review-row">
                        <dt>Status</dt>
                        <dd>
                          {isRequest ? (
                            <span className={`badge ${request.status === 'PENDING' ? 'badge-amber' : 'badge-red'}`}>
                              {request.status === 'PENDING' ? 'Pending Approval' : 'Rejected'}
                            </span>
                          ) : (
                            <UnifiedStatusBadge booking={booking} episode={booking.episode} />
                          )}
                        </dd>
                      </div>
                      {!isRequest && isStudioTourBooking(booking) ? (
                        <Detail label="Booking type" value="Studio Tour" />
                      ) : (
                        <>
                          <Detail
                            label="Editor"
                            value={
                              item.self_edit
                                ? 'Editing it themselves'
                                : (!isRequest && booking.editor?.full_name ? booking.editor.full_name : 'Not assigned yet')
                            }
                          />
                          <Detail
                            label="Script"
                            value={
                              item.script_status === 'YES'
                                ? `Approved${item.script_approver ? ` by ${item.script_approver}` : ''}`
                                : item.script_status === 'PENDING'
                                  ? 'Pending approval'
                                  : 'Not approved'
                            }
                          />
                        </>
                      )}
                      {(() => {
                        const script = getDisplayScript(item.notes, item.submitted_script);
                        if (!script) return null;
                        return (
                          <div className="review-row" style={{ alignItems: 'flex-start' }}>
                            <dt>Submitted script</dt>
                            <dd style={{ width: '100%', minWidth: 0 }}>
                              {script.type === 'file' ? (
                                <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem', background: 'var(--bg-sunk)', padding: '0.35rem 0.65rem', borderRadius: 'var(--r-sm)', fontSize: '0.85rem', border: '1px solid var(--border)' }}>
                                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                    <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                                    <polyline points="14 2 14 8 20 8" />
                                  </svg>
                                  {script.content}
                                </span>
                              ) : (
                                <div className="booking-script-wrap">
                                  <div className="booking-script-viewer" tabIndex={0} aria-label="Submitted script text">
                                    {script.content}
                                  </div>
                                  <p className="booking-script-meta">
                                    {script.content.trim().split(/\s+/).filter(Boolean).length.toLocaleString()} words &middot;{' '}
                                    {script.content.length.toLocaleString()} characters
                                  </p>
                                </div>
                              )}
                            </dd>
                          </div>
                        );
                      })()}
                      {getDisplayNotes(item.notes) && <Detail label="Notes" value={getDisplayNotes(item.notes)!} />}
                      {!isRequest && booking.override_reason && (
                        <Detail label="Override reason" value={booking.override_reason} />
                      )}
                      {isRequest && request.rejection_reason && (
                        <Detail label="Reason" value={request.rejection_reason} />
                      )}
                      <Detail label="Created" value={formatDateTime(item.created_at)} />
                    </dl>

                    {isRequest && request.status === 'PENDING' ? (
                      oversees ? (
                        <div className="stack" style={{ gap: '0.8rem', marginTop: '1.2rem' }}>
                          <div>
                            <label htmlFor={`reject-reason-${request.id}`} className="visually-hidden">Rejection reason (required for rejection)</label>
                            <input 
                              id={`reject-reason-${request.id}`}
                              type="text" 
                              className="text-input" 
                              placeholder="Reason for rejection (required to reject)" 
                              value={cancelReason}
                              onChange={(e) => setCancelReason(e.target.value)}
                              style={{ width: '100%', padding: '0.62rem 0.7rem', borderRadius: 'var(--r-md)', border: '1px solid var(--line-strong)', background: 'var(--surface)', color: 'var(--ink)' }}
                            />
                          </div>
                          <div className="dialog-actions">
                            <ConfirmButton
                              className="small danger"
                              confirmLabel="Reject request?"
                              disabled={busyId === request.id}
                              onConfirm={() => void rejectRequest(request)}
                            >
                              {busyId === request.id ? 'Rejecting…' : 'Reject'}
                            </ConfirmButton>
                            <button 
                              type="button" 
                              className="btn btn-solid small" 
                              disabled={busyId === request.id}
                              onClick={() => void approveRequest(request)}
                            >
                              {busyId === request.id ? 'Approving…' : 'Approve'}
                            </button>
                          </div>
                        </div>
                      ) : (
                        <div className="dialog-actions" style={{ marginTop: '1.2rem' }}>
                          <ConfirmButton
                            className="small danger"
                            confirmLabel="Cancel request?"
                            disabled={busyId === request.id}
                            onConfirm={() => void cancelRequest(request)}
                          >
                            {busyId === request.id ? 'Cancelling…' : 'Cancel request'}
                          </ConfirmButton>
                        </div>
                      )
                    ) : cancellable ? (
                      <div className="stack" style={{ gap: '0.8rem', marginTop: '1.2rem' }}>
                        <div>
                          <label htmlFor={`cancel-reason-${booking.id}`} className="visually-hidden">Cancellation reason (optional)</label>
                          <input 
                            id={`cancel-reason-${booking.id}`}
                            type="text" 
                            className="text-input" 
                            placeholder="Optional: reason for cancellation" 
                            value={cancelReason}
                            onChange={(e) => setCancelReason(e.target.value)}
                            style={{ width: '100%', padding: '0.62rem 0.7rem', borderRadius: 'var(--r-md)', border: '1px solid var(--line-strong)', background: 'var(--surface)', color: 'var(--ink)' }}
                          />
                        </div>
                        <div className="dialog-actions">
                          <ConfirmButton
                            className="small danger"
                            confirmLabel="Cancel this booking?"
                            disabled={busyId === booking.id}
                            onConfirm={() => void cancel(booking)}
                          >
                            {busyId === booking.id ? 'Cancelling…' : 'Cancel booking'}
                          </ConfirmButton>
                        </div>
                      </div>
                    ) : !isRequest && booking.status === 'CONFIRMED' ? (
                      <p className="small muted">
                        This booking has already started and can no longer be cancelled from here.
                      </p>
                    ) : !isRequest && booking.status === 'CANCELLED' ? (
                      <div className="dialog-actions" style={{ marginTop: '1.2rem', gap: '0.5rem', flexWrap: 'wrap' }}>
                        {oversees && (
                          <ConfirmButton
                            className="small"
                            confirmLabel="Reapprove this booking?"
                            disabled={busyId === booking.id}
                            onConfirm={() => void reapprove(booking)}
                          >
                            {busyId === booking.id ? 'Reapproving…' : 'Reapprove booking'}
                          </ConfirmButton>
                        )}
                        <ConfirmButton
                          className="small danger"
                          confirmLabel="Delete permanently?"
                          disabled={busyId === booking.id}
                          onConfirm={() => void permanentlyDelete(booking)}
                        >
                          {busyId === booking.id ? 'Deleting…' : 'Delete permanently'}
                        </ConfirmButton>
                      </div>
                    ) : isRequest && (request.status === 'CANCELLED' || request.status === 'REJECTED') ? (
                      <div className="dialog-actions" style={{ marginTop: '1.2rem', gap: '0.5rem' }}>
                        <ConfirmButton
                          className="small danger"
                          confirmLabel="Delete permanently?"
                          disabled={busyId === request.id}
                          onConfirm={() => void permanentlyDeleteRequest(request)}
                        >
                          {busyId === request.id ? 'Deleting…' : 'Delete permanently'}
                        </ConfirmButton>
                      </div>
                    ) : null}
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}
      {uploadFor && (
        <RecordingDialog
          booking={uploadFor}
          profile={profile}
          onClose={() => setUploadFor(null)}
          onUploaded={() => void bookings.reload()}
        />
      )}
    </>
  );
}

function Detail({ label, value }: { label: string; value: string }) {
  return (
    <div className="review-row">
      <dt>{label}</dt>
      <dd>{value}</dd>
    </div>
  );
}
