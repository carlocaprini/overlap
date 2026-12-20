import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent,
} from "react";
import { translate } from "../domain/config";
import {
  partitionByHost,
  weeklyParts,
  type WeeklyWindows,
} from "../domain/weekly-view";
import type { Saved } from "./links";
import "./weekly.css";

const days = [
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
  "Sunday",
];
const empty = (): WeeklyWindows => Array.from({ length: 7 }, () => []);
const time = (n: number) =>
  `${String(Math.floor(n / 60)).padStart(2, "0")}:${String(n % 60).padStart(2, "0")}`;
const parseTime = (value: string): number | null => {
  if (!/^(?:[01]\d|2[0-3]):[0-5]\d$|^24:00$/.test(value)) return null;
  const [h, m] = value.split(":").map(Number);
  return h * 60 + m;
};
export type WeeklyDraft = {
  host: WeeklyWindows;
  links: Record<string, WeeklyWindows | null>;
};
export function WeeklyEditor({
  zone,
  links,
  draft,
  setDraft,
  onPendingChange,
}: {
  zone: string;
  links: Saved[];
  draft: WeeklyDraft;
  setDraft: (value: WeeklyDraft) => void;
  onPendingChange?: (pending: boolean) => void;
}) {
  const [target, setTarget] = useState("host");
  const [pendingFields, setPendingFields] = useState(false);
  const markPending = (pending: boolean) => {
    setPendingFields(pending);
    onPendingChange?.(pending);
  };
  const discardFields = () => {
    if (pendingFields && !confirm("Discard the unapplied interval edits?"))
      return false;
    markPending(false);
    return true;
  };
  const [mobileDay, setMobileDay] = useState(0);
  const modal = useRef<HTMLDialogElement>(null);
  const editorStart = useRef<HTMLInputElement>(null);
  const previousFocus = useRef<HTMLElement | null>(null);
  const [preview, setPreview] = useState<{
    day: number;
    start: number;
    end: number;
  } | null>(null);
  const previewRef = useRef<{ day: number; start: number; end: number } | null>(
    null,
  );
  const drag = useRef<{
    id: string;
    day: number;
    index: number | null;
    mode: "create" | "move" | "start" | "end";
    x: number;
    y: number;
    start: number;
    end: number;
    height: number;
    moved: boolean;
  } | null>(null);
  const suppressClick = useRef(false);

  const [visible, setVisible] = useState(
    () =>
      new Set([
        "host",
        ...links
          .filter((l) => l.config.enabled && l.config.schedule.weekly !== null)
          .map((l) => l.id),
      ]),
  );
  const [convert, setConvert] = useState<string | null>(null);
  useEffect(() => {
    if (!convert) return;
    previousFocus.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    modal.current?.showModal();
    return () => {
      modal.current?.close();
      previousFocus.current?.focus();
    };
  }, [convert]);
  const [selected, setSelected] = useState<{
    day: number;
    index: number;
  } | null>(null);
  const [day, setDay] = useState(0);
  const [start, setStart] = useState("09:00");
  const [end, setEnd] = useState("17:00");
  const [error, setError] = useState("");
  const schedule = (id: string) =>
    id === "host" ? draft.host : (draft.links[id] ?? draft.host);
  const linkName = (link: Saved) =>
    translate(link.config, "en").title || "Untitled link";
  const names = useMemo(() => {
    const counts = new Map<string, number>();
    for (const link of links)
      counts.set(linkName(link), (counts.get(linkName(link)) ?? 0) + 1);
    return new Map(
      links.map((link, index) => {
        const title = linkName(link);
        return [
          link.id,
          counts.get(title)! > 1 || title === "Host"
            ? `${title} (link ${index + 1})`
            : title,
        ];
      }),
    );
  }, [links]);
  const name = (id: string) => {
    if (id === "host") return "Host";
    return names.get(id) ?? "Untitled link";
  };
  const update = (week: WeeklyWindows) =>
    setDraft(
      target === "host"
        ? { ...draft, host: week }
        : { ...draft, links: { ...draft.links, [target]: week } },
    );
  const open = (id: string, d: number, i: number) => {
    if (!discardFields()) return;
    setTarget(id);
    if (id !== "host" && draft.links[id] === null) {
      setSelected(null);
      setConvert(id);
      return;
    }
    const [a, b] = schedule(id)[d][i];
    setDay(d);
    setStart(time(a));
    setEnd(time(b));
    setSelected({ day: d, index: i });
    setError("");
    requestAnimationFrame(() => editorStart.current?.focus());
  };
  const add = () => {
    if (!discardFields()) return;
    if (target !== "host" && draft.links[target] === null) {
      setConvert(target);
      return;
    }
    setSelected(null);
    setStart("09:00");
    setEnd("17:00");
    setError("");
  };
  const apply = () => {
    if (target !== "host" && draft.links[target] === null) {
      setConvert(target);
      return;
    }
    const a = parseTime(start),
      b = parseTime(end);
    if (a === null || b === null || a >= 1440 || b === 0 || a === b) {
      setError(
        "Enter valid start and end times. The end may be 24:00; overnight hours are allowed.",
      );
      return;
    }
    const next = structuredClone(schedule(target));
    if (selected && selected.day === day) {
      next[day][selected.index] = [a, b];
      update(next);
      markPending(false);
      setSelected(null);
      setError("Interval updated. Save changes to apply it.");
      return;
    }
    if (selected) next[selected.day].splice(selected.index, 1);
    if (next[day].length >= 8) {
      setError("Each day can have at most eight intervals.");
      return;
    }
    next[day].push([a, b]);
    update(next);
    markPending(false);
    setSelected(null);
    setError("Interval updated. Save changes to apply it.");
  };
  const hostParts = weeklyParts(draft.host);
  const shown = ["host", ...links.map((l) => l.id)].filter((id) =>
    visible.has(id),
  );
  const color = (id: string) => {
    if (id === "host") return "var(--muted)";
    const palette = [
      "var(--primary)",
      "var(--warm)",
      "var(--pink)",
      "var(--text)",
    ];
    const hash = [...id].reduce(
      (n, c) => (Math.imul(n, 31) + c.charCodeAt(0)) >>> 0,
      0,
    );
    return palette[hash % palette.length];
  };
  const begin = (
    e: PointerEvent<HTMLElement>,
    id: string,
    sourceDay: number,
    index: number | null,
    mode: "create" | "move" | "start" | "end",
  ) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    if (!discardFields()) return;
    if (id !== "host" && draft.links[id] === null) {
      setTarget(id);
      setConvert(id);
      return;
    }
    setTarget(id);
    setSelected(null);
    const area = e.currentTarget.closest<HTMLElement>(".weekly-timeline");
    if (!area) return;
    const rect = area.getBoundingClientRect();
    const point = Math.max(
      0,
      Math.min(
        1440,
        Math.round(((e.clientY - rect.top) / rect.height) * 96) * 15,
      ),
    );
    const pair =
      index === null ? [point, point] : schedule(id)[sourceDay][index];
    if (index !== null && pair[0] > pair[1]) {
      setError(
        "Use the exact editor to change overnight intervals; dragging them across midnight is ambiguous.",
      );
      return;
    }
    drag.current = {
      id,
      day: sourceDay,
      index,
      mode,
      x: e.clientX,
      y: e.clientY,
      start: pair[0],
      end: pair[1],
      height: rect.height,
      moved: false,
    };
    previewRef.current = null;
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const moving = (e: PointerEvent<HTMLElement>) => {
    const item = drag.current;
    if (!item) return;
    const delta = Math.round(((e.clientY - item.y) / item.height) * 96) * 15;
    if (Math.abs(e.clientY - item.y) > 3 || Math.abs(e.clientX - item.x) > 3)
      item.moved = true;
    const hovered = document
      .elementFromPoint(e.clientX, e.clientY)
      ?.closest<HTMLElement>("[data-weekday]");
    const destination =
      item.mode === "move" && hovered
        ? Number(hovered.dataset.weekday)
        : item.day;
    let a = item.start,
      b = item.end;
    if (item.mode === "move") {
      const desired = Math.round((a + delta) / 15) * 15;
      if (desired < 0 || desired + b - a > 1440) {
        previewRef.current = null;
        setPreview(null);
        setError(
          "Dragging across midnight is unavailable. Use the exact editor to change overnight hours.",
        );
        return;
      }
      a = desired;
      b = a + item.end - item.start;
    }
    if (item.mode === "start")
      a = Math.max(
        0,
        Math.min(
          Math.floor((b - 1) / 15) * 15,
          Math.round((a + delta) / 15) * 15,
        ),
      );
    if (item.mode === "end")
      b = Math.max(
        Math.ceil((a + 1) / 15) * 15,
        Math.min(1440, Math.round((b + delta) / 15) * 15),
      );
    if (item.mode === "create") {
      const end = Math.max(0, Math.min(1440, item.start + delta));
      a = Math.min(item.start, end);
      b = Math.max(item.start, end);
    }
    previewRef.current = { day: destination, start: a, end: b };
    setPreview(previewRef.current);
  };
  const finish = () => {
    const item = drag.current;
    const preview = previewRef.current;
    drag.current = null;
    previewRef.current = null;
    if (!item) return;
    if (item.moved && preview && preview.end > preview.start) {
      const next = structuredClone(schedule(item.id));
      if (item.index !== null && item.day === preview.day) {
        next[item.day][item.index] = [preview.start, preview.end];
      } else {
        if (item.index !== null) next[item.day].splice(item.index, 1);
      }
      if (
        (item.index === null || item.day !== preview.day) &&
        next[preview.day].length >= 8
      )
        setError("Each day can have at most eight intervals.");
      else {
        if (item.index === null || item.day !== preview.day)
          next[preview.day].push([preview.start, preview.end]);
        setDraft(
          item.id === "host"
            ? { ...draft, host: next }
            : { ...draft, links: { ...draft.links, [item.id]: next } },
        );
        setError(
          `${name(item.id)} ${days[preview.day]} ${time(preview.start)}–${time(preview.end)}. Save changes to apply it.`,
        );
      }
      suppressClick.current = item.index !== null;
    }
    setPreview(null);
  };
  return (
    <section className="weekly-overview">
      <h2>Weekly overview</h2>
      <p>
        Typical recurring week in {zone}. Weekly hours shown. Exceptions,
        calendar conflicts, bookings, pauses and booking limits may affect
        actual availability.
      </p>
      <p>
        Host hours restrict link hours even when hidden. Patterned portions lie
        outside host weekly hours; date-specific overrides may change results.
        Overlap does not imply simultaneous bookings.
      </p>
      <details open>
        <summary>Layers</summary>
        <div className="weekly-layers">
          {["host", ...links.map((l) => l.id)].map((id) => {
            const link = links.find((l) => l.id === id);
            return (
              <label key={id}>
                <input
                  type="checkbox"
                  checked={visible.has(id)}
                  onChange={(e) =>
                    setVisible((old) => {
                      const next = new Set(old);
                      if (e.target.checked) next.add(id);
                      else next.delete(id);
                      return next;
                    })
                  }
                />{" "}
                <span
                  aria-hidden="true"
                  className="weekly-swatch"
                  style={{ backgroundColor: color(id) }}
                />{" "}
                {name(id)}{" "}
                {link &&
                  `(${link.config.enabled ? "enabled" : "disabled"}${draft.links[id] === null ? ", inherited" : ", custom hours"})`}
              </label>
            );
          })}
        </div>
      </details>
      <label className="weekly-mobile-day">
        Day{" "}
        <select
          value={mobileDay}
          onChange={(e) => setMobileDay(Number(e.target.value))}
        >
          {days.map((d, i) => (
            <option key={d} value={i}>
              {d}
            </option>
          ))}
        </select>
      </label>
      <p>
        Drag on empty time to create for the selected layer. Drag an interval to
        move it; use its boundary handles to resize. Use the interval editor for
        exact times and overnight changes.
      </p>
      <label>
        Select layer{" "}
        <select
          value={target}
          onChange={(e) => {
            if (!discardFields()) return;
            setTarget(e.target.value);
            setSelected(null);
          }}
        >
          {["host", ...links.map((l) => l.id)].map((id) => (
            <option key={id} value={id}>
              {name(id)}
              {id !== "host" && draft.links[id] === null ? " (inherited)" : ""}
            </option>
          ))}
        </select>
      </label>
      <div className="weekly-grid">
        {days.map((label, d) => (
          <section
            key={label}
            data-weekday={d}
            className={`weekly-day ${d === mobileDay ? "weekly-active-day" : ""}`}
          >
            <h3>{label}</h3>
            <div
              className="weekly-timeline"
              onPointerDown={(e) => begin(e, target, d, null, "create")}
              onPointerMove={moving}
              onPointerUp={finish}
              onPointerCancel={() => {
                drag.current = null;
                setPreview(null);
              }}
            >
              {[0, 6, 12, 18].map((h) => (
                <span
                  key={h}
                  className="weekly-hour"
                  style={{ top: `${(h / 24) * 100}%` }}
                >
                  {time(h * 60)}
                </span>
              ))}
              {shown.flatMap((id, lane) =>
                weeklyParts(schedule(id))
                  .filter((p) => p.day === d)
                  .map((p) => {
                    const pieces =
                      id === "host"
                        ? [{ ...p, withinHost: true }]
                        : partitionByHost(p, hostParts);
                    return (
                      <div
                        key={`${id}-${p.sourceDay}-${p.sourceIndex}`}
                        className="weekly-window"
                        style={
                          {
                            top: `${(p.start / 1440) * 100}%`,
                            height: `${((p.end - p.start) / 1440) * 100}%`,
                            left: `${(lane / shown.length) * 100}%`,
                            width: `${100 / shown.length}%`,
                            "--layer-color": color(id),
                          } as CSSProperties
                        }
                      >
                        {pieces.map((piece, j) => (
                          <span
                            aria-hidden="true"
                            key={j}
                            className={
                              piece.withinHost
                                ? "weekly-fill"
                                : "weekly-fill weekly-outside"
                            }
                            style={{
                              top: `${((piece.start - p.start) / (p.end - p.start)) * 100}%`,
                              height: `${((piece.end - piece.start) / (p.end - p.start)) * 100}%`,
                            }}
                          />
                        ))}
                        <button
                          type="button"
                          className="weekly-window-button"
                          aria-label={`${name(id)} ${time(p.start)}–${time(p.end)}, ${label}${id !== "host" && draft.links[id] === null ? ", inherited" : ""}${id !== "host" && !links.find((l) => l.id === id)?.config.enabled ? ", disabled" : ""}${p.sourceDay !== p.day ? `, continues from ${days[p.sourceDay]}` : ""}${pieces
                            .filter((piece) => !piece.withinHost)
                            .map(
                              (piece) =>
                                `, ${time(piece.start)} to ${time(piece.end)} outside host hours`,
                            )
                            .join("")}`}
                          onPointerDown={(e) =>
                            begin(e, id, p.sourceDay, p.sourceIndex, "move")
                          }
                          onPointerMove={moving}
                          onPointerUp={finish}
                          onPointerCancel={() => {
                            drag.current = null;
                            setPreview(null);
                          }}
                          onClick={() => {
                            if (suppressClick.current) {
                              suppressClick.current = false;
                              return;
                            }
                            open(id, p.sourceDay, p.sourceIndex);
                          }}
                        >
                          {name(id)} {time(p.start)}–{time(p.end)}
                        </button>
                        {p.sourceDay === p.day &&
                          schedule(id)[p.sourceDay][p.sourceIndex][0] <
                            schedule(id)[p.sourceDay][p.sourceIndex][1] && (
                            <>
                              <button
                                type="button"
                                className="weekly-handle weekly-handle-start"
                                aria-label={`Resize start of ${name(id)} ${label} ${time(p.start)} to ${time(p.end)}`}
                                onClick={() => {
                                  if (suppressClick.current) {
                                    suppressClick.current = false;
                                    return;
                                  }
                                  open(id, p.sourceDay, p.sourceIndex);
                                }}
                                onPointerDown={(e) =>
                                  begin(
                                    e,
                                    id,
                                    p.sourceDay,
                                    p.sourceIndex,
                                    "start",
                                  )
                                }
                                onPointerMove={moving}
                                onPointerUp={finish}
                              >
                                <span aria-hidden="true">↕</span>
                              </button>
                              <button
                                type="button"
                                className="weekly-handle weekly-handle-end"
                                aria-label={`Resize end of ${name(id)} ${label} ${time(p.start)} to ${time(p.end)}`}
                                onClick={() => {
                                  if (suppressClick.current) {
                                    suppressClick.current = false;
                                    return;
                                  }
                                  open(id, p.sourceDay, p.sourceIndex);
                                }}
                                onPointerDown={(e) =>
                                  begin(
                                    e,
                                    id,
                                    p.sourceDay,
                                    p.sourceIndex,
                                    "end",
                                  )
                                }
                                onPointerMove={moving}
                                onPointerUp={finish}
                              >
                                <span aria-hidden="true">↕</span>
                              </button>
                            </>
                          )}
                      </div>
                    );
                  }),
              )}
              {preview?.day === d && (
                <div
                  className="weekly-preview"
                  style={{
                    top: `${(preview.start / 1440) * 100}%`,
                    height: `${((preview.end - preview.start) / 1440) * 100}%`,
                  }}
                >
                  {time(preview.start)}–{time(preview.end)}
                </div>
              )}
            </div>
            <div className="weekly-window-list">
              {shown.flatMap((id) =>
                weeklyParts(schedule(id))
                  .filter((p) => p.day === d)
                  .map((p) => (
                    <button
                      type="button"
                      key={`${id}-${p.sourceDay}-${p.sourceIndex}`}
                      aria-label={`${name(id)} ${time(p.start)}–${time(p.end)}${p.sourceDay !== p.day ? ` (continues from ${days[p.sourceDay]})` : ""}${id !== "host" && draft.links[id] === null ? " inherited" : ""}, ${label}${id !== "host" && !links.find((l) => l.id === id)?.config.enabled ? ", disabled" : ""}${
                        id === "host"
                          ? ""
                          : partitionByHost(p, hostParts)
                              .filter((piece) => !piece.withinHost)
                              .map(
                                (piece) =>
                                  `, ${time(piece.start)} to ${time(piece.end)} outside host hours`,
                              )
                              .join("")
                      }`}
                      onClick={() => open(id, p.sourceDay, p.sourceIndex)}
                    >
                      {name(id)} {time(p.start)}–{time(p.end)}
                      {p.sourceDay !== p.day
                        ? ` (continues from ${days[p.sourceDay]})`
                        : ""}
                      {id !== "host" && draft.links[id] === null
                        ? " inherited"
                        : ""}
                    </button>
                  )),
              )}
            </div>
          </section>
        ))}
      </div>
      <fieldset>
        <legend>Interval editor</legend>
        <button type="button" onClick={add}>
          Add interval
        </button>
        <label>
          Weekday{" "}
          <select
            value={day}
            onChange={(e) => {
              setDay(Number(e.target.value));
              markPending(true);
            }}
          >
            {days.map((d, i) => (
              <option value={i} key={d}>
                {d}
              </option>
            ))}
          </select>
        </label>
        <label>
          Start time{" "}
          <input
            ref={editorStart}
            value={start}
            onChange={(e) => {
              setStart(e.target.value);
              markPending(true);
            }}
            placeholder="09:00"
          />
        </label>
        <label>
          End time{" "}
          <input
            value={end}
            onChange={(e) => {
              setEnd(e.target.value);
              markPending(true);
            }}
            placeholder="17:00"
          />
        </label>
        <button type="button" onClick={apply}>
          {selected ? "Update interval" : "Create interval"}
        </button>
        {selected && (
          <button
            type="button"
            onClick={() => {
              const next = structuredClone(schedule(target));
              const [deletedStart, deletedEnd] =
                next[selected.day][selected.index];
              next[selected.day].splice(selected.index, 1);
              update(next);
              markPending(false);
              setSelected(null);
              setError(
                `${name(target)} ${days[selected.day]} ${time(deletedStart)}–${time(deletedEnd)} deleted from the draft. Save changes to apply it.`,
              );
              requestAnimationFrame(() => editorStart.current?.focus());
            }}
          >
            Delete interval
          </button>
        )}
        <p role="status">{error}</p>
      </fieldset>
      {convert && (
        <dialog
          ref={modal}
          aria-label="Convert inherited hours"
          className="weekly-convert"
          onCancel={(e) => {
            e.preventDefault();
            setConvert(null);
          }}
        >
          <p>
            Choose how to start editing {name(convert)}. Future host edits will
            no longer change its configured hours; host hours still restrict
            bookings.
          </p>
          <button
            type="button"
            onClick={() => {
              setDraft({
                ...draft,
                links: {
                  ...draft.links,
                  [convert]: structuredClone(draft.host),
                },
              });
              setTarget(convert);
              setConvert(null);
            }}
          >
            Copy host hours
          </button>
          <button
            type="button"
            onClick={() => {
              setDraft({
                ...draft,
                links: { ...draft.links, [convert]: empty() },
              });
              setTarget(convert);
              setConvert(null);
            }}
          >
            Start empty
          </button>
          <button type="button" onClick={() => setConvert(null)}>
            Cancel
          </button>
        </dialog>
      )}
    </section>
  );
}
