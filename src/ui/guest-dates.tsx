import { Temporal } from "@js-temporal/polyfill";
import { midnight } from "../domain/availability";
import type { Locale } from "../domain/config";

type DatePickerProps = {
  first: Temporal.PlainDate;
  month: boolean;
  lang: Locale;
  tz: string;
  today: string;
  until: number;
  active?: string;
  count: (day: string) => number | undefined;
  checking: (day: string) => boolean;
  onPick: (day: string) => void;
  filterLabel: string;
};

export function GuestDates({
  first,
  month,
  lang,
  tz,
  today,
  until,
  active,
  count,
  checking,
  onPick,
  filterLabel,
}: DatePickerProps) {
  const it = lang === "it";
  const weekday = new Intl.DateTimeFormat(lang, {
    weekday: "short",
    timeZone: tz,
  });
  const full = new Intl.DateTimeFormat(lang, {
    dateStyle: "full",
    timeZone: tz,
  });
  return (
    <div
      role="group"
      aria-label={
        (it ? "Date e numero di orari" : "Dates and start times") +
        " · " +
        filterLabel
      }
    >
      {month && (
        <div className="calendar-weekdays" aria-hidden="true">
          {Array.from({ length: 7 }, (_, index) => (
            <span key={index}>
              {weekday.format(
                midnight(
                  first
                    .subtract({ days: first.dayOfWeek - 1 })
                    .add({ days: index }),
                  tz,
                ),
              )}
            </span>
          ))}
        </div>
      )}
      <div className={"date-tabs" + (month ? " month-dates" : "")}>
        {Array.from({ length: month ? first.daysInMonth : 7 }, (_, index) => {
          const day = first.add({ days: index }),
            key = day.toString(),
            instant = midnight(day, tz);
          const outside = key < today || (until > 0 && instant >= until);
          const pending = !outside && checking(key);
          const n = pending || outside ? undefined : count(key);
          const status = outside
            ? it
              ? "Fuori intervallo"
              : "Outside booking window"
            : pending
              ? it
                ? "Verifica in corso"
                : "Checking"
              : n === undefined
                ? it
                  ? "Da verificare"
                  : "Check availability"
                : n === 0
                  ? it
                    ? "Nessun orario"
                    : "No starts"
                  : n +
                    (it
                      ? n === 1
                        ? " orario"
                        : " orari"
                      : n === 1
                        ? " start"
                        : " starts");
          const indicator = outside ? "×" : pending ? "…" : (n ?? "?");
          const unavailable =
            outside || pending || n === 0 || (!month && n === undefined);
          return (
            <button
              key={key}
              type="button"
              data-day={key}
              data-state={
                outside
                  ? "outside"
                  : pending
                    ? "checking"
                    : n === undefined
                      ? "unknown"
                      : n === 0
                        ? "empty"
                        : "available"
              }
              disabled={outside}
              aria-disabled={unavailable}
              tabIndex={unavailable && key !== active ? -1 : undefined}
              style={
                month && index === 0
                  ? { gridColumnStart: first.dayOfWeek }
                  : undefined
              }
              aria-description={
                full.format(instant) + " · " + status + " · " + filterLabel
              }
              title={status}
              aria-pressed={key === active && n !== undefined && n > 0}
              onClick={() => {
                if (!unavailable) onPick(key);
              }}
            >
              {!month && weekday.format(instant)}
              <strong>{day.day}</strong>
              <small>{indicator}</small>
            </button>
          );
        })}
      </div>
    </div>
  );
}
