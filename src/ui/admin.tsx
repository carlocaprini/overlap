import "./admin.css";
import { discardExport, exportBackup } from "./archive";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { hasUpcomingHostHours } from "../domain/availability";
import { type Host, type Config } from "../domain/config";
import { scopes, type Scope } from "../domain/scopes";
import {
  api,
  ApiError,
  Brand,
  Field,
  Notice,
  Theme,
  type NoticeTone,
} from "./common";
import { Links, type Saved, type Command } from "./links";
import { HostAvailability } from "./policy";
type Health = {
  provider: "google" | "icloud";
  health: string;
  checked: number | null;
  lastSuccess: number | null;
  nextRetry: number | null;
  sources: {
    id: string;
    label: string;
    owner: boolean;
    available: boolean;
    health: string;
    checked: number | null;
    lastSuccess: number | null;
  }[];
};
type Brief = {
  id: string;
  start: number;
  duration: number;
  state: string;
  snapshot: string;
};
interface State {
  usage: {
    day: { count: number; minutes: number } | null;
    week: { count: number; minutes: number } | null;
  };
  quarantine: boolean;
  revision: number;
  host: Host;
  links: Saved[];
  health: Health[];
  csrf: string;
  upcoming: Brief[];
  recoveryCount: number;
  recovery: {
    id: string;
    kind: string;
    phase: string;
    attempt: number;
    due: number;
  }[];
  synthetic: boolean;
}
type Post = (path: string, data: unknown) => Promise<unknown>;
type B = {
  id: string;
  link: string;
  version: number;
  state: string;
  start: number;
  duration: number;
  guest: { name?: string; email?: string; note?: string; zone?: string };
  presentation: { title: string };
  meet: string;
  destination: string;
  conference: string;
  operation?: { id: string; kind: string; phase: string; error?: string };
};
function healthLabel(value: string) {
  const labels: Record<string, string> = {
    verified: "Available",
    unknown: "Not checked",
    unavailable: "Temporarily unavailable",
    reauth_required: "Reconnect required",
    permission_lost: "Permission lost",
  };
  return labels[value] ?? "Not checked";
}
function bookingReadiness(state: State) {
  const { host, health, links } = state;
  if (state.quarantine) return "Read-only recovery";
  if (host.paused) return "Bookings paused";
  if (!host.calendars.destination) return "Destination needed";
  let unchecked = false;
  for (const provider of ["google", "icloud"] as const) {
    const required = new Set(host.calendars[provider]);
    if (provider === "google") required.add(host.calendars.destination);
    if (!required.size) continue;
    const connection = health.find((h) => h.provider === provider);
    if (
      !connection ||
      ["reauth_required", "permission_lost", "unavailable"].includes(
        connection.health,
      )
    )
      return "Calendar unavailable";
    if (connection.health !== "verified") unchecked = true;
    for (const id of required) {
      const source = connection.sources.find((s) => s.id === id);
      if (
        !source?.available ||
        (provider === "google" &&
          id === host.calendars.destination &&
          !source.owner) ||
        ["reauth_required", "permission_lost", "unavailable"].includes(
          source.health,
        )
      )
        return "Calendar unavailable";
      if (source.health !== "verified") unchecked = true;
    }
  }
  const horizons = links
    .filter((l) => l.config.enabled)
    .map((l) => l.config.horizon);
  if (!horizons.length) return "No enabled links";
  if (!hasUpcomingHostHours(host, Date.now(), Math.max(...horizons)))
    return "Hours needed";
  return unchecked ? "Calendar check needed" : "Ready for slot checks";
}

