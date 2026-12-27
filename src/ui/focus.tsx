import { useEffect, useRef, useState, type FormEvent } from "react";
import { Temporal } from "@js-temporal/polyfill";
import {
  focusPolicySchema,
  type Config,
  type FocusPolicy,
  type Schedule,
} from "../domain/config";
import { api, ApiError, Field, Notice } from "./common";
import { Policy } from "./policy";
import type { State } from "./admin";

type Block = {
  id: string;
  version: number;
  state: string;
  start: number;
  end: number;
  zone: string;
  title: string | null;
  objective: string | null;
  operationId: string | null;
};
type Availability = {
  revision: number;
  slots: { start: number; end: number }[];
  reason: string | null;
};
type Post = (path: string, data: unknown) => Promise<unknown>;
type PendingOperation = { path: string; payload: Record<string, unknown> };
const pendingKey = "overlap.focus.pending";
function readPending(): PendingOperation | null {
  try {
    const raw = sessionStorage.getItem(pendingKey);
    if (!raw) return null;
    const value = JSON.parse(raw) as PendingOperation;
    return [
      "/tools/create_focus_block",
      "/tools/reschedule_focus_block",
      "/tools/cancel_focus_block",
      "/focus/reconcile-deleted",
      "/focus/reconcile-moved",
    ].includes(value.path) &&
      value.payload &&
      typeof value.payload === "object" &&
      typeof value.payload.request === "string"
      ? value
      : { path: "", payload: {} };
  } catch {
    // Do not discard an unreadable saved request: it could have been dispatched.
    return { path: "", payload: {} };
  }
}

const emptyLimits = {
  dayCount: null,
  dayMinutes: null,
  weekCount: null,
  weekMinutes: null,
};

