import { useEffect, useState, type FormEvent } from 'react';
import { Banner, ConfirmButton, UnifiedStatusBadge } from '@/components/ui';
import { useAsync } from '@/hooks/useAsync';
import { useSuccessFeedback } from '@/hooks/useSuccessFeedback';
import { bookingService, type BookingWithPeople } from '@/services/bookingService';
import { errorMessage } from '@/lib/errors';
import type { BookingStatus, ProfileRow, ScriptApproval, ShowLanguage } from '@/types/database';
import {
  BOOKING_NOTES_MAX_LENGTH,
  BOOKING_SCRIPT_MAX_LENGTH,
  STUDIOS,
  extractBookingScript,
  formatBookingDate,
  formatSlotTime,
  getDisplayNotes,
  getDisplayShowName,
  getStudioLabel,
  normalizeStudioId,
  validateBookingTextInputs,
  type StudioId,
} from '@/utils/studio';

const LANGUAGES: ShowLanguage[] = ['TAMIL', 'ENGLISH', 'HINDI', 'TELUGU', 'MALAYALAM'];
const LANGUAGE_LABEL: Record<ShowLanguage, string> = {
  TAMIL: 'Tamil',
  ENGLISH: 'English',
  HINDI: 'Hindi',
  TELUGU: 'Telugu',
  MALAYALAM: 'Malayalam',
};

const SCRIPT_OPTIONS: { value: ScriptApproval; label: string }[] = [
  { value: 'YES', label: 'Yes, approved' },
  { value: 'PENDING', label: 'Pending' },
  { value: 'NO', label: 'Not yet' },
];

const STATUS_OPTIONS: { value: BookingStatus; label: string }[] = [
  { value: 'CONFIRMED', label: 'Confirmed' },
  { value: 'COMPLETED', label: 'Completed' },
  { value: 'NO_SHOW', label: 'No Show' },
];

/**
 * Administrator view, edit, and cancellation dialog for an existing studio booking.
 */
