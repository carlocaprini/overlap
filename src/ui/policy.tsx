import { useId, useRef, useState } from "react";
import {
  hostSchema,
  localDate,
  type Host,
  type Schedule,
} from "../domain/config";
import { Field } from "./common";
const minutes = (s: string) => {
  const [h, m] = s.split(":").map(Number);
  return h * 60 + m;
};
const hm = (n: number) =>
  String(Math.floor(n / 60)).padStart(2, "0") +
  ":" +
  String(n % 60).padStart(2, "0");
const weekdays = [
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
  "Sunday",
];
type Windows = [number, number][];
function WindowsEditor({
  context,
  path,
  attributes,
  rows,
  onChange,
}: {
  context: string;
  path: string;
  attributes: (path: string) => {
    "aria-invalid"?: boolean;
    "aria-describedby"?: string;
  };
  rows: Windows;
  onChange: (w: Windows) => void;
}) {
  return (
    <div className="window-editor">
      {rows.map(([a, b], i) => (
        <div className="window-row" key={i}>
          <input
            {...attributes(`${path}.${i}.0`)}
            aria-label={`Window start, ${context}, interval ${i + 1}`}
            type="time"
            required
            value={hm(a)}
            onChange={(e) =>
              e.target.value &&
              onChange(
                rows.map((w, j) =>
                  i === j ? [minutes(e.target.value), b] : w,
                ),
              )
            }
          />
          <span>–</span>
          <input
            {...attributes(`${path}.${i}.1`)}
            aria-label={`Window end (00:00 means midnight), ${context}, interval ${i + 1}`}
            type="time"
            required
            value={hm(b % 1440)}
            onChange={(e) =>
              e.target.value &&
              onChange(
                rows.map((w, j) =>
                  i === j ? [a, minutes(e.target.value) || 1440] : w,
                ),
              )
            }
          />
          <button
            type="button"
            aria-label={`Remove window, ${context}, interval ${i + 1}`}
            onClick={() => onChange(rows.filter((_, j) => i !== j))}
          >
            ×
          </button>
        </div>
      ))}
      <button
        type="button"
        aria-label={`Add window for ${context}`}
        onClick={() => onChange([...rows, [540, 1020]])}
      >
        Add window
      </button>
    </div>
  );
}
export function Policy({
  value,
  set,
  host = false,
  invalidPaths = [],
  zone,
  errorId,
  hideLimits = false,
}: {
  value: Schedule;
  set: (s: Schedule) => void;
  host?: boolean;
  invalidPaths?: string[];
  zone: string;
  errorId?: string;
  hideLimits?: boolean;
}) {
  const copyTitleId = useId();
  const [copySource, setCopySource] = useState<number | null>(null);
  const [targets, setTargets] = useState<number[]>([]);
  const [copyFeedback, setCopyFeedback] = useState("");
  const copyButton = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const openCopy = (source: number, button: HTMLButtonElement) => {
    copyButton.current = button;
    setCopyFeedback("");
    setTargets([]);
    setCopySource(source);
    requestAnimationFrame(() => dialog.current?.showModal());
  };
  const closeCopy = () => {
    dialog.current?.close();
    setCopySource(null);
    requestAnimationFrame(() => copyButton.current?.focus());
  };
  const attributes = (path: string) => {
    const invalid = invalidPaths.some(
      (issue) => path === issue || path.startsWith(issue + "."),
    );
    return {
      "aria-invalid": invalid || undefined,
      "aria-describedby": invalid ? errorId : undefined,
    };
  };
  return (
    <div className="policy">
      <h3>Weekly hours</h3>
      {!host && (
        <label>
          <input
            type="checkbox"
            checked={!value.weekly}
            onChange={(e) =>
              set({
                ...value,
                weekly: e.target.checked
                  ? null
                  : Array.from({ length: 7 }, () => []),
              })
            }
          />{" "}
          Inherit host hours
        </label>
      )}
      {value.weekly?.map((w, i) => (
        <div className="weekday" key={i}>
          <div className="weekday-name">
            <strong>{weekdays[i]}</strong>
            {!w.length && <small>Closed</small>}
            <button
              type="button"
              onClick={(event) => openCopy(i, event.currentTarget)}
            >
              Copy hours for {weekdays[i]}
            </button>
          </div>
          <WindowsEditor
            path={`weekly.${i}`}
            attributes={attributes}
            context={weekdays[i]}
            rows={w}
            onChange={(rows) =>
              set({
                ...value,
                weekly: value.weekly!.map((old, j) => (j === i ? rows : old)),
              })
            }
          />
        </div>
      ))}
      <p role="status">{copyFeedback}</p>
      {copySource !== null && value.weekly && (
        <dialog
          ref={dialog}
          aria-labelledby={copyTitleId}
          onCancel={(event) => {
            event.preventDefault();
            closeCopy();
          }}
        >
          <h3 id={copyTitleId}>Copy hours from {weekdays[copySource]}</h3>
          <p>
            {value.weekly[copySource].length
              ? value.weekly[copySource]
                  .map(([start, end]) => hm(start) + "–" + hm(end % 1440))
                  .join(", ")
              : "Closed"}
          </p>
          <p>Apply replaces all weekly hours on the selected days.</p>
          <fieldset>
            <legend>Copy to</legend>
            {weekdays.map(
              (day, index) =>
                index !== copySource && (
                  <label key={day}>
                    <input
                      type="checkbox"
                      checked={targets.includes(index)}
                      onChange={(event) =>
                        setTargets(
                          event.target.checked
                            ? [...targets, index]
                            : targets.filter((target) => target !== index),
                        )
                      }
                    />{" "}
                    {day}
                    {value.weekly![index].length > 0
                      ? " (existing hours will be replaced)"
                      : ""}
                  </label>
                ),
            )}
          </fieldset>
          <div className="actions">
            <button
              type="button"
              onClick={() =>
                setTargets([0, 1, 2, 3, 4].filter((day) => day !== copySource))
              }
            >
              Weekdays
            </button>
            <button
              type="button"
              onClick={() =>
                setTargets(
                  weekdays
                    .map((_, day) => day)
                    .filter((day) => day !== copySource),
                )
              }
            >
              All days
            </button>
            <button type="button" onClick={() => setTargets([])}>
              Clear selection
            </button>
          </div>
          <div className="actions">
            <button
              type="button"
              disabled={!targets.length}
              onClick={() => {
                const copied = value.weekly![copySource];
                set({
                  ...value,
                  weekly: value.weekly!.map((old, index) =>
                    targets.includes(index)
                      ? copied.map(([start, end]) => [start, end])
                      : old,
                  ),
                });
                setCopyFeedback(
                  "Copied hours to " +
                    targets.map((day) => weekdays[day]).join(", ") +
                    ".",
                );
                closeCopy();
              }}
            >
              Apply
            </button>
            <button type="button" onClick={closeCopy}>
              Cancel
            </button>
          </div>
        </dialog>
      )}
      <h3>Date exceptions</h3>
      {value.overrides.map((o, i) => {
        const update = (patch: Partial<typeof o>) =>
          set({
            ...value,
            overrides: value.overrides.map((v, j) =>
              i === j ? { ...v, ...patch } : v,
            ),
          });
        return (
          <fieldset key={i}>
            <legend>Exception {i + 1}</legend>
            <div className="controls">
              <Field label="From">
                <input
                  type="date"
                  {...attributes(`overrides.${i}.from`)}
                  value={o.from}
                  onChange={(e) => update({ from: e.target.value })}
                />
              </Field>
              <Field label="Through">
                <input
                  type="date"
                  {...attributes(`overrides.${i}.through`)}
                  value={o.through}
                  onChange={(e) => update({ through: e.target.value })}
                />
              </Field>
            </div>
            <WindowsEditor
              path={`overrides.${i}.windows`}
              attributes={attributes}
              context={`exception ${i + 1}`}
              rows={o.windows}
              onChange={(windows) => update({ windows })}
            />
            <button
              type="button"
              onClick={() =>
                set({
                  ...value,
                  overrides: value.overrides.filter((_, j) => j !== i),
                })
              }
            >
              Remove exception
            </button>
          </fieldset>
        );
      })}
      <button
        type="button"
        onClick={() => {
          const today = localDate(Date.now(), zone).toString();
          set({
            ...value,
            overrides: [
              ...value.overrides,
              { from: today, through: today, windows: [] },
            ],
          });
        }}
      >
        Add date exception
      </button>
      {!hideLimits && (
        <>
          <h3>Booking limits</h3>
          <div className="controls">
            {(Object.keys(value.limits) as (keyof Schedule["limits"])[]).map(
              (k) => (
                <Field
                  key={k}
                  label={
                    {
                      dayCount: "Meetings per day",
                      weekCount: "Meetings per week",
                      dayMinutes: "Minutes per day",
                      weekMinutes: "Minutes per week",
                    }[k]
                  }
                >
                  <input
                    type="number"
                    min={1}
                    {...attributes(`limits.${k}`)}
                    placeholder="Unlimited"
                    value={value.limits[k] ?? ""}
                    onChange={(e) =>
                      set({
                        ...value,
                        limits: {
                          ...value.limits,
                          [k]: e.target.value ? Number(e.target.value) : null,
                        },
                      })
                    }
                  />
                </Field>
              ),
            )}
          </div>
        </>
      )}
    </div>
  );
}

