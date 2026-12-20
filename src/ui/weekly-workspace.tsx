import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { week } from "../domain/config";
import { api, ApiError } from "./common";
import type { State } from "./admin";
import { WeeklyEditor, type WeeklyDraft } from "./weekly";

const snapshot = (state: State): WeeklyDraft => ({
  host: structuredClone(state.host.schedule.weekly),
  links: Object.fromEntries(
    state.links.map((link) => [
      link.id,
      structuredClone(link.config.schedule.weekly),
    ]),
  ),
});
const same = (a: unknown, b: unknown) =>
  JSON.stringify(a) === JSON.stringify(b);
const days = [
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
  "Sunday",
];
function describe(value: WeeklyDraft["host"] | null | undefined) {
  if (value === undefined) return "Unavailable";
  if (value === null) return "Inherited from host";
  const time = (minute: number) =>
    `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;
  return value
    .map(
      (windows, day) =>
        `${days[day]}: ${windows.length ? windows.map(([a, b]) => `${time(a)}–${time(b)}`).join(", ") : "Closed"}`,
    )
    .join("; ");
}
type Request = {
  revision: number;
  request: string;
  host?: WeeklyDraft["host"];
  links: { id: string; weekly: WeeklyDraft["links"][string] }[];
};

export function WeeklyWorkspace({
  state,
  accept,
  onDirty,
  onUncertain,
  navigate,
}: {
  state: State;
  accept: (state: State) => void;
  onDirty: (dirty: boolean) => void;
  onUncertain: (uncertain: boolean) => void;
  navigate: (tab: string) => void;
}) {
  const [base, setBase] = useState(() => snapshot(state));
  const [baseRevision, setBaseRevision] = useState(state.revision);
  const [draft, setDraft] = useState(() => snapshot(state));
  const [request, setRequest] = useState<Request | null>(null);
  const [busy, setBusy] = useState(false);
  const [csrf, setCsrf] = useState(state.csrf);
  const [signInNeeded, setSignInNeeded] = useState(false);
  const lock = useRef(false);
  const [notice, setNotice] = useState("");
  const [current, setCurrent] = useState<State | null>(null);
  const [needsReload, setNeedsReload] = useState(false);
  const [pendingEditor, setPendingEditor] = useState(false);
  const [editorVersion, setEditorVersion] = useState(0);
  const dirty = !same(base, draft);
  const changed = useMemo(
    () => [
      ...(!same(base.host, draft.host) ? ["Host"] : []),
      ...state.links
        .filter((link) => !same(base.links[link.id], draft.links[link.id]))
        .map(
          (link) =>
            `${link.config.text.en.title || "Untitled link"} (link ${state.links.findIndex((item) => item.id === link.id) + 1})`,
        ),
    ],
    [base, draft, state.links],
  );
  useEffect(() => {
    onDirty(dirty || pendingEditor || request !== null);
    onUncertain(request !== null);
    if (!dirty && !pendingEditor && !request) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty, pendingEditor, request, onDirty, onUncertain]);
  async function readCurrent() {
    const next = await api<State>("/admin/state");
    if (
      !Number.isSafeInteger(next.revision) ||
      next.revision < 1 ||
      typeof next.csrf !== "string" ||
      !next.csrf
    )
      throw new Error("Unverifiable current revision");
    setCsrf(next.csrf);
    setCurrent(next);
    return next;
  }
  async function send(intent: Request, retry = false) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setNotice("Saving weekly hours…");
    let acknowledged = false;
    try {
      const result = await api<{ revision: number }>(
        "/admin/weekly",
        intent,
        csrf,
      );
      if (
        !Number.isSafeInteger(result.revision) ||
        result.revision !== intent.revision + 1
      )
        throw new Error("Unverifiable weekly save receipt");
      acknowledged = true;
      const latest = await readCurrent();
      const actual = snapshot(latest);
      const matches =
        (intent.host === undefined || same(intent.host, actual.host)) &&
        intent.links.every((link) => same(link.weekly, actual.links[link.id]));
      if (!matches || latest.revision < result.revision) {
        setNotice(
          "The save was acknowledged, but current hours differ. Compare the current revision before reapplying your draft.",
        );
        setRequest(null);
        return;
      }
      setBase(actual);
      setDraft(actual);
      setBaseRevision(latest.revision);
      setCurrent(null);
      setRequest(null);
      setSignInNeeded(false);
      accept(latest);
      setNotice("Weekly changes saved and verified.");
    } catch (error) {
      if (
        error instanceof ApiError &&
        (error.status === 401 || error.status === 403)
      ) {
        setSignInNeeded(true);
        setNotice(
          "Sign in again to reconcile this request. Your draft is retained.",
        );
      } else if (
        !acknowledged &&
        error instanceof ApiError &&
        error.code === "stale_revision"
      ) {
        setRequest(null);
        setNeedsReload(true);
        try {
          await readCurrent();
          setNeedsReload(false);
          setNotice(
            "Configuration changed elsewhere. Compare current hours before reapplying your draft.",
          );
        } catch (readError) {
          if (readError instanceof ApiError && readError.status === 401)
            setSignInNeeded(true);
          setNotice(
            "Configuration changed elsewhere. Reload the current revision before reapplying.",
          );
        }
      } else if (
        !acknowledged &&
        !retry &&
        error instanceof ApiError &&
        error.status >= 400 &&
        error.status < 500
      ) {
        setRequest(null);
        setNotice(
          `Weekly changes were not saved: ${error.code.replaceAll("_", " ")}.`,
        );
      } else {
        setNotice(
          acknowledged
            ? "The save was acknowledged, but verification is unresolved. Retry the same request; your draft is retained."
            : "The result is uncertain. Retry the same request to reconcile it; your draft is retained.",
        );
      }
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  async function signIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (lock.current) return;
    const form = event.currentTarget;
    const password = new FormData(form).get("password");
    if (typeof password !== "string") return;
    lock.current = true;
    setBusy(true);
    try {
      const session = await api<{ csrf: string }>("/login", { password });
      if (typeof session.csrf !== "string" || !session.csrf)
        throw new Error("Unverifiable session");
      setCsrf(session.csrf);
      setSignInNeeded(false);
      form.reset();
      setNotice(
        request
          ? "Signed in. Retry the same request to reconcile."
          : "Signed in. Reload the current revision to compare your draft.",
      );
    } catch {
      setNotice(
        "Could not sign in. Try again; your draft is retained.",
      );
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  function save() {
    if (lock.current) return;
    if (
      !week.safeParse(draft.host).success ||
      Object.values(draft.links).some(
        (value) => value !== null && !week.safeParse(value).success,
      )
    ) {
      setNotice(
        "Check weekly hours: use valid times and at most eight intervals per day.",
      );
      return;
    }
    const intent: Request = {
      revision: baseRevision,
      request: crypto.randomUUID(),
      ...(!same(base.host, draft.host) ? { host: draft.host } : {}),
      links: state.links
        .filter((link) => !same(base.links[link.id], draft.links[link.id]))
        .map((link) => ({ id: link.id, weekly: draft.links[link.id] })),
    };
    setRequest(intent);
    void send(intent);
  }
  function reapply() {
    if (!current) return;
    if (
      request &&
      !confirm(
        "The previous request's outcome is unresolved. Reapply your draft against the current revision as a new action?",
      )
    )
      return;
    const latest = snapshot(current);
    const next: WeeklyDraft = {
      host: same(base.host, draft.host) ? latest.host : draft.host,
      links: { ...latest.links },
    };
    for (const id of Object.keys(draft.links))
      if (!same(base.links[id], draft.links[id]) && id in latest.links)
        next.links[id] = draft.links[id];
    setBase(latest);
    setBaseRevision(current.revision);
    setDraft(next);
    accept(current);
    setCurrent(null);
    setRequest(null);
    setNotice(
      "Draft reapplied to the current revision. Review the changes, then save again.",
    );
  }
  return (
    <>
      <div className="actions">
        <button type="button" onClick={() => navigate("Availability")}>
          Full host availability editor
        </button>
        <button type="button" onClick={() => navigate("Links")}>
          Full link editors
        </button>
      </div>
      <fieldset
        disabled={busy || request !== null || current !== null || needsReload}
      >
        <WeeklyEditor
          key={editorVersion}
          zone={state.host.profile.zone}
          links={state.links}
          draft={draft}
          setDraft={setDraft}
          onPendingChange={setPendingEditor}
        />
      </fieldset>
      <p role="status" aria-live="polite">
        {notice}
      </p>
      {signInNeeded && (
        <form onSubmit={(event) => void signIn(event)}>
          <label>
            Owner password{" "}
            <input
              type="password"
              name="password"
              autoComplete="current-password"
              required
            />
          </label>
          <button type="submit" disabled={busy}>
            Sign in again
          </button>
        </form>
      )}
      {dirty && <p>Unsaved changes: {changed.join(", ")}</p>}
      {pendingEditor && (
        <p>Apply the interval editor changes before saving, or discard them.</p>
      )}
      {request && !current && !signInNeeded && (
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            void readCurrent()
              .then(() =>
                setNotice(
                  "The request outcome is unresolved. Compare the current hours with your draft; matching values alone do not prove this request committed.",
                ),
              )
              .catch((error: unknown) => {
                if (error instanceof ApiError && error.status === 401)
                  setSignInNeeded(true);
                setNotice(
                  "Could not load the current revision. Your draft and request are retained.",
                );
              })
              .finally(() => setBusy(false));
          }}
        >
          Compare current revision
        </button>
      )}
      {needsReload && (
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            void readCurrent()
              .then(() => {
                setNeedsReload(false);
                setNotice(
                  "Compare current hours before reapplying your draft.",
                );
              })
              .catch((error: unknown) => {
                if (error instanceof ApiError && error.status === 401)
                  setSignInNeeded(true);
                setNotice("Could not load the current revision. Try again.");
              })
              .finally(() => setBusy(false));
          }}
        >
          Reload current revision
        </button>
      )}
      {current && (
        <div>
          <p>
            Current revision: {current.revision}; draft based on revision{" "}
            {baseRevision}.
          </p>
          {current.host.profile.zone !== state.host.profile.zone && (
            <p>
              The host timezone changed from {state.host.profile.zone} to{" "}
              {current.host.profile.zone}. Review the draft against the current
              timezone before saving.
            </p>
          )}
          {!same(base.host, draft.host) && (
            <div>
              <h3>Host</h3>
              <p>Current: {describe(current.host.schedule.weekly)}</p>
              <p>Your draft: {describe(draft.host)}</p>
            </div>
          )}
          {state.links
            .filter((link) => !same(base.links[link.id], draft.links[link.id]))
            .map((link) => (
              <div key={link.id}>
                <h3>
                  {link.config.text.en.title || "Untitled link"} (link{" "}
                  {state.links.findIndex((item) => item.id === link.id) + 1})
                </h3>
                <p>Current: {describe(snapshot(current).links[link.id])}</p>
                <p>Your draft: {describe(draft.links[link.id])}</p>
              </div>
            ))}
          <button type="button" onClick={reapply}>
            Reapply my changed schedules to current revision
          </button>
        </div>
      )}
      <div className="actions">
        {request ? (
          <button
            type="button"
            disabled={busy || signInNeeded}
            onClick={() => void send(request, true)}
          >
            Retry same request
          </button>
        ) : (
          <button
            type="button"
            className="primary"
            disabled={
              !dirty || pendingEditor || busy || current !== null || needsReload
            }
            onClick={save}
          >
            Save changes
          </button>
        )}
        <button
          type="button"
          disabled={busy || request !== null || needsReload}
          onClick={() => {
            const latest = current ? snapshot(current) : base;
            setDraft(structuredClone(latest));
            setBase(latest);
            setPendingEditor(false);
            setEditorVersion((version) => version + 1);
            if (current) {
              setBaseRevision(current.revision);
              accept(current);
              setCurrent(null);
            }
            setNotice("Changes discarded.");
          }}
        >
          Discard changes
        </button>
      </div>
    </>
  );
}