export function BookingManageDialog({
  booking,
  onClose,
  onChanged,
  onCreateOverride,
}: {
  booking: BookingWithPeople;
  onClose: () => void;
  onChanged: () => void;
  onCreateOverride?: () => void;
}) {
  const { notifySave } = useSuccessFeedback();
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [cancelReason, setCancelReason] = useState('');

  const existingScript = extractBookingScript(booking.notes, booking.submitted_script);
  const showPrefixMatch = booking.notes?.match(/^(\[(?:Show|Other Show|Special Link|Studio Tour):\s*[^\]]+\])/i);
  const preservedShowPrefix = showPrefixMatch ? showPrefixMatch[1].trim() : null;

  const [studioName, setStudioName] = useState<StudioId>(() => normalizeStudioId(booking.studio_name));
  const [language, setLanguage] = useState<ShowLanguage>(booking.language);
  const [scriptStatus, setScriptStatus] = useState<ScriptApproval>(booking.script_status);
  const [selfEdit, setSelfEdit] = useState<boolean>(booking.self_edit);
  const [editorId, setEditorId] = useState<string>(booking.editor_id ?? '');
  const [status, setStatus] = useState<BookingStatus>(booking.status);
  const [notes, setNotes] = useState<string>(() => getDisplayNotes(booking.notes) ?? '');
  const [submittedScript, setSubmittedScript] = useState<string>(() => existingScript?.content ?? '');

  const editors = useAsync(
    () => bookingService.getEditors().catch(() => [] as ProfileRow[]),
    [],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  const showName = getDisplayShowName(
    booking.program?.name,
    booking.notes,
    booking.episode?.title,
  );

  const handleSave = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      // Check if switching studios collides with an active booking in the target studio
      if (normalizeStudioId(booking.studio_name) !== studioName) {
        const conflict = await bookingService
          .getActiveBookingForSlot(
            booking.booking_date,
            booking.start_time.slice(0, 5),
            studioName,
            booking.end_time.slice(0, 5),
          )
          .catch(() => null);
        if (conflict && conflict.id !== booking.id) {
          setError(
            `${getStudioLabel(studioName)} is already booked at this time (${conflict.reference}).`,
          );
          setBusy(false);
          return;
        }
      }

      const cleanNotes = notes.trim();
      const nextNotes = preservedShowPrefix
        ? cleanNotes
          ? `${preservedShowPrefix}\n${cleanNotes}`
          : preservedShowPrefix
        : (cleanNotes || null);

      const nextScript =
        existingScript?.type === 'file'
          ? `[Submitted Script File: ${existingScript.content}]`
          : (submittedScript.trim() || null);

      const textErr = validateBookingTextInputs({
        notes: nextNotes,
        submittedScript: nextScript,
      });
      if (textErr) {
        setError(textErr);
        setBusy(false);
        return;
      }

      await bookingService.updateBooking(booking.id, {
        studio_name: studioName,
        language,
        script_status: scriptStatus,
        self_edit: selfEdit,
        editor_id: selfEdit ? null : (editorId || null),
        status,
        notes: nextNotes,
        submitted_script: nextScript,
      });

      notifySave({
        title: 'Booking updated',
        detail: `${booking.reference} • ${getStudioLabel(studioName)}`,
        dedupeKey: `booking-update-${booking.id}`,
      });
      onChanged();
      onClose();
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  };

  const handleCancel = async () => {
    setBusy(true);
    setError(null);
    try {
      await bookingService.cancelBooking(booking.id, cancelReason);
      notifySave({
        title: 'Booking cancelled',
        detail: `${booking.reference} • ${getStudioLabel(booking.studio_name)} is now free`,
        dedupeKey: `booking-cancel-${booking.id}`,
      });
      onChanged();
      onClose();
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  };

  const availableEditors = (editors.data ?? []).filter((e) => e.id !== booking.rj_id);

  return (
    <div
      className="dialog-backdrop"
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="manage-booking-title"
      >
        <header className="dialog-head">
          <div>
            <p className="dialog-eyebrow">Booking Details &middot; {booking.reference}</p>
            <h2 id="manage-booking-title" className="dialog-title">
              {showName}
            </h2>
            <p className="dialog-slot">
              {formatBookingDate(booking.booking_date)} &middot;{' '}
              {formatSlotTime(booking.start_time.slice(0, 5))} &ndash;{' '}
              {formatSlotTime(booking.end_time.slice(0, 5))} &middot;{' '}
              <strong>{getStudioLabel(booking.studio_name)}</strong>
            </p>
          </div>
          <button type="button" className="icon-button" onClick={onClose} aria-label="Close">
            <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
              <path stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" d="M6 6l12 12M18 6L6 18" />
            </svg>
          </button>
        </header>

        <div className="dialog-body">
          <Banner>{error}</Banner>

          {!editing ? (
            <>
              <dl className="review">
                <div className="review-row">
                  <dt>Reference</dt>
                  <dd style={{ fontFamily: 'var(--font-mono)' }}>{booking.reference}</dd>
                </div>
                <div className="review-row">
                  <dt>Studio</dt>
                  <dd>
                    <span className="studio-pill">{getStudioLabel(booking.studio_name)}</span>
                  </dd>
                </div>
                <div className="review-row">
                  <dt>Status</dt>
                  <dd>
                    <UnifiedStatusBadge booking={booking} episode={booking.episode} />
                  </dd>
                </div>
                <div className="review-row">
                  <dt>RJ / Host</dt>
                  <dd>
                    {booking.rj?.full_name || 'Unassigned'}
                    {booking.rj?.email ? ` (${booking.rj.email})` : ''}
                  </dd>
                </div>
                <div className="review-row">
                  <dt>Language</dt>
                  <dd>{LANGUAGE_LABEL[booking.language]}</dd>
                </div>
                <div className="review-row">
                  <dt>Script</dt>
                  <dd>
                    {SCRIPT_OPTIONS.find((s) => s.value === booking.script_status)?.label ??
                      booking.script_status}
                  </dd>
                </div>
                <div className="review-row">
                  <dt>Editor</dt>
                  <dd>
                    {booking.self_edit
                      ? 'Self-edit'
                      : booking.editor?.full_name || 'Not assigned yet'}
                  </dd>
                </div>
                {existingScript && (
                  <div className="review-row" style={{ alignItems: 'flex-start' }}>
                    <dt>Submitted script</dt>
                    <dd style={{ width: '100%', minWidth: 0 }}>
                      {existingScript.type === 'file' ? (
                        <span>📎 {existingScript.content}</span>
                      ) : (
                        <div className="booking-script-wrap">
                          <div className="booking-script-viewer" tabIndex={0}>
                            {existingScript.content}
                          </div>
                          <p className="booking-script-meta">
                            {existingScript.content.length.toLocaleString()} characters
                          </p>
                        </div>
                      )}
                    </dd>
                  </div>
                )}
                {getDisplayNotes(booking.notes) && (
                  <div className="review-row">
                    <dt>Notes</dt>
                    <dd>{getDisplayNotes(booking.notes)}</dd>
                  </div>
                )}
                {booking.override_reason && (
                  <div className="review-row">
                    <dt>Override reason</dt>
                    <dd>{booking.override_reason}</dd>
                  </div>
                )}
              </dl>

              {booking.status !== 'CANCELLED' && (
                <div style={{ marginTop: '1rem', borderTop: '1px solid var(--border)', paddingTop: '0.85rem' }}>
                  <div className="field" style={{ marginBottom: '0.75rem' }}>
                    <label htmlFor="manage-cancel-reason" style={{ fontSize: '0.82rem' }}>
                      Cancellation reason <span className="hint">(optional, frees slot immediately)</span>
                    </label>
                    <input
                      id="manage-cancel-reason"
                      type="text"
                      value={cancelReason}
                      onChange={(e) => setCancelReason(e.target.value)}
                      placeholder="e.g. Rescheduled to Studio 2"
                    />
                  </div>
                  <div className="row wrap" style={{ gap: '0.5rem', justifyContent: 'space-between' }}>
                    <div className="row wrap" style={{ gap: '0.5rem' }}>
                      <button
                        type="button"
                        className="btn btn-solid small"
                        onClick={() => setEditing(true)}
                        disabled={busy}
                      >
                        Edit Booking
                      </button>
                      <ConfirmButton
                        className="small danger"
                        confirmLabel={`Confirm cancel ${booking.reference}?`}
                        disabled={busy}
                        onConfirm={() => void handleCancel()}
                      >
                        Cancel Booking
                      </ConfirmButton>
                    </div>
                    {onCreateOverride && (
                      <button
                        type="button"
                        className="btn btn-outline small"
                        onClick={onCreateOverride}
                        disabled={busy}
                        title="Create an additional administrator override booking in this slot"
                      >
                        ⚡ Override Slot
                      </button>
                    )}
                  </div>
                </div>
              )}
            </>
          ) : (
            <form onSubmit={handleSave} className="booking-form">
              <div className="field-row">
                <div className="field">
                  <label htmlFor="edit-studio">Studio</label>
                  <select
                    id="edit-studio"
                    value={studioName}
                    onChange={(e) => setStudioName(e.target.value as StudioId)}
                  >
                    {STUDIOS.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.fullLabel}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="field">
                  <label htmlFor="edit-status">Status</label>
                  <select
                    id="edit-status"
                    value={status}
                    onChange={(e) => setStatus(e.target.value as BookingStatus)}
                  >
                    {STATUS_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="field-row">
                <div className="field">
                  <label htmlFor="edit-language">Language</label>
                  <select
                    id="edit-language"
                    value={language}
                    onChange={(e) => setLanguage(e.target.value as ShowLanguage)}
                  >
                    {LANGUAGES.map((l) => (
                      <option key={l} value={l}>
                        {LANGUAGE_LABEL[l]}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="field">
                  <label htmlFor="edit-script">Script status</label>
                  <select
                    id="edit-script"
                    value={scriptStatus}
                    onChange={(e) => setScriptStatus(e.target.value as ScriptApproval)}
                  >
                    {SCRIPT_OPTIONS.map((s) => (
                      <option key={s.value} value={s.value}>
                        {s.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="field">
                <label className="checkbox" style={{ display: 'flex', alignItems: 'center', gap: '0.45rem' }}>
                  <input
                    type="checkbox"
                    checked={selfEdit}
                    onChange={(e) => {
                      setSelfEdit(e.target.checked);
                      if (e.target.checked) setEditorId('');
                    }}
                  />
                  <span>RJ will edit audio themselves (Self-edit)</span>
                </label>
              </div>

              {!selfEdit && (
                <div className="field">
                  <label htmlFor="edit-editor">Assigned editor</label>
                  <select
                    id="edit-editor"
                    value={editorId}
                    onChange={(e) => setEditorId(e.target.value)}
                  >
                    <option value="">Not assigned</option>
                    {availableEditors.map((ed) => (
                      <option key={ed.id} value={ed.id}>
                        {ed.full_name} ({ed.role})
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div className="field">
                <label htmlFor="edit-notes">
                  Notes <span className="hint">(up to {BOOKING_NOTES_MAX_LENGTH.toLocaleString()} chars)</span>
                </label>
                <textarea
                  id="edit-notes"
                  rows={3}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  maxLength={BOOKING_NOTES_MAX_LENGTH}
                />
              </div>

              {existingScript?.type !== 'file' && (
                <div className="field">
                  <label htmlFor="edit-script-text">
                    Submitted Script <span className="hint">(up to {BOOKING_SCRIPT_MAX_LENGTH.toLocaleString()} chars)</span>
                  </label>
                  <textarea
                    id="edit-script-text"
                    rows={5}
                    value={submittedScript}
                    onChange={(e) => setSubmittedScript(e.target.value)}
                    maxLength={BOOKING_SCRIPT_MAX_LENGTH}
                  />
                  <p className="booking-script-meta">
                    {submittedScript.length.toLocaleString()} / {BOOKING_SCRIPT_MAX_LENGTH.toLocaleString()} characters
                  </p>
                </div>
              )}

              <div className="dialog-actions">
                <button type="submit" className="btn btn-solid" disabled={busy}>
                  {busy ? 'Saving…' : 'Save Changes'}
                </button>
                <button
                  type="button"
                  className="btn btn-ghost"
                  onClick={() => setEditing(false)}
                  disabled={busy}
                >
                  Cancel
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
