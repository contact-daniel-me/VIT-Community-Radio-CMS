import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type Ref } from 'react';
import { createPortal } from 'react-dom';
import type { BookingWithPeople, CalendarDay, CalendarSlot, SlotState } from '@/services/bookingService';
import {
  formatBookingDate,
  formatDayNumber,
  formatSlotTime,
  hasStudioConflict,
  isoDate,
  type StudioSlotEntry,
} from '@/utils/studio';

/**
 * The weekly studio calendar & mobile day selector.
 *
 * Each date/time slot displays a single overall status button (+ Available,
 * ! Inside 24 hours, × Booked, ● Yours, – Past, ⊘ Blocked, ☕ Lunch break).
 * Clicking an actionable slot opens a contextual "Select a Studio" popover
 * directly below that button showing independent real-time availability for
 * Studio 1, Studio 2, and Studio 3.
 */

const STATE_LONG_LABEL: Record<SlotState, string> = {
  AVAILABLE: 'Available',
  NOTICE: 'Inside 24 hours',
  BOOKED: 'Booked',
  MINE: 'Your booking',
  LUNCH: 'Lunch break',
  PAST: 'Past',
  BLOCKED: 'Blocked',
};

function slotGlyph(state: SlotState): string {
  switch (state) {
    case 'MINE':
      return '●';
    case 'BOOKED':
      return '×';
    case 'PAST':
      return '–';
    case 'NOTICE':
      return '!';
    case 'BLOCKED':
      return '⊘';
    case 'LUNCH':
      return '☕';
    default:
      return '+';
  }
}

/**
 * Summarizes the 3 independent studio states into a single calendar cell state.
 * A slot stays Available (or Inside 24h) as long as at least one studio can be
 * booked; it only becomes Booked when all three studios are booked.
 */
function summarizeSlotState(slot: CalendarSlot): SlotState {
  if (slot.isLunch) return 'LUNCH';
  if (slot.studios.every((s) => s.state === 'BLOCKED')) return 'BLOCKED';
  if (slot.studios.every((s) => s.state === 'PAST')) return 'PAST';
  if (slot.studios.some((s) => s.state === 'AVAILABLE')) return 'AVAILABLE';
  if (slot.studios.some((s) => s.state === 'NOTICE')) return 'NOTICE';
  if (slot.studios.some((s) => s.state === 'MINE')) return 'MINE';
  return 'BOOKED';
}

function buildSlotTooltip(slot: CalendarSlot, summaryState: SlotState): string {
  const freeCount = slot.studios.filter(
    (s) => s.state === 'AVAILABLE' || s.state === 'NOTICE',
  ).length;

  if (summaryState === 'AVAILABLE' || summaryState === 'NOTICE') {
    const label = freeCount === slot.studios.length
      ? 'All 3 studios available'
      : `${freeCount} of ${slot.studios.length} studios available`;
    return `${STATE_LONG_LABEL[summaryState]} — ${label}. Click to select a studio.`;
  }
  if (summaryState === 'BOOKED') {
    return 'All 3 studios booked';
  }
  return STATE_LONG_LABEL[summaryState];
}

