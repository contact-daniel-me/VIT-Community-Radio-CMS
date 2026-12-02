import { useMemo } from 'react';
import type { BookingWithPeople, CalendarDay, CalendarSlot, SlotState } from '@/services/bookingService';
import {
  formatBookingDate,
  formatDayNumber,
  formatSlotTime,
  hasStudioConflict,
  isoDate,
  type StudioFilter,
  type StudioSlotEntry,
} from '@/utils/studio';

/**
 * The weekly studio grid.
 *
 * Monday to Sunday, divided per time slot into three independent studio rows
 * (Studio 1 – Main On-Air Studio, Studio 2 – Production Studio, Studio 3 – Podcast Suite),
 * or focused on a single studio when filtered.
 */

const STATE_LABEL: Record<SlotState, string> = {
  AVAILABLE: 'Available',
  NOTICE: 'Inside 24h',
  BOOKED: 'Booked',
  MINE: 'Yours',
  LUNCH: 'Lunch break',
  PAST: 'Past',
  BLOCKED: 'Blocked',
};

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

/** Which states a click should do something with for regular users. */
function isSelectable(state: SlotState): boolean {
  return state === 'AVAILABLE' || state === 'NOTICE' || state === 'MINE';
}

export function StudioCalendar({
  week,
  selected,
  onSelect,
  activeDate,
  onPickDate,
  isAdmin = false,
  today = isoDate(new Date()),
  studioFilter = 'ALL',
  adminBookings = [],
}: {
  week: CalendarDay[];
  selected: { date: string; start: string; studioName?: string } | null;
  onSelect: (slot: CalendarSlot, studio: StudioSlotEntry) => void;
  activeDate?: string;
  onPickDate?: (date: string) => void;
  isAdmin?: boolean;
  today?: string;
  studioFilter?: StudioFilter;
  adminBookings?: BookingWithPeople[];
}) {
  // Every day shares the same row template, so the times column is taken once.
  const rows = useMemo(() => week[0]?.slots ?? [], [week]);

  return (
    <div className="cal" role="group" aria-label="Studio availability, Monday to Sunday">
      <div className="cal-scroll">
        <table className="cal-table">
          <caption className="sr-only">
            Multi-studio availability by day and 30-minute slot across Studios 1, 2, and 3.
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
                        <span>Lunch break (All Studios)</span>
                      </td>
                    ) : null;
                  }

                  const visibleStudios =
                    studioFilter === 'ALL'
                      ? slot.studios
                      : slot.studios.filter((s) => s.studioId === studioFilter);

                  // Single-studio filtered view renders one full-height slot button cleanly
                  if (studioFilter !== 'ALL' && visibleStudios.length === 1) {
                    const entry = visibleStudios[0];
                    const isSelected =
                      selected?.date === slot.date &&
                      selected?.start === slot.start &&
                      (!selected.studioName || selected.studioName === entry.studioId);
                    const slotSelectable = isAdmin || isSelectable(entry.state);
                    const isAdminOverrideSlot =
                      isAdmin && entry.state !== 'AVAILABLE' && entry.state !== 'MINE';
                    const matchedAdminBooking = isAdmin
                      ? hasStudioConflict(adminBookings, slot.date, slot.start, slot.end, entry.studioId)
                      : null;

                    return (
                      <td key={slot.date} className="cal-cell">
                        <button
                          type="button"
                          className={`slot slot-${entry.state.toLowerCase()} ${
                            isSelected ? 'is-selected' : ''
                          } ${isAdminOverrideSlot ? 'is-admin-selectable' : ''}`}
                          disabled={!slotSelectable}
                          aria-pressed={isSelected}
                          title={
                            matchedAdminBooking
                              ? `${entry.fullLabel} — ${matchedAdminBooking.rj?.full_name ?? 'Booked'} (${matchedAdminBooking.reference})`
                              : `${entry.fullLabel} — ${STATE_LONG_LABEL[entry.state]}`
                          }
                          aria-label={`${formatBookingDate(slot.date)}, ${formatSlotTime(
                            slot.start,
                          )} to ${formatSlotTime(slot.end)}, ${entry.fullLabel} — ${
                            STATE_LONG_LABEL[entry.state]
                          }${isAdminOverrideSlot ? ' (Click to manage or override)' : ''}`}
                          onClick={() => onSelect(slot, entry)}
                        >
                          <span aria-hidden="true" className="slot-mark">
                            {slotGlyph(entry.state)}
                          </span>
                          <span className="slot-text">{STATE_LONG_LABEL[entry.state]}</span>
                        </button>
                      </td>
                    );
                  }

                  // All-studios view divides each time cell into 3 compact horizontal sections
                  return (
                    <td key={slot.date} className="cal-cell cal-cell-multi">
                      <div className="studio-slot-stack" role="group" aria-label={`${formatBookingDate(slot.date)} ${formatSlotTime(slot.start)} studios`}>
                        {visibleStudios.map((entry) => {
                          const isSelected =
                            selected?.date === slot.date &&
                            selected?.start === slot.start &&
                            selected?.studioName === entry.studioId;
                          const slotSelectable = isAdmin || isSelectable(entry.state);
                          const isAdminOverrideSlot =
                            isAdmin && entry.state !== 'AVAILABLE' && entry.state !== 'MINE';
                          const matchedAdminBooking = isAdmin
                            ? hasStudioConflict(adminBookings, slot.date, slot.start, slot.end, entry.studioId)
                            : null;

                          const statusText = matchedAdminBooking && entry.state === 'BOOKED'
                            ? matchedAdminBooking.rj?.full_name?.split(' ')[0] || STATE_LABEL[entry.state]
                            : STATE_LABEL[entry.state];

                          return (
                            <button
                              key={entry.studioId}
                              type="button"
                              className={`studio-subslot slot-${entry.state.toLowerCase()} ${
                                isSelected ? 'is-selected' : ''
                              } ${isAdminOverrideSlot ? 'is-admin-selectable' : ''}`}
                              disabled={!slotSelectable}
                              aria-pressed={isSelected}
                              title={
                                matchedAdminBooking
                                  ? `${entry.fullLabel} — Booked by ${matchedAdminBooking.rj?.full_name ?? 'Member'} (${matchedAdminBooking.reference}). Click to view/edit/cancel.`
                                  : `${entry.fullLabel} — ${STATE_LONG_LABEL[entry.state]}`
                              }
                              aria-label={`${formatBookingDate(slot.date)}, ${formatSlotTime(
                                slot.start,
                              )} to ${formatSlotTime(slot.end)}, ${entry.fullLabel} — ${
                                STATE_LONG_LABEL[entry.state]
                              }`}
                              onClick={() => onSelect(slot, entry)}
                            >
                              <span className="studio-subslot-name">{entry.studioId}</span>
                              <span className="studio-subslot-status">
                                <span aria-hidden="true" className="slot-mark">
                                  {slotGlyph(entry.state)}
                                </span>
                                <span className="studio-subslot-text">{statusText}</span>
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <p className="cal-closed-note">
        9:00 AM&ndash;8:00 PM &middot; 30-minute slots &middot; 3 independent studios (S1 Main On-Air, S2 Production, S3 Podcast Suite)
      </p>
    </div>
  );
}

/**
 * Mobile: pick a day, then inspect each time slot divided by studio cleanly down the page.
 */
export function StudioDayList({
  week,
  activeDate,
  onPickDate,
  selected,
  onSelect,
  isAdmin = false,
  today = isoDate(new Date()),
  studioFilter = 'ALL',
  adminBookings = [],
}: {
  week: CalendarDay[];
  activeDate: string;
  onPickDate: (date: string) => void;
  selected: { date: string; start: string; studioName?: string } | null;
  onSelect: (slot: CalendarSlot, studio: StudioSlotEntry) => void;
  isAdmin?: boolean;
  today?: string;
  studioFilter?: StudioFilter;
  adminBookings?: BookingWithPeople[];
}) {
  const day = week.find((d) => d.date === activeDate) ?? week[0];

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

      <ul className="daylist-slots">
        {(day?.slots ?? [])
          .filter((s) => isAdmin || !s.isLunch)
          .map((slot) => {
            const visibleStudios =
              studioFilter === 'ALL'
                ? slot.studios
                : slot.studios.filter((s) => s.studioId === studioFilter);

            if (studioFilter !== 'ALL' && visibleStudios.length === 1) {
              const entry = visibleStudios[0];
              const isSelected =
                selected?.date === slot.date &&
                selected?.start === slot.start &&
                (!selected.studioName || selected.studioName === entry.studioId);
              const slotSelectable = isAdmin || isSelectable(entry.state);
              const isAdminOverrideSlot =
                isAdmin && entry.state !== 'AVAILABLE' && entry.state !== 'MINE';

              return (
                <li key={slot.start}>
                  <button
                    type="button"
                    className={`dayslot slot-${entry.state.toLowerCase()} ${
                      isSelected ? 'is-selected' : ''
                    } ${isAdminOverrideSlot ? 'is-admin-selectable' : ''}`}
                    disabled={!slotSelectable}
                    onClick={() => onSelect(slot, entry)}
                  >
                    <span className="dayslot-time">
                      {formatSlotTime(slot.start)} &ndash; {formatSlotTime(slot.end)}
                    </span>
                    <span className="dayslot-state">
                      {entry.studioId} &middot; {STATE_LONG_LABEL[entry.state]}
                    </span>
                  </button>
                </li>
              );
            }

            return (
              <li key={slot.start} className="daylist-group">
                <div className="daylist-group-time">
                  {formatSlotTime(slot.start)} &ndash; {formatSlotTime(slot.end)}
                </div>
                <div className="daylist-group-studios">
                  {visibleStudios.map((entry) => {
                    const isSelected =
                      selected?.date === slot.date &&
                      selected?.start === slot.start &&
                      selected?.studioName === entry.studioId;
                    const slotSelectable = isAdmin || isSelectable(entry.state);
                    const isAdminOverrideSlot =
                      isAdmin && entry.state !== 'AVAILABLE' && entry.state !== 'MINE';
                    const matchedAdminBooking = isAdmin
                      ? hasStudioConflict(adminBookings, slot.date, slot.start, slot.end, entry.studioId)
                      : null;

                    return (
                      <button
                        key={entry.studioId}
                        type="button"
                        className={`dayslot-studio slot-${entry.state.toLowerCase()} ${
                          isSelected ? 'is-selected' : ''
                        } ${isAdminOverrideSlot ? 'is-admin-selectable' : ''}`}
                        disabled={!slotSelectable}
                        onClick={() => onSelect(slot, entry)}
                      >
                        <span className="dayslot-studio-name">{entry.fullLabel}</span>
                        <span className="dayslot-studio-state">
                          <span aria-hidden="true" className="slot-mark">
                            {slotGlyph(entry.state)}
                          </span>{' '}
                          {matchedAdminBooking && entry.state === 'BOOKED'
                            ? `${matchedAdminBooking.rj?.full_name ?? 'Booked'} (${matchedAdminBooking.reference})`
                            : STATE_LONG_LABEL[entry.state]}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </li>
            );
          })}
      </ul>
    </div>
  );
}