export function FocusTime({
  state,
  post,
  pending,
}: {
  state: State;
  post: Post;
  pending: boolean;
}) {
  const [draft, setDraft] = useState<FocusPolicy>(() =>
    structuredClone(state.host.focus),
  );
  const [revision, setRevision] = useState(state.revision);
  const [date, setDate] = useState(() =>
    Temporal.Now.zonedDateTimeISO(state.host.profile.zone)
      .toPlainDate()
      .toString(),
  );
  const [duration, setDuration] = useState<30 | 45 | 60>(30);
  const [title, setTitle] = useState("Focus time");
  const [objective, setObjective] = useState("");
  const [availability, setAvailability] = useState<Availability | null>(null);
  const [selectedStart, setSelectedStart] = useState<number | null>(null);
  const [blocks, setBlocks] = useState<Block[]>([]);
  const [offset, setOffset] = useState(0);
  const [nextOffset, setNextOffset] = useState<number | null>(null);
  const [externalMove, setExternalMove] = useState<{
    block: string;
    start: number;
    revision: number;
    version: number;
  } | null>(null);
  const searchVersion = useRef(0);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const [unresolved, setUnresolved] = useState<PendingOperation | null>(
    readPending,
  );
  const pendingRef = useRef(unresolved);
  const sources = state.health.flatMap((connection) =>
    connection.sources.map((source) => ({
      ...source,
      provider: connection.provider,
      selected: state.host.calendars[connection.provider].includes(source.id),
    })),
  );
  const loadBlocks = async (page = offset) => {
    try {
      const result = await api<{ items: Block[]; nextOffset: number | null }>(
        "/admin/focus/upcoming",
        { limit: 50, offset: page },
        state.csrf,
      );
      setBlocks(result.items);
      setOffset(page);
      setNextOffset(result.nextOffset);
    } catch {
      setError("Could not load focus blocks. Try again.");
    }
  };
  useEffect(() => {
    void loadBlocks();
  }, []);
  const save = async (event: FormEvent) => {
    event.preventDefault();
    const parsed = focusPolicySchema.safeParse(draft);
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message || "Check the focus settings.");
      return;
    }
    try {
      const file = await api<Config>("/admin/export");
      file.host.focus = parsed.data;
      const result = (await post("/config", {
        revision,
        dry: false,
        file,
      })) as { revision: number };
      setRevision(result.revision);
      setError("");
      setStatus("Focus settings saved.");
      setAvailability(null);
    } catch {
      setError(
        "Could not save focus settings. Reload if your settings changed elsewhere.",
      );
    }
  };
  const authorizeApple = async (id: string) => {
    try {
      const result = (await post("/focus/icloud", {
        id,
        revision: state.revision,
        request: crypto.randomUUID(),
        confirmed: true,
      })) as { revision: number };
      setRevision(result.revision);
      setError("");
      setStatus("iCloud focus write access checked for this calendar.");
    } catch {
      setError(
        "Could not verify iCloud focus write access. Check the calendar permissions and try again.",
      );
    }
  };
  const find = async () => {
    const search = ++searchVersion.current;
    try {
      const day = Temporal.PlainDate.from(date),
        zone = state.host.profile.zone;
      const from = day.toZonedDateTime(zone).epochMilliseconds,
        to = day.add({ days: 1 }).toZonedDateTime(zone).epochMilliseconds;
      const result = await api<Availability>(
        "/admin/tools/get_focus_availability",
        { from, to, duration },
        state.csrf,
      );
      if (search !== searchVersion.current) return;
      setAvailability(result);
      setSelectedStart(null);
      setError("");
      setStatus(
        result.slots.length
          ? "Choose a time."
          : "No focus times are available for this day.",
      );
    } catch {
      if (search !== searchVersion.current) return;
      setAvailability(null);
      setError(
        "Could not verify complete calendar coverage. Check Focus time and Calendars.",
      );
    }
  };
  const sendOperation = async (item: PendingOperation, retry = false) => {
    if (!retry && pendingRef.current) return;
    if (!retry) {
      try {
        const encoded = JSON.stringify(item);
        sessionStorage.setItem(pendingKey, encoded);
        if (sessionStorage.getItem(pendingKey) !== encoded)
          throw Error("storage");
      } catch {
        setError(
          "Session storage is required to safely recover an interrupted focus request.",
        );
        return;
      }
      pendingRef.current = item;
      setUnresolved(item);
    }
    try {
      const result = (await post(item.path, item.payload)) as { block: Block };
      sessionStorage.removeItem(pendingKey);
      pendingRef.current = null;
      setUnresolved(null);
      setStatus(`Focus block: ${result.block.state.replaceAll("_", " ")}.`);
      setAvailability(null);
      setSelectedStart(null);
      setError("");
      await loadBlocks();
    } catch (failure) {
      // These errors occur only before admission: each endpoint first checks
      // retained request IDs and returns an existing operation on exact replay.
      if (
        failure instanceof ApiError &&
        [
          "invalid_input",
          "stale_revision",
          "stale_block",
          "slot_changed",
          "focus_disabled",
          "focus_destination_not_selected",
          "focus_destination_unavailable",
          "overlapping_move_unverifiable",
          "operation_pending",
          "focus_write_uncertain",
          "focus_event_still_present",
          "operation_not_in_review",
          "focus_hold_missing",
          "focus_event_unverifiable",
        ].includes(failure.code)
      ) {
        sessionStorage.removeItem(pendingKey);
        pendingRef.current = null;
        setUnresolved(null);
        setError(
          "The focus request was rejected. Refresh the settings or times before trying again.",
        );
      } else
        setError(
          "The request outcome is uncertain. Retry the same request before starting another.",
        );
    }
  };
  const create = async () => {
    if (!availability || selectedStart === null) return;
    await sendOperation({
      path: "/tools/create_focus_block",
      payload: {
        start: selectedStart,
        duration,
        title,
        objective,
        revision: availability.revision,
        request: crypto.randomUUID(),
      },
    });
  };
  const change = async (block: Block, kind: "move" | "cancel") => {
    if (kind === "cancel" && !confirm("Cancel this focus block?")) return;
    if (kind === "move" && (!availability || selectedStart === null)) return;
    await sendOperation({
      path:
        "/tools/" +
        (kind === "move" ? "reschedule_focus_block" : "cancel_focus_block"),
      payload: {
        id: block.id,
        version: block.version,
        revision:
          kind === "move" ? availability!.revision : state.focusRevision,
        request: crypto.randomUUID(),
        ...(kind === "move" ? { start: selectedStart } : { confirmed: true }),
      },
    });
  };
  const format = (instant: number) =>
    new Intl.DateTimeFormat("en", {
      dateStyle: "medium",
      timeStyle: "short",
      timeZone: state.host.profile.zone,
    }).format(instant);
  const schedule: Schedule = {
    weekly: draft.weekly,
    overrides: draft.overrides,
    limits: emptyLimits,
  };
  return (
    <section>
      <h2>Focus time</h2>
      <p>
        Reserve private time directly or with an authorized agent. Calendar
        sharing settings still govern who can see details.
      </p>
      <p>
        iCloud focus writing is experimental and has not been verified with a
        real account.
      </p>
      {error && <Notice tone="error">{error}</Notice>}
      {unresolved && (
        <Notice tone="warning">
          An earlier focus request needs a safe retry.{" "}
          <button
            type="button"
            disabled={pending || !unresolved.path}
            onClick={() => void sendOperation(unresolved, true)}
          >
            Retry the same request
          </button>
        </Notice>
      )}
      {status && <p role="status">{status}</p>}
      <form onSubmit={(event) => void save(event)}>
        <label>
          <input
            type="checkbox"
            checked={draft.enabled}
            onChange={(event) =>
              setDraft({ ...draft, enabled: event.target.checked })
            }
          />{" "}
          Enable focus time
        </label>
        <Field label="Focus destination">
          <select
            value={
              draft.destination
                ? `${draft.destination.provider}:${draft.destination.id}`
                : ""
            }
            onChange={(event) => {
              const source = sources.find(
                (item) => `${item.provider}:${item.id}` === event.target.value,
              );
              setDraft({
                ...draft,
                destination: source
                  ? { provider: source.provider, id: source.id }
                  : null,
              });
            }}
          >
            <option value="">None selected</option>
            {sources.map((source) => (
              <option
                key={`${source.provider}:${source.id}`}
                value={`${source.provider}:${source.id}`}
                disabled={
                  !source.selected || !source.available || !source.focusWritable
                }
              >
                {source.provider === "google" ? "Google" : "iCloud"}:{" "}
                {source.label}
                {!source.selected
                  ? " — not selected for availability"
                  : !source.focusWritable
                    ? " — write access unverified or unavailable"
                    : ""}
              </option>
            ))}
          </select>
        </Field>
        <p>
          Select calendars for availability in Calendars before choosing a
          destination. No calendar is added automatically.
        </p>
        <button
          type="button"
          disabled={pending}
          onClick={() => {
            void post("/focus/coverage", { revision: state.revision })
              .then(() => {
                setError("");
                setStatus(
                  "Selected calendar coverage verified. Choose an eligible destination.",
                );
              })
              .catch(() =>
                setError(
                  "Could not verify selected calendar coverage. Check Calendars and retry.",
                ),
              );
          }}
        >
          Verify selected calendar coverage
        </button>
        {sources.some((source) => !source.selected) && (
          <p>
            Some connected calendars are not selected for conflict checks.
            Review your selection in Calendars if their events should block
            time.
          </p>
        )}
        {sources
          .filter(
            (source) =>
              source.provider === "icloud" &&
              source.selected &&
              source.available &&
              !source.focusWritable,
          )
          .map((source) => (
            <button
              key={source.id}
              type="button"
              disabled={pending}
              onClick={() => void authorizeApple(source.id)}
            >
              Verify iCloud focus access: {source.label}
            </button>
          ))}
        <div className="controls">
          {(
            [
              ["dayCount", "Blocks per day", 1, 48],
              ["horizon", "Horizon in days", 1, 90],
              ["notice", "Minimum notice in minutes", 0, 129600],
              ["before", "Buffer before in minutes", 0, 240],
              ["after", "Buffer after in minutes", 0, 240],
            ] as const
          ).map(([key, label, min, max]) => (
            <Field key={key} label={label}>
              <input
                type="number"
                min={min}
                max={max}
                required
                value={draft[key]}
                onChange={(event) =>
                  setDraft({ ...draft, [key]: Number(event.target.value) })
                }
              />
            </Field>
          ))}
        </div>
        <Policy
          host
          hideLimits
          value={schedule}
          zone={state.host.profile.zone}
          set={(next) => {
            if (next.weekly)
              setDraft({
                ...draft,
                weekly: next.weekly,
                overrides: next.overrides,
              });
          }}
        />
        <button type="submit" disabled={pending}>
          Save focus settings
        </button>
      </form>
      <h3>Find focus time</h3>
      <div className="controls">
        <Field label="Date">
          <input
            type="date"
            value={date}
            onChange={(event) => {
              searchVersion.current++;
              setAvailability(null);
              setSelectedStart(null);
              setDate(event.target.value);
            }}
          />
        </Field>
        <Field label="Duration">
          <select
            value={duration}
            onChange={(event) => {
              searchVersion.current++;
              setAvailability(null);
              setSelectedStart(null);
              setDuration(Number(event.target.value) as 30 | 45 | 60);
            }}
          >
            <option value={30}>30 minutes</option>
            <option value={45}>45 minutes</option>
            <option value={60}>60 minutes</option>
          </select>
        </Field>
      </div>
      <button type="button" disabled={pending} onClick={() => void find()}>
        Check focus times
      </button>
      {availability && (
        <fieldset>
          <legend>Available times in {state.host.profile.zone}</legend>
          {availability.slots.map((slot) => (
            <label key={slot.start}>
              <input
                type="radio"
                name="focus-start"
                checked={selectedStart === slot.start}
                onChange={() => setSelectedStart(slot.start)}
              />{" "}
              {format(slot.start)}
            </label>
          ))}
        </fieldset>
      )}
      <div className="controls">
        <Field label="Title">
          <input
            maxLength={200}
            value={title}
            onChange={(event) => setTitle(event.target.value)}
          />
        </Field>
        <Field label="Objective (optional)">
          <textarea
            maxLength={1000}
            value={objective}
            onChange={(event) => setObjective(event.target.value)}
          />
        </Field>
      </div>
      <button
        type="button"
        disabled={pending || Boolean(unresolved) || selectedStart === null}
        onClick={() => void create()}
      >
        Create focus block
      </button>
      <h3>Upcoming blocks and items needing review</h3>
      <button type="button" onClick={() => void loadBlocks()}>
        Refresh blocks
      </button>
      {blocks.length === 0 ? (
        <p>No upcoming focus blocks or items needing review.</p>
      ) : (
        <ul>
          {blocks.map((block) => (
            <li key={block.id}>
              <strong>{block.title || "Focus time"}</strong> ·{" "}
              {format(block.start)} · {block.state.replaceAll("_", " ")}
              {block.state === "needs_review" && (
                <p>
                  This block needs review before its reserved time can be
                  released.
                </p>
              )}
              {block.state === "needs_review" && block.operationId && (
                <div className="actions">
                  <button
                    type="button"
                    disabled={pending || Boolean(unresolved)}
                    onClick={() => {
                      void post("/focus/inspect-moved", {
                        operationId: block.operationId,
                        version: block.version,
                        revision: state.focusRevision,
                      })
                        .then((result) => {
                          const observed = result as {
                            start: number;
                            revision: number;
                            version: number;
                          };
                          setExternalMove({ block: block.id, ...observed });
                          setError("");
                        })
                        .catch(() => {
                          setExternalMove(null);
                          setError(
                            "The recorded event could not be verified as an external move. Its reserved time remains protected.",
                          );
                        });
                    }}
                  >
                    Inspect external move
                  </button>
                  {externalMove?.block === block.id && (
                    <button
                      type="button"
                      disabled={pending || Boolean(unresolved)}
                      onClick={() => {
                        if (
                          !confirm(
                            `Accept the verified external move to ${format(externalMove.start)} after checking calendar conflicts?`,
                          )
                        )
                          return;
                        void sendOperation({
                          path: "/focus/reconcile-moved",
                          payload: {
                            operationId: block.operationId,
                            version: externalMove.version,
                            revision: externalMove.revision,
                            start: externalMove.start,
                            request: crypto.randomUUID(),
                            confirmed: true,
                          },
                        });
                      }}
                    >
                      Accept move to {format(externalMove.start)}
                    </button>
                  )}
                </div>
              )}
              {block.state === "needs_review" && block.operationId && (
                <button
                  type="button"
                  disabled={pending || Boolean(unresolved)}
                  onClick={() => {
                    if (
                      !confirm(
                        "Verify that this recorded event was deleted and release its reserved time if it is safe?",
                      )
                    )
                      return;
                    void sendOperation({
                      path: "/focus/reconcile-deleted",
                      payload: {
                        operationId: block.operationId,
                        version: block.version,
                        revision: state.focusRevision,
                        request: crypto.randomUUID(),
                        confirmed: true,
                      },
                    });
                  }}
                >
                  Verify deletion
                </button>
              )}
              {block.state === "confirmed" && (
                <div className="actions">
                  <button
                    type="button"
                    disabled={
                      pending || Boolean(unresolved) || selectedStart === null
                    }
                    onClick={() => void change(block, "move")}
                  >
                    Move to selected time
                  </button>
                  <button
                    type="button"
                    disabled={pending || Boolean(unresolved)}
                    onClick={() => void change(block, "cancel")}
                  >
                    Cancel block
                  </button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      <div className="actions">
        <button
          type="button"
          disabled={offset === 0}
          onClick={() => void loadBlocks(Math.max(0, offset - 50))}
        >
          Previous blocks
        </button>
        <button
          type="button"
          disabled={nextOffset === null}
          onClick={() => nextOffset !== null && void loadBlocks(nextOffset)}
        >
          Next blocks
        </button>
      </div>
      <p>
        Moves overlapping the original protected time may be unavailable; cancel
        after verification and book a new time instead.
      </p>
    </section>
  );
}
