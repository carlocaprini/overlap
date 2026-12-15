import { hasUpcomingHostHours } from "../domain/availability";
import type { AgendaItem } from "../runtime/overview";
import type { State } from "./admin";
import type { Command } from "./links";

type Action = {
  title: string;
  detail: string;
  label: string;
  tab: string;
  booking?: string;
  target?: string;
  setup?: boolean;
  waiting?: boolean;
};
type Navigate = (tab: string, booking?: string, target?: string) => void;

function calendarAction(
  state: State,
  provider: "google" | "icloud",
): Action | undefined {
  const calendars = state.host.calendars;
  const required = new Set(calendars[provider]);
  if (provider === "google" && calendars.destination)
    required.add(calendars.destination);
  if (!required.size && !(provider === "google" && !calendars.destination))
    return;
  const name = provider === "google" ? "Google Calendar" : "iCloud Calendar";
  const health = state.health.find((h) => h.provider === provider);
  const action = (
    title: string,
    detail: string,
    label: string,
    setup = false,
  ) => ({
    setup,
    title,
    detail,
    label,
    tab: "Calendars",
    target: provider + "-calendar",
  });
  if (!health || health.health === "reauth_required")
    return action(
      (health ? "Reconnect " : "Connect ") + name,
      "Overlap needs calendar access to accept new bookings.",
      (health ? "Reconnect " : "Connect ") + name,
      !health && !required.size,
    );
  const sources = [...required].map((id) =>
    health.sources.find((s) => s.id === id),
  );
  if (
    health.nextRetry &&
    health.nextRetry > state.agenda.asOf &&
    health.health !== "permission_lost" &&
    !sources.some(
      (s) =>
        !s ||
        s.health === "permission_lost" ||
        s.health === "reauth_required" ||
        (provider === "google" && s.id === calendars.destination && !s.owner),
    )
  ) {
    const retry = new Intl.DateTimeFormat("en", {
      timeZone: state.host.profile.zone,
      dateStyle: "medium",
      timeStyle: "short",
    }).format(health.nextRetry);
    return {
      ...action(
        name + " is temporarily unavailable",
        "New bookings must wait. The provider permits another check after " +
          retry +
          " · " +
          state.host.profile.zone +
          ".",
        "",
      ),
      waiting: true,
    };
  }
  if (
    ["permission_lost", "unavailable"].includes(health.health) ||
    sources.some(
      (s) =>
        !s?.available ||
        ["unavailable", "permission_lost", "reauth_required"].includes(
          s.health,
        ) ||
        (provider === "google" && s.id === calendars.destination && !s.owner),
    )
  )
    return action(
      name + " is unavailable",
      "Guests cannot book while required calendar access is unavailable.",
      "Review calendar access",
    );
  if (provider === "google" && !calendars.destination)
    return action(
      "Choose a booking calendar",
      "New appointments need a writable destination.",
      "Choose calendar",
      true,
    );
  if (
    health.health !== "verified" ||
    sources.some((s) => s?.health !== "verified")
  )
    return action(
      "Check " + name,
      "Calendar access has not been verified yet.",
      "Check calendars",
    );
}

function priorities(state: State): Action[] {
  if (state.quarantine)
    return [
      {
        title: "Read-only recovery",
        detail:
          "This installation was restored. Review the recovery directory before resuming changes.",
        label: "Review recovery options",
        tab: "Configuration",
      },
    ];
  const actions: Action[] = [];
  if (state.agenda.review && state.agenda.firstReview) {
    const n = state.agenda.review;
    actions.push({
      title: n === 1 ? "One booking needs review" : n + " bookings need review",
      detail:
        "Check the appointment before deciding how to resolve the change.",
      label: "Review booking",
      tab: "Bookings",
      booking: state.agenda.firstReview,
    });
  }
  if (state.agenda.missingMeet)
    actions.push({
      title: "An appointment needs a Meet link",
      detail:
        "Conference creation failed. Open the booking to repair its meeting link.",
      label: "Review meeting link",
      tab: "Bookings",
      booking: state.agenda.missingMeet,
    });
  const enabled = state.links.filter((l) => l.config.enabled);
  for (const provider of ["google", "icloud"] as const) {
    const action = calendarAction(state, provider);
    if (action) actions.push(action);
  }
  if (
    !enabled.length &&
    (state.host.calendars.destination || state.links.length || !actions.length)
  )
    actions.push({
      setup: !state.links.length,
      title: "Enable a booking link",
      detail: "Guests need an enabled invitation to choose a time.",
      label: "Manage links",
      tab: "Links",
    });
  else if (
    enabled.length &&
    !hasUpcomingHostHours(
      state.host,
      state.agenda.asOf,
      Math.max(...enabled.map((l) => l.config.horizon)),
    )
  )
    actions.push({
      title: "Set your available hours",
      detail: "Your schedule has no open hours in the booking window.",
      label: "Set available hours",
      tab: "Availability",
    });
  return actions;
}