export function HostAvailability({
  value,
  saved,
  zone,
  set,
  save,
}: {
  value: Host["schedule"];
  saved: Host["schedule"];
  zone: string;
  set: (value: Host["schedule"]) => void;
  save: () => Promise<void>;
}) {
  const [submitted, setSubmitted] = useState(false);
  const section = useRef<HTMLElement>(null);
  const id = useId();
  const result = submitted
    ? hostSchema.shape.schedule.safeParse(value)
    : undefined;
  const issues = result && !result.success ? result.error.issues : [];
  return (
    <section ref={section}>
      <h2>Host availability</h2>
      <p>Weekly hours and exceptions use {zone}.</p>
      {issues.length > 0 && (
        <div
          className="notice"
          data-tone="error"
          role="alert"
          id={id}
          tabIndex={-1}
        >
          <strong>Check your availability settings</strong>
          <ul>
            {[...new Set(issues.map((i) => i.message))].map((m) => (
              <li key={m}>{m}</li>
            ))}
          </ul>
        </div>
      )}
      <Policy
        host
        value={value}
        zone={zone}
        invalidPaths={issues.map((i) => i.path.join("."))}
        errorId={id}
        set={(v) => v.weekly && set({ ...v, weekly: v.weekly })}
      />
      <div className="actions">
        <button
          className="primary"
          onClick={() => {
            if (!hostSchema.shape.schedule.safeParse(value).success) {
              setSubmitted(true);
              requestAnimationFrame(() =>
                (
                  section.current?.querySelector<HTMLElement>(
                    '[aria-invalid="true"]',
                  ) ||
                  section.current?.querySelector<HTMLElement>('[role="alert"]')
                )?.focus(),
              );
              return;
            }
            setSubmitted(false);
            void save().catch(() => {});
          }}
        >
          Save availability
        </button>
        <button
          onClick={() => {
            setSubmitted(false);
            set(saved);
          }}
        >
          Discard changes
        </button>
      </div>
    </section>
  );
}