function Connections({
  state,
  command,
  post,
}: {
  state: State;
  command: Command;
  post: Post;
}) {
  const [selection, set] = useState(structuredClone(state.host.calendars)),
    [login, setLogin] = useState(""),
    [password, setPassword] = useState(""),
    [write, setWrite] = useState(true);
  useEffect(
    () => set(structuredClone(state.host.calendars)),
    [state.revision, state.host.calendars],
  );
  return (
    <section>
      <h2>Calendar connections</h2>
      <p>
        Select the calendars that block time. New bookings go to one owned
        Google calendar.
      </p>
      {(["google", "icloud"] as const).map((provider) => {
        const h = state.health.find((h) => h.provider === provider);
        return (
          <article className="row-card" key={provider}>
            <h3>
              {provider === "google" ? "Google Calendar" : "iCloud Calendar"}
            </h3>
            <p>
              {h
                ? healthLabel(h.health) +
                  (h.checked
                    ? " · " + new Date(h.checked).toLocaleString()
                    : "")
                : "Disconnected"}
              {h?.lastSuccess != null &&
                " · Last success " + new Date(h.lastSuccess).toLocaleString()}
              {provider === "icloud" ? " · Optional, read only" : ""}
            </p>
            {h?.health === "reauth_required" && (
              <p>Reconnect this account to renew calendar access.</p>
            )}
            {h?.health === "permission_lost" && (
              <p>
                Verify ownership of the destination calendar or select another
                owned calendar.
              </p>
            )}
            {h?.nextRetry && (
              <p>
                Next provider check after{" "}
                {new Date(h.nextRetry).toLocaleString()}.
              </p>
            )}
            {h?.sources.map((s) => (
              <label className="calendar-source" key={s.id}>
                <input
                  type="checkbox"
                  checked={
                    selection[provider].includes(s.id) ||
                    (provider === "google" && s.id === selection.destination)
                  }
                  disabled={
                    provider === "google" && s.id === selection.destination
                  }
                  onChange={(e) =>
                    set({
                      ...selection,
                      [provider]: e.target.checked
                        ? [...selection[provider], s.id]
                        : selection[provider].filter((v) => v !== s.id),
                    })
                  }
                />
                <span>
                  {s.label}
                  <small>
                    {!s.available ? "Unavailable" : healthLabel(s.health)}
                    {s.lastSuccess
                      ? " · Last success " +
                        new Date(s.lastSuccess).toLocaleString()
                      : ""}
                    {s.checked
                      ? " · " + new Date(s.checked).toLocaleString()
                      : ""}
                  </small>
                </span>
              </label>
            ))}
            {provider === "google" ? (
              <>
                <Field label="Booking destination">
                  <select
                    value={selection.destination ?? ""}
                    onChange={(e) =>
                      set({ ...selection, destination: e.target.value || null })
                    }
                  >
                    <option value="">None selected</option>
                    {h?.sources
                      .filter((s) => s.owner && s.available)
                      .map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.label}
                        </option>
                      ))}
                  </select>
                </Field>
                {!state.synthetic && (
                  <>
                    <label className="check">
                      <input
                        type="checkbox"
                        checked={write}
                        onChange={(e) => setWrite(e.target.checked)}
                      />{" "}
                      Request permission to invite attendees on an owned
                      calendar
                    </label>
                    <button
                      onClick={() =>
                        void post("/google", { write })
                          .then((r) => {
                            const u = (r as { url: string }).url;
                            if (
                              new URL(u).origin ===
                              "https://accounts.google.com"
                            )
                              location.assign(u);
                          })
                          .catch(() => {})
                      }
                    >
                      {h ? "Reconnect Google" : "Connect Google"}
                    </button>
                  </>
                )}
                {state.synthetic && !h && (
                  <button onClick={() => void post("/fixture", {})}>
                    Connect synthetic calendar
                  </button>
                )}
              </>
            ) : state.synthetic ? (
              <button
                disabled={Boolean(h)}
                onClick={() => void post("/fixture", { provider: "icloud" })}
              >
                Connect synthetic iCloud calendar
              </button>
            ) : (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void post("/icloud", { login, password })
                    .finally(() => setPassword(""))
                    .catch(() => {});
                }}
              >
                <Field label="Apple account">
                  <input
                    type="email"
                    required
                    value={login}
                    onChange={(e) => setLogin(e.target.value)}
                  />
                </Field>
                <Field label="App-specific password">
                  <input
                    type="password"
                    autoComplete="off"
                    required
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                  />
                </Field>
                <button>{h ? "Reconnect iCloud" : "Connect iCloud"}</button>
              </form>
            )}
            {h && !state.synthetic && (
              <button onClick={() => void post("/discover", { provider })}>
                Refresh calendar list
              </button>
            )}
            {h && (
              <button
                className="destructive"
                onClick={() => {
                  if (
                    confirm(
                      "Disconnect this account after checking booking dependencies?",
                    )
                  )
                    void post("/disconnect", {
                      provider,
                      revision: state.revision,
                    });
                }}
              >
                Disconnect
              </button>
            )}
          </article>
        );
      })}
      <div className="actions">
        <button
          className="primary"
          onClick={() => {
            if (confirm("Apply these calendars to all booking links?"))
              void command("update_calendar_selection", {
                calendars: selection,
                confirmed: true,
              });
          }}
        >
          Save calendar selection
        </button>
        <button
          onClick={() =>
            void command("get_integration_health", { refresh: true })
          }
        >
          Check selected calendars
        </button>
      </div>
    </section>
  );
}
function Bookings({ state, post }: { state: State; post: Post }) {
  const [listState, setListState] = useState("loading"),
    [retry, setRetry] = useState(0);
  const [rows, set] = useState<B[]>([]),
    [history, setHist] = useState(false),
    [filter, setFilter] = useState(""),
    [offset, setOffset] = useState(0),
    [selected, setSelected] = useState("");
  useEffect(() => {
    let active = true;
    setListState("loading");
    void api<B[]>(
      "/admin/tools/list_bookings",
      { offset, limit: 20, history, ...(filter ? { state: filter } : {}) },
      state.csrf,
    )
      .then((r) => {
        if (active) {
          set(r);
          setListState("ready");
        }
      })
      .catch((e) => {
        if (active) {
          set([]);
          setListState(
            e instanceof ApiError && e.status === 401 ? "expired" : "failed",
          );
        }
      });
    return () => {
      active = false;
    };
  }, [state, history, filter, offset, retry]);
  return (
    <section>
      <h2>Bookings</h2>
      <div className="controls">
        <label>
          <input
            type="checkbox"
            checked={history}
            onChange={(e) => {
              setHist(e.target.checked);
              setOffset(0);
            }}
          />{" "}
          Include history
        </label>
        <Field label="Booking state">
          <select
            value={filter}
            onChange={(e) => {
              setFilter(e.target.value);
              setOffset(0);
            }}
          >
            {[
              "",
              "pending",
              "confirmed",
              "cancelled",
              "failed",
              "needs_review",
            ].map((v) => (
              <option key={v} value={v}>
                {v || "All states"}
              </option>
            ))}
          </select>
        </Field>
      </div>
      {listState === "loading" && <Notice>Loading bookings…</Notice>}
      {listState === "failed" && (
        <Notice tone="error">
          Bookings could not be loaded.{" "}
          <button onClick={() => setRetry((r) => r + 1)}>Retry</button>
        </Notice>
      )}
      {listState === "expired" && (
        <Notice tone="warning">
          Your session expired. <a href="/admin">Sign in again</a>
        </Notice>
      )}
      {listState === "ready" && !rows.length && (
        <p>No bookings in this view.</p>
      )}
      {rows.map((b) => (
        <article className="row-card" key={b.id}>
          <button onClick={() => setSelected(selected === b.id ? "" : b.id)}>
            {b.presentation.title} ·{" "}
            {new Date(b.start).toLocaleString("en", {
              timeZone: state.host.profile.zone,
            })}
          </button>
          <p>
            <span className="appointment-state" data-state={b.state}>
              {b.state.replaceAll("_", " ")}
            </span>{" "}
            · {b.duration} min
          </p>
          {selected === b.id && (
            <>
              {b.guest.email ? (
                <p>
                  {b.guest.name} {b.guest.email} · {b.guest.zone}
                </p>
              ) : (
                <p>Guest data removed.</p>
              )}
              {b.guest.note && <p>{b.guest.note}</p>}
              <p>
                Original destination ·{" "}
                {state.health
                  .flatMap((h) => h.sources)
                  .find((s) => s.id === b.destination)?.label ?? b.destination}
              </p>
              <p>
                Conference · {b.conference}. Operation · {b.operation?.kind}{" "}
                {b.operation?.phase}.
              </p>
              {b.operation &&
                ["review", "intent"].includes(b.operation.phase) && (
                  <button
                    onClick={() =>
                      void post("/reconcile", { id: b.operation!.id })
                    }
                  >
                    Verify provider state
                  </button>
                )}
              {b.meet && <a href={b.meet}>Google Meet</a>}
              {b.state === "confirmed" && (
                <div className="actions">
                  <button
                    className="destructive"
                    onClick={() => {
                      if (
                        confirm("Cancel this appointment and notify its guest?")
                      )
                        void post("/tools/cancel_booking", {
                          id: b.id,
                          version: b.version,
                          confirmed: true,
                          request: crypto.randomUUID(),
                        });
                    }}
                  >
                    Cancel appointment
                  </button>
                  {!b.meet && (
                    <button
                      onClick={() =>
                        void post("/repair", {
                          id: b.id,
                          version: b.version,
                          confirmed: true,
                          request: crypto.randomUUID(),
                        })
                      }
                    >
                      Repair Meet
                    </button>
                  )}
                </div>
              )}
              {b.guest.email &&
                (!b.operation ||
                  ["done", "failed"].includes(b.operation.phase)) &&
                (b.state === "cancelled" ||
                  b.state === "failed" ||
                  b.start + b.duration * 60000 < Date.now()) && (
                  <button
                    className="destructive"
                    onClick={() => {
                      if (confirm("Remove guest data and revoke access?"))
                        void post("/redact", { id: b.id });
                    }}
                  >
                    Remove guest data
                  </button>
                )}
            </>
          )}
        </article>
      ))}
      <div className="actions">
        <button disabled={!offset} onClick={() => setOffset(offset - 20)}>
          Previous
        </button>
        <button
          disabled={rows.length < 20}
          onClick={() => setOffset(offset + 20)}
        >
          Next
        </button>
      </div>
      <h3>Recovery</h3>
      {state.recovery.length === 0 ? (
        <p>No unresolved operations.</p>
      ) : (
        state.recovery.map((r) => (
          <p key={r.id}>
            {r.kind} · {r.phase} · {r.attempt} attempts{" "}
            <button onClick={() => void post("/reconcile", { id: r.id })}>
              Verify provider state
            </button>
          </p>
        ))
      )}
    </section>
  );
}
interface Token {
  position: number;
  id: string;
  name: string;
  scopes: string;
  revoked: number;
  used: number | null;
  expires: number;
}
const scopeDescriptions: Record<Scope, string> = {
  "links:read": "View invitation settings and share links",
  "links:write": "Create, edit or disable invitations",
  "availability:read": "View available times and booking rules",
  "availability:write": "Change hours, limits or pause bookings",
  "bookings:read": "Read appointments and guest contact details",
  "bookings:cancel": "Cancel appointments and notify guests",
  "integrations:read": "Check calendar connection health",
  "calendars:read": "View calendar names and roles",
  "calendars:write": "Change conflict calendars and the booking destination",
  "settings:read": "View host profile and retention settings",
  "settings:write": "Change host profile, language and retention",
};
function Access({ state, post }: { state: State; post: Post }) {
  const [tokens, set] = useState<Token[]>([]),
    [pages, setPages] = useState<number[]>([]),
    [loadState, setLoadState] = useState("loading"),
    [retry, setRetry] = useState(0),
    [name, setName] = useState(""),
    [days, setDays] = useState(30),
    [chosen, setChosen] = useState<Scope[]>([]),
    [secret, setSecret] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    const before = pages.at(-1),
      query = new URLSearchParams({ limit: "21" });
    if (before) query.set("before", String(before));
    setLoadState("loading");
    set([]);
    void api<Token[]>(
      "/admin/tokens?" + query,
      undefined,
      undefined,
      controller.signal,
    )
      .then((result) => {
        if (!controller.signal.aborted) {
          set(result);
          setLoadState("ready");
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setLoadState("failed");
      });
    return () => controller.abort();
  }, [state, pages, retry]);
  const issue = async (data: unknown) => {
    const r = (await post("/token", data)) as { secret: string };
    setSecret(r.secret);
    setPages([]);
  };
  return (
    <section>
      <h2>Agent access</h2>
      <p>
        Connect a Streamable HTTP client to <code>{location.origin}/mcp</code>{" "}
        with a bearer token.{" "}
        <a href="/guides/mcp/">Read the agent connection guide</a>.
      </p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void issue({ name, days, scopes: chosen }).catch(() => {});
        }}
      >
        <div className="controls">
          <Field label="Token name">
            <input
              required
              maxLength={64}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </Field>
          <Field label="Valid for days">
            <input
              type="number"
              min={1}
              max={365}
              value={days}
              onChange={(e) => setDays(Number(e.target.value))}
            />
          </Field>
        </div>
        <fieldset>
          <legend>Permissions</legend>
          <div className="scope-grid">
            {scopes.map((s) => (
              <label key={s}>
                <input
                  type="checkbox"
                  checked={chosen.includes(s)}
                  onChange={(e) =>
                    setChosen(
                      e.target.checked
                        ? [...chosen, s]
                        : chosen.filter((v) => v !== s),
                    )
                  }
                />{" "}
                <span>
                  {scopeDescriptions[s]}
                  <code>{s}</code>
                </span>
              </label>
            ))}
          </div>
        </fieldset>
        <button className="primary" disabled={!chosen.length}>
          Issue token
        </button>
      </form>
      {secret && (
        <div className="notice">
          <Field label="Copy this token now">
            <input readOnly value={secret} onFocus={(e) => e.target.select()} />
          </Field>
          <button onClick={() => setSecret("")}>Hide token</button>
        </div>
      )}
      {loadState === "loading" && <Notice>Loading tokens…</Notice>}
      {loadState === "failed" && (
        <Notice tone="error">
          Could not load tokens.{" "}
          <button onClick={() => setRetry((r) => r + 1)}>Retry</button>
        </Notice>
      )}
      {loadState === "ready" && !tokens.length && (
        <p>No tokens in this view.</p>
      )}
      {tokens.slice(0, 20).map((t) => (
        <article className="row-card" key={t.id}>
          <h3>{t.name}</h3>
          <p>
            {JSON.parse(t.scopes).join(", ")} ·{" "}
            {t.revoked
              ? "Revoked"
              : "Expires " + new Date(t.expires).toLocaleDateString()}{" "}
            · Last used {t.used ? new Date(t.used).toLocaleString() : "never"}
          </p>
          {!t.revoked && (
            <div className="actions">
              <button
                onClick={() => {
                  if (
                    confirm(
                      "Replace this token and revoke the previous secret?",
                    )
                  )
                    void issue({
                      name: t.name,
                      scopes: JSON.parse(t.scopes),
                      days,
                      replace: t.id,
                    });
                }}
              >
                Rotate
              </button>
              <button
                className="destructive"
                onClick={() => {
                  if (confirm("Revoke this token immediately?"))
                    void post("/revoke", { id: t.id });
                }}
              >
                Revoke
              </button>
            </div>
          )}
        </article>
      ))}
      <div className="actions">
        <button
          disabled={!pages.length}
          onClick={() => setPages((p) => p.slice(0, -1))}
        >
          Previous
        </button>
        <button
          disabled={tokens.length <= 20}
          onClick={() => setPages((p) => [...p, tokens[19].position])}
        >
          Next
        </button>
      </div>
    </section>
  );
}
function Activity() {
  const [loading, setLoading] = useState(true),
    [failed, setFailed] = useState(false),
    [retry, setRetry] = useState(0);
  const [actor, setActor] = useState(""),
    [action, setAction] = useState(""),
    [outcome, setOutcome] = useState(""),
    [from, setFrom] = useState(""),
    [offset, setOffset] = useState(0),
    [rows, setRows] = useState<
      {
        id: number;
        at: number;
        resource: string;
        correlation: string;
        error?: string;
        channel: string;
        label: string;
        actor: string;
        action: string;
        outcome: string;
      }[]
    >([]);
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setFailed(false);
    setRows([]);
    const q = new URLSearchParams({ offset: String(offset) });
    for (const [k, v] of Object.entries({
      actor,
      action,
      outcome,
      from: from ? String(Date.parse(from)) : "",
    }))
      if (v) q.set(k, v);
    void api<typeof rows>(
      "/admin/activity?" + q,
      undefined,
      undefined,
      controller.signal,
    )
      .then((result) => {
        if (!controller.signal.aborted) setRows(result);
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [actor, action, outcome, from, offset, retry]);
  return (
    <section>
      <h2>Activity</h2>
      <div className="controls">
        <Field label="Actor ID">
          <input
            value={actor}
            onChange={(e) => {
              setOffset(0);
              setActor(e.target.value);
            }}
          />
        </Field>
        <Field label="Action">
          <input
            value={action}
            onChange={(e) => {
              setOffset(0);
              setAction(e.target.value);
            }}
          />
        </Field>
        <Field label="Outcome">
          <input
            value={outcome}
            onChange={(e) => {
              setOffset(0);
              setOutcome(e.target.value);
            }}
          />
        </Field>
        <Field label="From date">
          <input
            type="date"
            value={from}
            onChange={(e) => {
              setOffset(0);
              setFrom(e.target.value);
            }}
          />
        </Field>
      </div>
      {loading && <Notice>Loading activity…</Notice>}
      {failed && (
        <Notice tone="error">
          Could not load activity.{" "}
          <button onClick={() => setRetry((r) => r + 1)}>Retry</button>
        </Notice>
      )}
      {!loading && !failed && !rows.length && <p>No matching activity.</p>}
      {rows.length > 0 && (
        <ul className="activity-list">
          {rows.map((r) => (
            <li key={r.id}>
              {new Date(r.at).toLocaleString()} · {r.channel} · {r.label} ·{" "}
              {r.action} · {r.outcome} · {r.resource}{" "}
              {r.error && <small>{r.error} </small>}
              {r.correlation && <small>Reference {r.correlation}</small>}
            </li>
          ))}
        </ul>
      )}
      <div className="actions">
        <button disabled={!offset} onClick={() => setOffset(offset - 40)}>
          Previous
        </button>
        <button
          disabled={rows.length < 40}
          onClick={() => setOffset(offset + 40)}
        >
          Next
        </button>
      </div>
    </section>
  );
}
function download(name: string, data: unknown) {
  const u = URL.createObjectURL(
      data instanceof Blob
        ? data
        : new Blob([JSON.stringify(data, null, 2)], {
            type: "application/json",
          }),
    ),
    a = document.createElement("a");
  a.href = u;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(u), 500);
}
function useNoticeMessage() {
  const [notice, setNotice] = useState<{ text: string; tone: NoticeTone }>({
    text: "",
    tone: "info",
  });
  const setMessage = (text: string, tone: NoticeTone = "info") =>
    setNotice({ text, tone });
  return [notice.text, setMessage, notice.tone] as const;
}

