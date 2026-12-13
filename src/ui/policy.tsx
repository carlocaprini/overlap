import { type Schedule } from "../domain/config";
import { Field } from "./common";
const minutes = (s: string) => {
  const [h, m] = s.split(":").map(Number);
  return h * 60 + m;
};
const hm = (n: number) =>
  String(Math.floor(n / 60)).padStart(2, "0") +
  ":" +
  String(n % 60).padStart(2, "0");
type Windows = [number, number][];
function WindowsEditor({
  rows,
  onChange,
}: {
  rows: Windows;
  onChange: (w: Windows) => void;
}) {
  return (
    <div>
      {rows.map(([a, b], i) => (
        <div className="window-row" key={i}>
          <input
            aria-label="Window start"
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
            aria-label="Window end (00:00 means midnight)"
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
            aria-label="Remove window"
            onClick={() => onChange(rows.filter((_, j) => i !== j))}
          >
            ×
          </button>
        </div>
      ))}
      <button type="button" onClick={() => onChange([...rows, [540, 1020]])}>
        Add window
      </button>
    </div>
  );
}
export function Policy({
  value,
  set,
  host = false,
}: {
  value: Schedule;
  set: (s: Schedule) => void;
  host?: boolean;
}) {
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
          <strong>
            {
              [
                "Monday",
                "Tuesday",
                "Wednesday",
                "Thursday",
                "Friday",
                "Saturday",
                "Sunday",
              ][i]
            }
          </strong>
          {!w.length && <small>Closed</small>}
          <WindowsEditor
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
                  value={o.from}
                  onChange={(e) => update({ from: e.target.value })}
                />
              </Field>
              <Field label="Through">
                <input
                  type="date"
                  value={o.through}
                  onChange={(e) => update({ through: e.target.value })}
                />
              </Field>
            </div>
            <WindowsEditor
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
          const today = new Date().toISOString().slice(0, 10);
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
    </div>
  );
}