function StudioSelectorMenu({
  slot,
  isAdmin,
  adminBookings,
  selected,
  onPickStudio,
  popoverRef,
  className = '',
  style,
}: {
  slot: CalendarSlot;
  isAdmin: boolean;
  adminBookings: BookingWithPeople[];
  selected: { date: string; start: string; studioName?: string } | null;
  onPickStudio: (slot: CalendarSlot, studio: StudioSlotEntry) => void;
  popoverRef?: Ref<HTMLDivElement>;
  className?: string;
  style?: CSSProperties;
}) {
  const hasMineWithoutFree =
    !isAdmin &&
    slot.studios.some((s) => s.state === 'MINE') &&
    !slot.studios.some((s) => s.state === 'AVAILABLE' || s.state === 'NOTICE');

  return (
    <div
      ref={popoverRef}
      className={`studio-popover ${className}`.trim()}
      style={style}
      role="dialog"
      aria-label={`Select a Studio for ${formatBookingDate(slot.date, { short: true })}, ${formatSlotTime(slot.start)}`}
    >
      <div className="studio-popover-head">
        <span className="studio-popover-title">Select a Studio</span>
        <span className="studio-popover-time">
          {formatSlotTime(slot.start)} &ndash; {formatSlotTime(slot.end)}
        </span>
      </div>

      <ul className="studio-popover-list">
        {slot.studios.map((entry) => {
          const matchedAdminBooking = isAdmin
            ? hasStudioConflict(adminBookings, slot.date, slot.start, slot.end, entry.studioId)
            : null;
          const isStudioAvailable = entry.state === 'AVAILABLE' || entry.state === 'NOTICE';
          const canSelect = isAdmin || isStudioAvailable;
          const isSelected =
            selected?.date === slot.date &&
            selected?.start === slot.start &&
            selected?.studioName === entry.studioId;

          let statusText = STATE_LONG_LABEL[entry.state];
          if (entry.state === 'NOTICE') statusText = 'Inside 24h';
          if (entry.state === 'BOOKED') {
            statusText = matchedAdminBooking?.rj?.full_name
              ? `Booked · ${matchedAdminBooking.rj.full_name}`
              : 'Booked';
          }

          return (
            <li key={entry.studioId}>
              <button
                type="button"
                className={`studio-popover-option status-${entry.state.toLowerCase()} ${
                  isSelected ? 'is-selected' : ''
                } ${isAdmin && !isStudioAvailable ? 'is-admin-action' : ''}`}
                disabled={!canSelect}
                title={
                  matchedAdminBooking
                    ? `${entry.fullLabel} — Booked by ${matchedAdminBooking.rj?.full_name ?? 'Member'} (${matchedAdminBooking.reference}). Click to manage or override.`
                    : `${entry.fullLabel} — ${statusText}`
                }
                onClick={() => onPickStudio(slot, entry)}
              >
                <span className="studio-popover-studio">{entry.fullLabel}</span>
                <span className={`studio-popover-status status-${entry.state.toLowerCase()}`}>
                  {statusText}
                </span>
              </button>
            </li>
          );
        })}
      </ul>

      {hasMineWithoutFree && (
        <p className="studio-popover-footnote">
          Manage your existing reservation under My bookings.
        </p>
      )}
    </div>
  );
}

interface PopoverCoords {
  top: number;
  left: number;
  placeAbove: boolean;
}

