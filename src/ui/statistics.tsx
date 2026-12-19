import { useEffect, useRef, useState } from "react";
import type { Command } from "./links";
import type { State } from "./admin";
import { translate } from "../domain/config";
import { Field, Notice, api } from "./common";
import type { Period, statistics } from "../runtime/statistics";
type Report = ReturnType<typeof statistics>;
function percent(value: number | null) {
  return value === null
    ? "—"
    : new Intl.NumberFormat("en", {
        style: "percent",
        maximumFractionDigits: 1,
      }).format(value);
}
export function LinkStatistics({
  state,
  command,
  pending,
}: {
  state: State;
  command: Command;
  pending: boolean;
}) {
  const [range, setRange] = useState<Period>("7"),
    [link, setLink] = useState(""),
    [page, setPage] = useState<string[]>([]),
    [attempt, retry] = useState(0);
  const [data, setData] = useState<Report | null>(null),
    [failed, setFailed] = useState(false);
  const focusAfterLoad = useRef<string | null>(null);
  useEffect(() => {
    if (data && focusAfterLoad.current) {
      if (document.activeElement === document.body)
        document.getElementById(focusAfterLoad.current)?.focus();
      focusAfterLoad.current = null;
    }
  }, [data]);
  const before = page.at(-1);
  useEffect(() => {
    const c = new AbortController();
    const query = new URLSearchParams({ period: range });
    if (link) query.set("id", link);
    if (before) query.set("before", before);
    setData(null);
    setFailed(false);
    void api<Report>(
      "/admin/statistics?" + query,
      undefined,
      undefined,
      c.signal,
    ).then(
      (result) => {
        if (!c.signal.aborted) setData(result);
      },
      () => {
        if (!c.signal.aborted) setFailed(true);
      },
    );
    return () => c.abort();
  }, [state.revision, range, link, before, attempt]);
  const titles = state.links.map((l) => translate(l.config, "en").title);
  const names = new Map(
    state.links.map((l, i) => [
      l.id,
      titles.indexOf(titles[i]) === titles.lastIndexOf(titles[i])
        ? titles[i]
        : titles[i] + " (" + (l.config.slug ?? l.id) + ")",
    ]),
  );
  return (
    <section className="link-statistics">
      <h2>Link statistics</h2>
      <p>
        Statistics are enabled by default for each link. Signed-in owner visits
        and test bookings are excluded.
      </p>
      <div className="controls">
        <Field label="Period">
          <select
            value={range}
            onChange={(e) => {
              focusAfterLoad.current = null;
              setRange(e.target.value as Period);
              setPage([]);
            }}
          >
            <option value="7">Last 7 days</option>
            <option value="30">Last 30 days</option>
            <option value="all">All measured time</option>
          </select>
        </Field>
        <Field label="Booking link">
          <select
            value={link}
            onChange={(e) => {
              focusAfterLoad.current = null;
              setLink(e.target.value);
              setPage([]);
            }}
          >
            <option value="">All links</option>
            {state.links.map((l) => (
              <option key={l.id} value={l.id}>
                {names.get(l.id)}
              </option>
            ))}
          </select>
        </Field>
      </div>
      {failed ? (
        <Notice tone="error">
          Statistics could not load.{" "}
          <button onClick={() => retry((x) => x + 1)}>Retry</button>
        </Notice>
      ) : !data ? (
        <p role="status">Loading statistics…</p>
      ) : (
        <>
          <p>
            {data.from && data.until && (
              <>
                Reporting period: {data.from} through {data.until},
                inclusive.{" "}
              </>
            )}
            Days follow the host timezone ({data.zone}) at the time of each
            event. Events in the period can come from different visits. Ratios
            can exceed 100%. A dash means no denominator or no measurement.
          </p>
          {!data.measured ? (
            <Notice>No measured traffic for this period.</Notice>
          ) : null}
          {link && (
            <details>
              <summary>Measurement windows</summary>
              {data.firstMeasuredAt !== null && (
                <p>
                  Collection first enabled{" "}
                  {new Date(data.firstMeasuredAt).toLocaleString("en", {
                    timeZone: data.zone,
                  })}
                  .
                </p>
              )}
              {data.moreWindows && (
                <p>Showing the most recent 32 windows in this period.</p>
              )}
              {data.windows.length ? (
                <ul>
                  {data.windows.map((w) => (
                    <li key={w.segment}>
                      {new Date(w.start).toLocaleString("en", {
                        timeZone: w.zone,
                      })}{" "}
                      –{" "}
                      {w.end
                        ? new Date(w.end).toLocaleString("en", {
                            timeZone: w.zone,
                          })
                        : "ongoing"}{" "}
                      ({w.zone})
                    </li>
                  ))}
                </ul>
              ) : (
                <p>No collection window overlaps this period.</p>
              )}
            </details>
          )}
          <p>
            Active bookings are a current snapshot, including past events and
            bookings confirmed before collection.
          </p>
          {data.links.length === 0 ? (
            <p>No booking links.</p>
          ) : (
            data.links.map((row) => (
              <article className="row-card" key={row.id}>
                <h3>{names.get(row.id) ?? row.title}</h3>
                <button
                  id={"statistics-control-" + row.id}
                  disabled={pending || state.quarantine}
                  onClick={(event) => {
                    focusAfterLoad.current = event.currentTarget.id;
                    void command("set_statistics_collection", {
                      id: row.id,
                      enabled: !row.enabled,
                    }).catch(() => {
                      focusAfterLoad.current = null;
                    });
                  }}
                >
                  {row.enabled ? "Disable collection" : "Enable collection"}
                  <span className="sr">
                    {" "}
                    for {names.get(row.id) ?? row.title}
                  </span>
                </button>
                <dl>
                  {Object.entries({
                    Visits: row.visits,
                    "Reached details": row.details,
                    "Verified confirmations": row.confirmations,
                    "Verified cancellations": row.cancellations,
                    "Visit to details": percent(row.visitToDetails),
                    "Visit to confirmation": percent(row.visitToConfirmation),
                  }).map(([label, value]) => (
                    <div key={label}>
                      <dt>{label}</dt>
                      <dd>{value ?? "—"}</dd>
                    </div>
                  ))}
                  <div>
                    <dt>Active bookings now</dt>
                    <dd>{row.active}</dd>
                  </div>
                </dl>
                {!link && (
                  <button
                    onClick={() => {
                      focusAfterLoad.current = "statistics-daily-heading";
                      setLink(row.id);
                      setPage([]);
                    }}
                  >
                    Daily breakdown
                    <span className="sr">
                      {" "}
                      for {names.get(row.id) ?? row.title}
                    </span>
                  </button>
                )}
              </article>
            ))
          )}
          {link && (
            <>
              <h3 id="statistics-daily-heading" tabIndex={-1}>
                Daily breakdown
              </h3>
              {data.days.length ? (
                <ul>
                  {data.days.map((d) => (
                    <li key={d.day}>
                      <strong>{d.day}</strong> · {d.visits} visits · {d.details}{" "}
                      reached details · {d.confirmations} confirmations ·{" "}
                      {d.cancellations} cancellations ·{" "}
                      {percent(d.visitToDetails)} visit to details ·{" "}
                      {percent(d.visitToConfirmation)} visit to confirmation
                    </li>
                  ))}
                </ul>
              ) : (
                <p>No measured events in this period.</p>
              )}
              {!!page.length && (
                <button
                  onClick={() => {
                    focusAfterLoad.current = "statistics-daily-heading";
                    setPage((p) => p.slice(0, -1));
                  }}
                >
                  Newer days
                </button>
              )}{" "}
              {data.next && (
                <button
                  onClick={() => {
                    focusAfterLoad.current = "statistics-daily-heading";
                    setPage((p) => [...p, data.next!]);
                  }}
                >
                  Older days
                </button>
              )}
            </>
          )}
        </>
      )}
    </section>
  );
}