export function Overview({
  state,
  navigate,
  command,
  pending,
}: {
  state: State;
  navigate: Navigate;
  command: Command;
  pending: boolean;
}) {
  const { agenda, host } = state;
  const zone = host.profile.zone;
  const formatter = (options: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat("en", { ...options, timeZone: zone });
  const day = formatter({
    weekday: "short",
    month: "short",
    day: "numeric",
  }).format;
  const time = formatter({
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format;
  const stamp = formatter({ dateStyle: "medium", timeStyle: "short" }).format;
  const offset = formatter({ timeZoneName: "shortOffset" });
  const period = (ms: number) =>
    offset.formatToParts(ms).find((p) => p.type === "timeZoneName")?.value;
  const signals = priorities(state);
  const issues = signals.filter((a) => !a.setup && !a.waiting);
  const setup = signals.filter((a) => a.setup && !a.waiting);
  const waiting = signals.filter((a) => a.waiting);
  const primary = issues[0] ?? setup[0];
  const enabled = state.links.filter((l) => l.config.enabled).length;
  const end = (b: AgendaItem) => b.start + b.duration * 60_000;
  const remaining = agenda.today.filter((b) => end(b) > agenda.asOf);
  const earlier = agenda.today.filter((b) => end(b) <= agenda.asOf);
  const featured = remaining[0] ?? agenda.next;
  const nextStart = remaining.find((b) => b.start > agenda.asOf) ?? agenda.next;
  const automatic = state.recoveryCount - agenda.review;
  function row(b: AgendaItem, later = false) {
    const current = b.start <= agenda.asOf && end(b) > agenda.asOf;
    const main = b.id === featured?.id;

    const fold = period(b.start - 86400000) !== period(end(b) + 86400000);
    const clock = (ms: number) => time(ms) + (fold ? " " + period(ms) : "");
    const range =
      (later || day(b.start) !== day(agenda.asOf) ? day(b.start) + " · " : "") +
      clock(b.start) +
      " – " +
      (day(b.start) !== day(end(b)) ? day(end(b)) + " · " : "") +
      clock(end(b));
    return (
      <li key={b.id} className={main ? "featured" : ""}>
        <div>
          {current && b.state === "confirmed" ? (
            <strong className="agenda-marker">In progress</strong>
          ) : b.id === nextStart?.id ? (
            <strong className="agenda-marker">Next appointment</strong>
          ) : null}
          <p className="agenda-time">{range}</p>
          <span>{b.title}</span>
          {" · "}
          <span className="appointment-state" data-state={b.state}>
            {b.state.replaceAll("_", " ")}
          </span>
        </div>
        <button
          className={main && !primary ? "primary" : undefined}
          aria-label={"View booking · " + b.title + " · " + range}
          onClick={() => navigate("Bookings", b.id)}
        >
          View booking
        </button>
      </li>
    );
  }
  return (
    <section className="owner-overview">
      <header>
        <h2>Overview</h2>
        {!primary && !waiting.length && !host.paused && (
          <p>No action needed.</p>
        )}
        {host.paused && (
          <p className="pause-note">
            Bookings paused · New bookings and reschedules are on hold.
          </p>
        )}
      </header>
      {[
        { label: "Needs your attention", actions: issues },
        { label: "Getting started", actions: setup },
      ].map(
        ({ label, actions }) =>
          actions.length > 0 && (
            <section
              className="overview-attention"
              data-setup={actions === setup || undefined}
              key={label}
              aria-label={label}
            >
              <h3>{label}</h3>
              <ul>
                {actions.map((a) => (
                  <li key={a.title}>
                    <div>
                      <strong>{a.title}</strong>
                      <p>{a.detail}</p>
                    </div>
                    <button
                      className={a === primary ? "primary" : undefined}
                      onClick={() => navigate(a.tab, a.booking, a.target)}
                    >
                      {a.label}
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          ),
      )}
      {waiting.map((a) => (
        <p role="status" key={a.title}>
          <strong>{a.title}.</strong> {a.detail}
        </p>
      ))}
      <section className="agenda-panel" aria-label="Today">
        <header>
          <h3>Today</h3>
          <span>
            {day(agenda.asOf)} · {zone}
          </span>
        </header>
        {agenda.today.length ? (
          <>
            <p>
              {agenda.today.length} Overlap appointment
              {agenda.today.length === 1 ? "" : "s"}
            </p>
            {!!remaining.length && (
              <ul className="agenda-list">{remaining.map((b) => row(b))}</ul>
            )}
            {!!earlier.length && (
              <details>
                <summary>Earlier today ({earlier.length})</summary>
                <ul className="agenda-list">{earlier.map((b) => row(b))}</ul>
              </details>
            )}
          </>
        ) : (
          <p>No Overlap appointments today.</p>
        )}
      </section>
      <section className="agenda-panel" aria-label="After today">
        <h3>After today</h3>
        {agenda.next ? (
          <ul className="agenda-list">{row(agenda.next, true)}</ul>
        ) : (
          <p>No later appointments scheduled.</p>
        )}
      </section>
      <details className="overview-settings">
        <summary>
          Booking settings{" "}
          <span>
            {enabled} enabled {enabled === 1 ? "link" : "links"} ·{" "}
            {host.paused ? "Paused" : "Enabled"}
          </span>
        </summary>
        <div>
          <p>
            {host.profile.name} · {zone}
          </p>
          {state.health.map((h) => (
            <p key={h.provider}>
              {h.provider === "google" ? "Google Calendar" : "iCloud Calendar"}{" "}
              · {healthText(h.health)} ·{" "}
              {h.checked ? "last checked " + stamp(h.checked) : "Never checked"}
            </p>
          ))}
          {!state.health.length && <p>No calendars connected.</p>}
          {(["day", "week"] as const).map((period) => {
            const used = state.usage[period];
            if (!used) return null;
            return (
              <p key={period}>
                This {period}: {used.count} /{" "}
                {host.schedule.limits[
                  period === "day" ? "dayCount" : "weekCount"
                ] ?? "unlimited"}{" "}
                meetings · {used.minutes} /{" "}
                {host.schedule.limits[
                  period === "day" ? "dayMinutes" : "weekMinutes"
                ] ?? "unlimited"}{" "}
                minutes
              </p>
            );
          })}
          <div className="actions">
            <button onClick={() => navigate("Calendars")}>
              Calendar settings
            </button>
            <button onClick={() => navigate("Links")}>Booking links</button>
            <button
              disabled={pending || state.quarantine}
              onClick={() => {
                if (
                  confirm(
                    "Change availability for all new bookings and reschedules?",
                  )
                )
                  void command("set_booking_pause", {
                    paused: !host.paused,
                    confirmed: true,
                  }).catch(() => {});
              }}
            >
              {host.paused ? "Resume bookings" : "Pause bookings"}
            </button>
          </div>
        </div>
      </details>
      <p className="overview-footnote">
        {automatic > 0 &&
          `Overlap is processing ${automatic} booking ${automatic === 1 ? "change" : "changes"}. `}
        Updated {time(agenda.asOf)} · {zone}
      </p>
    </section>
  );
}
export function healthText(value: string) {
  const labels: Record<string, string> = {
    verified: "Available",
    unknown: "Not checked",
    unavailable: "Temporarily unavailable",
    reauth_required: "Reconnect required",
    permission_lost: "Permission lost",
  };
  return labels[value] ?? "Not checked";
}