export function StudioCalendar({
  week,
  selected,
  onSelect,
  activeDate,
  onPickDate,
  isAdmin = false,
  today = isoDate(new Date()),
  adminBookings = [],
}: {
  week: CalendarDay[];
  selected: { date: string; start: string; studioName?: string } | null;
  onSelect: (slot: CalendarSlot, studio: StudioSlotEntry) => void;
  activeDate?: string;
  onPickDate?: (date: string) => void;
  isAdmin?: boolean;
  today?: string;
  adminBookings?: BookingWithPeople[];
}) {
  // Every day shares the same row template, so the times column is taken once.
  const rows = useMemo(() => week[0]?.slots ?? [], [week]);

  const [openSlotKey, setOpenSlotKey] = useState<string | null>(null);
  const [popoverCoords, setPopoverCoords] = useState<PopoverCoords | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);

  // Locate the currently opened slot dynamically from live `week` data so
  // status indicators stay fresh if bookings update while open.
  const openSlot = useMemo(() => {
    if (!openSlotKey) return null;
    for (const day of week) {
      for (const s of day.slots) {
        if (`${s.date}|${s.start}` === openSlotKey) return s;
      }
    }
    return null;
  }, [openSlotKey, week]);

  const computeCoords = useCallback((btn: HTMLButtonElement): PopoverCoords => {
    const rect = btn.getBoundingClientRect();
    const popWidth = Math.min(286, window.innerWidth - 16);
    const estHeight = 205;
    const placeAbove =
      rect.bottom + estHeight > window.innerHeight && rect.top > estHeight + 12;
    const rawLeft = rect.left;
    const clampedLeft = Math.max(8, Math.min(rawLeft, window.innerWidth - popWidth - 8));
    const top = placeAbove ? rect.top - 6 : rect.bottom + 6;
    return { top, left: clampedLeft, placeAbove };
  }, []);

  // Close popover when week view changes
  useEffect(() => {
    setOpenSlotKey(null);
    triggerRef.current = null;
  }, [week]);

  // Close on outside click or Escape, and reposition on scroll/resize
  useEffect(() => {
    if (!openSlotKey) return;

    const handlePointerDown = (e: MouseEvent | TouchEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (popoverRef.current?.contains(target)) return;
      if (triggerRef.current?.contains(target)) return;
      setOpenSlotKey(null);
      triggerRef.current = null;
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpenSlotKey(null);
        triggerRef.current?.focus();
        triggerRef.current = null;
      }
    };

    const handleReposition = () => {
      if (!triggerRef.current || !document.body.contains(triggerRef.current)) {
        setOpenSlotKey(null);
        return;
      }
      setPopoverCoords(computeCoords(triggerRef.current));
    };

    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('touchstart', handlePointerDown, { passive: true });
    document.addEventListener('keydown', handleKeyDown);
    window.addEventListener('resize', handleReposition);
    window.addEventListener('scroll', handleReposition, true);

    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('touchstart', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('resize', handleReposition);
      window.removeEventListener('scroll', handleReposition, true);
    };
  }, [openSlotKey, computeCoords]);

  const handleToggleSlot = (slot: CalendarSlot, btnEl: HTMLButtonElement) => {
    const key = `${slot.date}|${slot.start}`;
    if (openSlotKey === key) {
      setOpenSlotKey(null);
      triggerRef.current = null;
      return;
    }
    triggerRef.current = btnEl;
    setPopoverCoords(computeCoords(btnEl));
    setOpenSlotKey(key);
  };

  const handlePickStudio = (slot: CalendarSlot, entry: StudioSlotEntry) => {
    setOpenSlotKey(null);
    triggerRef.current = null;
    onSelect(slot, entry);
  };

  return (
    <div className="cal" role="group" aria-label="Studio availability, Monday to Sunday">
      <div className="cal-scroll">
        <table className="cal-table">
          <caption className="sr-only">
            Weekly studio availability by day and 30-minute slot. Click Available to select Studio 1, Studio 2, or Studio 3.
          </caption>
          <thead>
            <tr>
              <th scope="col" className="cal-corner">
                <span className="sr-only">Time</span>
              </th>
              {week.map((day) => {
                const isTodayDate = day.date === today;
                const isPastDate = day.date < today;
                const isUpcomingDate = day.date > today;
                const isActiveDate = activeDate === day.date;

                return (
                  <th
                    key={day.date}
                    scope="col"
                    className={`cal-head ${isTodayDate ? 'is-today' : ''} ${
                      isPastDate ? 'is-past' : ''
                    } ${isUpcomingDate ? 'is-upcoming' : ''} ${
                      day.isBlocked ? 'is-blocked' : ''
                    } ${isActiveDate ? 'is-active' : ''}`}
                  >
                    <button
                      type="button"
                      className="cal-head-btn"
                      onClick={() => onPickDate?.(day.date)}
                      title={`Select ${formatBookingDate(day.date)}`}
                      aria-label={`${formatBookingDate(day.date)}${
                        isTodayDate ? ' (Today)' : isPastDate ? ' (Past date)' : ''
                      }`}
                    >
                      <span className="cal-head-day">
                        {formatBookingDate(day.date, { short: true }).split(',')[0]}
                      </span>
                      <span className="cal-head-date">{formatDayNumber(day.date)}</span>
                      {isTodayDate && <span className="cal-today-tag">Today</span>}
                      {isPastDate && <span className="cal-past-tag">Past</span>}
                      {day.isBlocked && (
                        <span
                          className="cal-blocked-tag"
                          title={
                            day.holidayReason
                              ? `Studio closed: ${day.holidayReason}`
                              : 'Studio closed: Holiday / Maintenance'
                          }
                        >
                          Blocked
                        </span>
                      )}
                    </button>
                  </th>
                );
              })}
            </tr>
          </thead>

          <tbody>
            {rows.map((row, rowIndex) => (
              <tr key={row.start} className={row.isLunch ? 'cal-row-lunch' : undefined}>
                <th scope="row" className="cal-time">
                  {formatSlotTime(row.start)}
                </th>

                {week.map((day) => {
                  const slot = day.slots[rowIndex];

                  if (slot.isLunch && !isAdmin) {
                    return day === week[0] ? (
                      <td
                        key={slot.date}
                        className="cal-lunch"
                        colSpan={week.length}
                        aria-label="Lunch break, all studios closed"
                      >
                        <span>Lunch break</span>
                      </td>
                    ) : null;
                  }

                  const summaryState = summarizeSlotState(slot);
                  const slotKey = `${slot.date}|${slot.start}`;
                  const isOpen = openSlotKey === slotKey;
                  const isSelected =
                    (selected?.date === slot.date && selected?.start === slot.start) || isOpen;

                  const canOpenPopover =
                    isAdmin ||
                    summaryState === 'AVAILABLE' ||
                    summaryState === 'NOTICE' ||
                    summaryState === 'MINE';

                  const isAdminOverrideSlot =
                    isAdmin && summaryState !== 'AVAILABLE' && summaryState !== 'MINE';

                  const tooltipText = buildSlotTooltip(slot, summaryState);

                  return (
                    <td key={slot.date} className="cal-cell">
                      <button
                        type="button"
                        className={`slot slot-${summaryState.toLowerCase()} ${
                          isSelected ? 'is-selected' : ''
                        } ${isAdminOverrideSlot ? 'is-admin-selectable' : ''}`}
                        disabled={!canOpenPopover}
                        aria-expanded={canOpenPopover ? isOpen : undefined}
                        aria-haspopup={canOpenPopover ? 'dialog' : undefined}
                        title={tooltipText}
                        aria-label={`${formatBookingDate(slot.date)}, ${formatSlotTime(
                          slot.start,
                        )} to ${formatSlotTime(slot.end)} — ${tooltipText}`}
                        onClick={(e) => handleToggleSlot(slot, e.currentTarget)}
                      >
                        <span aria-hidden="true" className="slot-mark">
                          {slotGlyph(summaryState)}
                        </span>
                        <span className="slot-text">{STATE_LONG_LABEL[summaryState]}</span>
                      </button>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {openSlot &&
        popoverCoords &&
        createPortal(
          <StudioSelectorMenu
            slot={openSlot}
            isAdmin={isAdmin}
            adminBookings={adminBookings}
            selected={selected}
            onPickStudio={handlePickStudio}
            popoverRef={popoverRef}
            className={`studio-popover-floating ${popoverCoords.placeAbove ? 'is-above' : ''}`}
            style={{
              top: `${popoverCoords.top}px`,
              left: `${popoverCoords.left}px`,
            }}
          />,
          document.body,
        )}
    </div>
  );
}

/**
 * Mobile: pick a day, then tap an Available slot to choose a studio from the
 * contextual dropdown directly below that slot button.
 */
export function StudioDayList({
  week,
  activeDate,
  onPickDate,
  selected,
  onSelect,
  isAdmin = false,
  today = isoDate(new Date()),
  adminBookings = [],
}: {
  week: CalendarDay[];
  activeDate: string;
  onPickDate: (date: string) => void;
  selected: { date: string; start: string; studioName?: string } | null;
  onSelect: (slot: CalendarSlot, studio: StudioSlotEntry) => void;
  isAdmin?: boolean;
  today?: string;
  adminBookings?: BookingWithPeople[];
}) {
  const day = week.find((d) => d.date === activeDate) ?? week[0];
  const [openSlotKey, setOpenSlotKey] = useState<string | null>(null);
  const listRef = useRef<HTMLUListElement | null>(null);

  // Close open dropdown when changing active day or reloading week
  useEffect(() => {
    setOpenSlotKey(null);
  }, [activeDate, week]);

  // Close when tapping outside the open slot item or pressing Escape
  useEffect(() => {
    if (!openSlotKey) return;

    const handlePointerDown = (e: MouseEvent | TouchEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;
      const openItem = listRef.current?.querySelector(`[data-slot-key="${openSlotKey}"]`);
      if (openItem && openItem.contains(target)) return;
      setOpenSlotKey(null);
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpenSlotKey(null);
    };

    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('touchstart', handlePointerDown, { passive: true });
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('touchstart', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [openSlotKey]);

  return (
    <div className="daylist">
      <div className="daylist-days" role="tablist" aria-label="Choose a day">
        {week.map((d) => {
          const isTodayDate = d.date === today;
          const isPastDate = d.date < today;

          return (
            <button
              key={d.date}
              type="button"
              role="tab"
              aria-selected={d.date === activeDate}
              className={`daylist-day ${d.date === activeDate ? 'is-active' : ''} ${
                isTodayDate ? 'is-today' : ''
              } ${isPastDate ? 'is-past' : ''} ${d.isBlocked ? 'is-blocked' : ''}`}
              onClick={() => onPickDate(d.date)}
            >
              <span className="daylist-dow">
                {formatBookingDate(d.date, { short: true }).split(',')[0]}
              </span>
              <span className="daylist-num">{formatDayNumber(d.date)}</span>
              {isTodayDate && (
                <span className="cal-today-tag" style={{ marginTop: '0.15rem' }}>
                  Today
                </span>
              )}
              {isPastDate && (
                <span className="cal-past-tag" style={{ marginTop: '0.15rem' }}>
                  Past
                </span>
              )}
              {d.isBlocked && (
                <span className="cal-blocked-tag" style={{ marginTop: '0.15rem' }}>
                  Blocked
                </span>
              )}
            </button>
          );
        })}
      </div>

      {day?.isBlocked && (
        <div
          className="banner banner-info"
          style={{ margin: '0 0 1rem 0', fontSize: '0.86rem' }}
          role="status"
        >
          <strong>Studio closed:</strong>{' '}
          {day.holidayReason ||
            'Studio bookings are unavailable on this date due to a holiday or scheduled closure.'}
        </div>
      )}

      <ul ref={listRef} className="daylist-slots">
        {(day?.slots ?? [])
          .filter((s) => isAdmin || !s.isLunch)
          .map((slot) => {
            const summaryState = summarizeSlotState(slot);
            const slotKey = `${slot.date}|${slot.start}`;
            const isOpen = openSlotKey === slotKey;
            const isSelected =
              (selected?.date === slot.date && selected?.start === slot.start) || isOpen;

            const canOpenPopover =
              isAdmin ||
              summaryState === 'AVAILABLE' ||
              summaryState === 'NOTICE' ||
              summaryState === 'MINE';

            const isAdminOverrideSlot =
              isAdmin && summaryState !== 'AVAILABLE' && summaryState !== 'MINE';

            const tooltipText = buildSlotTooltip(slot, summaryState);

            return (
              <li
                key={slot.start}
                data-slot-key={slotKey}
                className={`daylist-item ${isOpen ? 'is-open' : ''}`}
              >
                <div className="daylist-item-row">
                  <span className="daylist-time">
                    {formatSlotTime(slot.start)} &ndash; {formatSlotTime(slot.end)}
                  </span>

                  <button
                    type="button"
                    className={`dayslot slot-${summaryState.toLowerCase()} ${
                      isSelected ? 'is-selected' : ''
                    } ${isAdminOverrideSlot ? 'is-admin-selectable' : ''}`}
                    disabled={!canOpenPopover}
                    aria-expanded={canOpenPopover ? isOpen : undefined}
                    aria-haspopup={canOpenPopover ? 'dialog' : undefined}
                    title={tooltipText}
                    onClick={() => setOpenSlotKey((prev) => (prev === slotKey ? null : slotKey))}
                  >
                    <span aria-hidden="true" className="slot-mark">
                      {slotGlyph(summaryState)}
                    </span>
                    <span>{STATE_LONG_LABEL[summaryState]}</span>
                  </button>
                </div>

                {isOpen && (
                  <StudioSelectorMenu
                    slot={slot}
                    isAdmin={isAdmin}
                    adminBookings={adminBookings}
                    selected={selected}
                    className="studio-popover-inline"
                    onPickStudio={(s, entry) => {
                      setOpenSlotKey(null);
                      onSelect(s, entry);
                    }}
                  />
                )}
              </li>
            );
          })}
      </ul>
    </div>
  );
}