function ConfigFiles({ state, post }: { state: State; post: Post }) {
  const [exporting, setExporting] = useState(false);
  const [file, setFile] = useState(""),
    [checked, setChecked] = useState(""),
    [validatedRevision, setValidatedRevision] = useState(0),
    [message, setMsg, messageTone] = useNoticeMessage();
  async function apply(dry: boolean) {
    try {
      const data: Config = JSON.parse(file);
      const result = (await post("/config", {
        revision: dry ? state.revision : validatedRevision,
        dry,
        file: data,
      })) as { revision: number; changed: boolean; changes?: string[] };
      setValidatedRevision(result.revision);
      setChecked(dry ? file : "");
      setMsg(
        dry
          ? result.changed
            ? "Changes: " + result.changes?.join(", ")
            : "Valid and unchanged."
          : "Configuration applied.",
      );
    } catch {
      setMsg("Check the JSON, revision and references.", "error");
    }
  }
  const part = async (action: string, payload: unknown) => {
    for (let n = 0; ; n++) {
      try {
        return await api<{
          manifest: string;
          pages: number;
          received: number;
          envelope: string;
        }>("/admin/archive/" + action, payload, state.csrf);
      } catch (e) {
        if (!(e instanceof ApiError) || e.status !== 429 || n >= 3) throw e;
        await new Promise((resolve) =>
          setTimeout(resolve, (e.retryAfterSeconds ?? 61) * 1000),
        );
      }
    }
  };
  async function exportArchive() {
    if (exporting) return;
    setExporting(true);
    try {
      await exportBackup(part, setMsg, (blob) =>
        download("overlap-backup.json", blob),
      );
      setMsg("Backup downloaded.");
    } catch (error) {
      setMsg(
        error instanceof ApiError && error.code === "archive_expired"
          ? "The server snapshot expired. Discard the unfinished download to start again."
          : error instanceof Error && error.message === "archive_in_use"
            ? "Another tab is exporting this backup."
            : "Export interrupted. Resume the download in this browser after service recovers.",
        "error",
      );
    } finally {
      setExporting(false);
    }
  }
  async function importArchive(f: File) {
    const data = JSON.parse(await f.text());
    if (data.version !== 2) {
      await post("/restore", { ...data, confirmIsolation: true });
      return;
    }
    const { received } = await part("import-start", {
      manifest: data.manifest,
      confirmIsolation: true,
    });
    for (let page = received; page < data.chunks.length; page++) {
      setMsg("Verifying part " + (page + 1) + " of " + data.chunks.length);
      await part("import-page", {
        manifest: data.manifest,
        page,
        envelope: data.chunks[page],
      });
    }
    await part("import-end", { manifest: data.manifest });
    location.reload();
  }
  return (
    <section>
      <h2>Configuration files</h2>
      <button
        onClick={() =>
          void api("/admin/export").then((x) =>
            download("overlap-config.json", x),
          )
        }
      >
        Export non-secret settings
      </button>
      <Field label="Configuration JSON">
        <textarea
          rows={9}
          value={file}
          onChange={(e) => {
            setFile(e.target.value);
            setChecked("");
          }}
        />
      </Field>
      <div className="actions">
        <button onClick={() => void apply(true)}>Check changes</button>
        <button
          disabled={
            !file || checked !== file || validatedRevision !== state.revision
          }
          onClick={() => void apply(false)}
        >
          Apply configuration
        </button>
      </div>
      <Notice tone={messageTone}>{message}</Notice>
      <h3>Operational backup</h3>
      {state.quarantine && (
        <a href="/api/v1/admin/recovery-directory">
          Inspect original event and calendar identities
        </a>
      )}
      <div className="actions">
        <button disabled={exporting} onClick={() => void exportArchive()}>
          Download encrypted backup
        </button>
        <button
          className="destructive"
          disabled={exporting}
          onClick={() => {
            if (confirm("Discard encrypted download progress in this browser?"))
              void discardExport()
                .then(() => setMsg("Download progress cleared."))
                .catch(() =>
                  setMsg("Close other export tabs and retry.", "error"),
                );
          }}
        >
          Discard unfinished download
        </button>
      </div>
      <Field label="Restore to an empty, isolated installation">
        <input
          type="file"
          accept=".json"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f && confirm("Import into read-only quarantine?"))
              void importArchive(f).catch(() =>
                setMsg(
                  "Restore interrupted. Select the same file to resume.",
                  "error",
                ),
              );
          }}
        />
      </Field>
    </section>
  );
}
const tabs = [
  "Overview",
  "Links",
  "Availability",
  "Bookings",
  "Calendars",
  "Profile",
  "Agent access",
  "Activity",
  "Configuration",
];
export function Admin() {
  const [state, set] = useState<State | null>(null),
    [auth, setAuth] = useState<boolean | null>(null),
    [password, setPassword] = useState(""),
    [message, setMsg, messageTone] = useNoticeMessage(),
    [pending, setPending] = useState(false),
    [tab, setTab] = useState(
      new URLSearchParams(location.search).get("tab") || "Overview",
    );
  const [profile, setProfile] = useState<Host["profile"]>(),
    [schedule, setSchedule] = useState<Host["schedule"]>();
  const lock = useRef(false);
  async function load() {
    const r = await api<State>("/admin/state");
    set(r);
    setAuth(true);
    setProfile(r.host.profile);
    setSchedule(r.host.schedule);
  }
  useEffect(() => {
    document.documentElement.lang = "en";
    document.title = "Control Center · Overlap";
    void load().catch((e) => {
      if (e.status === 401) setAuth((current) => current ?? false);
      else setMsg("Control Center unavailable.", "error");
    });
  }, []);
  const post: Post = async (path, data) => {
    if (lock.current) throw Error("busy");
    lock.current = true;
    setPending(true);
    setMsg("");
    try {
      const r = await api<{ phase?: string; secret?: string }>(
        "/admin" + path,
        data,
        state?.csrf,
      );
      let message = "Saved.";
      let tone: NoticeTone = "info";
      if (r.phase === "failed") tone = "error";
      else if (r.phase && r.phase !== "done") tone = "warning";
      if (path === "/tools/cancel_booking") {
        message =
          r.phase === "done"
            ? "Appointment cancelled."
            : r.phase === "failed"
              ? "Cancellation failed. The last verified appointment remains in place."
              : "Cancellation is awaiting provider verification.";
      } else if (path === "/repair") {
        message =
          r.phase === "done"
            ? "Conference repair submitted. Check conference status."
            : r.phase === "failed"
              ? "Conference repair failed."
              : "Conference repair is awaiting provider verification.";
      }
      if (path !== "/logout") {
        try {
          await load();
        } catch {
          if (tone === "info") tone = "warning";
          message +=
            " Could not refresh the Control Center. Reload to check the latest state.";
        }
      }
      setMsg(message, tone);
      return r;
    } catch (e) {
      setMsg(
        e instanceof ApiError ? e.code.replaceAll("_", " ") : "Request failed.",
        "error",
      );
      if (e instanceof ApiError && e.status === 401) {
        setAuth(false);
        set(null);
      }
      throw e;
    } finally {
      lock.current = false;
      setPending(false);
    }
  };
  const command: Command = async (tool, body) => {
    const read = tool === "get_integration_health";
    await post("/tools/" + tool, {
      ...(!read
        ? { request: crypto.randomUUID(), revision: state?.revision }
        : {}),
      ...body,
    });
  };
  async function login(e: FormEvent) {
    e.preventDefault();
    setPending(true);
    try {
      await api("/login", { password });
      setPassword("");
      await load();
      setMsg("");
    } catch {
      setMsg(
        "Sign-in failed. Check your password or try again later.",
        "error",
      );
    } finally {
      setPending(false);
    }
  }
  const [dirtyLink, setDirtyLink] = useState(false);
  const allowLeave = () =>
    tab !== "Links" ||
    !dirtyLink ||
    confirm(
      "Discard unsaved invitation changes? Choose Cancel to keep editing.",
    );
  const navigate = (v: string) => {
    if (v === tab || !allowLeave()) return;
    setDirtyLink(false);
    setTab(v);
    setMsg("");
    const u = new URL(location.href);
    u.searchParams.set("tab", v);
    history.replaceState(null, "", u);
  };
  const readiness = tab === "Overview" && state ? bookingReadiness(state) : "";
  return (
    <>
      <header className="mast admin-mast">
        <Brand
          href={auth === false ? "/" : "/admin"}
          onClick={(event) => {
            if (
              !auth ||
              event.button !== 0 ||
              event.metaKey ||
              event.ctrlKey ||
              event.shiftKey ||
              event.altKey
            )
              return;
            event.preventDefault();
            navigate("Overview");
          }}
        />
        <nav>
          <Theme />
          {auth && (
            <button
              onClick={() =>
                allowLeave() &&
                void post("/logout", {}).then(() => {
                  setDirtyLink(false);
                  setAuth(false);
                  set(null);
                  setMsg("");
                })
              }
            >
              Sign out
            </button>
          )}
        </nav>
      </header>
      {!auth || !state ? (
        <main className="login">
          <h1>Control Center</h1>
          <form onSubmit={(e) => void login(e)}>
            <Field label="Owner password">
              <input
                type="password"
                required
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </Field>
            <button className="primary" disabled={pending}>
              Sign in
            </button>
          </form>
          {message && <Notice tone={messageTone}>{message}</Notice>}
        </main>
      ) : (
        <main className="admin">
          <aside>
            <h1>Control Center</h1>
            <label className="section-picker">
              <span className="sr">Control Center section</span>
              <select value={tab} onChange={(e) => navigate(e.target.value)}>
                {tabs.map((v) => (
                  <option key={v}>{v}</option>
                ))}
              </select>
            </label>
            <nav aria-label="Control Center sections">
              {tabs.map((v) => (
                <button
                  key={v}
                  aria-current={v === tab ? "page" : undefined}
                  onClick={() => navigate(v)}
                >
                  {v}
                </button>
              ))}
            </nav>
          </aside>
          <div className="admin-content" aria-busy={pending}>
            {state.quarantine && (
              <Notice tone="warning">
                Restored in read-only quarantine. Review the ledger and current
                external state before recovery.
              </Notice>
            )}
            {message && (
              <Notice tone={messageTone}>
                {message}{" "}
                {message.includes("stale") && (
                  <button onClick={() => void load()}>
                    Reload current revision
                  </button>
                )}
              </Notice>
            )}
            {tab === "Overview" && (
              <section>
                <h2>Overview</h2>
                <div className="summary-grid">
                  <div>
                    <strong>
                      {state.links.filter((l) => l.config.enabled).length}
                    </strong>
                    Enabled links
                  </div>
                  <div>
                    <strong>{readiness}</strong>
                    Guest booking availability
                  </div>
                  <div>
                    <strong>{state.recoveryCount}</strong>Unresolved operations
                  </div>
                </div>
                <div className="policy-status">
                  <div className="policy-details">
                    <p>
                      {state.host.profile.name} · {state.host.profile.zone}
                    </p>
                    <p>
                      {state.health
                        .map(
                          (h) =>
                            (h.provider === "google"
                              ? "Google Calendar"
                              : "iCloud Calendar") +
                            " · " +
                            healthLabel(h.health),
                        )
                        .join(" · ") || "Calendar connection required"}
                    </p>
                    <p>
                      Booking policy: {state.host.paused ? "Paused" : "Enabled"}
                    </p>
                    {state.health.map(
                      (h) =>
                        h.checked !== null &&
                        h.checked > 0 && (
                          <small key={h.provider}>
                            {h.provider === "google" ? "Google" : "iCloud"} last
                            checked{" "}
                            {new Date(h.checked).toLocaleString("en", {
                              timeZone: state.host.profile.zone,
                            })}{" "}
                            · {state.host.profile.zone}
                          </small>
                        ),
                    )}
                    <div className="actions">
                      <button onClick={() => navigate("Calendars")}>
                        {state.health.some(
                          (h) => h.health === "reauth_required",
                        )
                          ? "Review calendar connection"
                          : "Check calendars"}
                      </button>
                      {state.recoveryCount > 0 && (
                        <button onClick={() => navigate("Bookings")}>
                          Review operations
                        </button>
                      )}
                      {!state.links.some((l) => l.config.enabled) && (
                        <button onClick={() => navigate("Links")}>
                          Manage links
                        </button>
                      )}
                      {readiness === "Hours needed" && (
                        <button onClick={() => navigate("Availability")}>
                          Set available hours
                        </button>
                      )}
                    </div>
                    {(["day", "week"] as const).map(
                      (period) =>
                        state.usage[period] && (
                          <p key={period}>
                            This {period}: {state.usage[period]!.count} meetings
                            /{" "}
                            {state.host.schedule.limits[
                              period === "day" ? "dayCount" : "weekCount"
                            ] ?? "unlimited"}
                            , {state.usage[period]!.minutes} minutes /{" "}
                            {state.host.schedule.limits[
                              period === "day" ? "dayMinutes" : "weekMinutes"
                            ] ?? "unlimited"}
                            .
                          </p>
                        ),
                    )}
                  </div>
                  <button
                    onClick={() => {
                      if (
                        confirm(
                          "Change availability for all new bookings and reschedules?",
                        )
                      )
                        void command("set_booking_pause", {
                          paused: !state.host.paused,
                          confirmed: true,
                        });
                    }}
                  >
                    {state.host.paused ? "Resume bookings" : "Pause bookings"}
                  </button>
                </div>
                <section className="upcoming">
                  <h3>Upcoming appointments</h3>
                  {state.upcoming.length ? (
                    <ul className="appointment-list">
                      {state.upcoming.map((b) => (
                        <li key={b.id}>
                          <div>
                            <strong>{JSON.parse(b.snapshot).title}</strong>
                            <time dateTime={new Date(b.start).toISOString()}>
                              {new Date(b.start).toLocaleString("en", {
                                timeZone: state.host.profile.zone,
                              })}
                            </time>
                          </div>
                          <span
                            className="appointment-state"
                            data-state={b.state}
                          >
                            {b.state.replaceAll("_", " ")}
                          </span>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p>No upcoming appointments.</p>
                  )}
                </section>
              </section>
            )}
            {tab === "Links" && (
              <Links
                links={state.links}
                host={state.host.profile.name}
                command={command}
                revision={state.revision}
                defaultLocale={state.host.profile.locale}
                zone={state.host.profile.zone}
                onDirtyChange={setDirtyLink}
              />
            )}
            {tab === "Availability" && schedule && (
              <HostAvailability
                value={schedule}
                saved={state.host.schedule}
                zone={state.host.profile.zone}
                set={setSchedule}
                save={() => command("update_availability_policy", { schedule })}
              />
            )}
            {tab === "Profile" && profile && (
              <section>
                <h2>Host profile</h2>
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (
                      profile.zone === state.host.profile.zone ||
                      confirm("Apply a new timezone to scheduling?")
                    )
                      void command("update_host_settings", { profile });
                  }}
                >
                  <Field label="Public display name">
                    <input
                      required
                      value={profile.name}
                      onChange={(e) =>
                        setProfile({ ...profile, name: e.target.value })
                      }
                    />
                  </Field>
                  <Field label="Host timezone">
                    <input
                      list="host-zones"
                      value={profile.zone}
                      onChange={(e) =>
                        setProfile({ ...profile, zone: e.target.value })
                      }
                    />
                    <datalist id="host-zones">
                      {["UTC", ...Intl.supportedValuesOf("timeZone")].map(
                        (v) => (
                          <option key={v}>{v}</option>
                        ),
                      )}
                    </datalist>
                  </Field>
                  <Field label="Default guest language">
                    <select
                      value={profile.locale}
                      onChange={(e) =>
                        setProfile({
                          ...profile,
                          locale: e.target.value as "en" | "it",
                        })
                      }
                    >
                      <option value="en">English</option>
                      <option value="it">Italiano</option>
                    </select>
                  </Field>
                  <Field label="Guest data retention (days)">
                    <input
                      type="number"
                      min={1}
                      max={365}
                      value={profile.retentionDays}
                      onChange={(e) =>
                        setProfile({
                          ...profile,
                          retentionDays: Number(e.target.value),
                        })
                      }
                    />
                  </Field>
                  <button className="primary">Save profile</button>
                </form>
              </section>
            )}
            {tab === "Calendars" && (
              <Connections state={state} command={command} post={post} />
            )}
            {tab === "Bookings" && <Bookings state={state} post={post} />}
            {tab === "Agent access" && <Access state={state} post={post} />}
            {tab === "Activity" && <Activity />}
            {tab === "Configuration" && (
              <ConfigFiles state={state} post={post} />
            )}
          </div>
        </main>
      )}
    </>
  );
}
