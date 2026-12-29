import { optionalStorage } from "./storage";
import { useVisit } from "./visit";
import { GuestDates } from "./guest-dates";
import { canExport, calendarFile } from "./calendar-file";
import {
  validMeetingUrl,
  publicMeeting,
  type MeetingView,
} from "../domain/meeting";
import { guestDetails } from "../domain/guest";
import { useEffect, useId, useRef, useState } from "react";
import { Temporal } from "@js-temporal/polyfill";
import {
  bookingPresentation,
  defaultLink,
  emptyConfig,
  localDate,
  translate,
  zone,
  type Link,
  type Locale,
} from "../domain/config";
import { slots, midnight, horizonEnd } from "../domain/availability";
import {
  api,
  ApiError,
  Brand,
  Field,
  LocalePicker,
  Notice,
  Theme,
  tr,
  useLanguage,
} from "./common";
const tabStorage = optionalStorage("sessionStorage");
const weekFreshness = 15_000;
const contactFields = ["name", "email", "note", "meetingUrl"] as const;
type ContactField = (typeof contactFields)[number];
interface Invite {
  statistics?: number;
  id: string;
  lang: Locale;
  host: string;
  title: string;
  welcome: string;
  description: string;
  duration: number;
  note: boolean;
  meeting?: ReturnType<typeof publicMeeting>;
  theme: string;
  siteKey?: string;
  paused: boolean;
  revision: number;
  horizon: number;
}
interface Receipt {
  zone?: string;
  id: string;
  link: string;
  version: number;
  state: string;
  start: number;
  duration: number;
  meet: string;
  meeting?: MeetingView;
  exportAllowed?: boolean;
  conference?: string;
  management?: string;
  csrf: string;
  revision: number;
  operation?: { id?: string; kind: string; phase: string; error?: string };
  presentation?: {
    name: string;
    title: string;
    theme?: Link["theme"];
    localized?: Record<
      Locale,
      Pick<Invite, "title" | "description" | "welcome">
    >;
  };
}
type GuestChange = {
  kind: "move" | "cancel";
  booking: string;
  link: string;
  version: number;
  revision: number;
  request: string;
  confirmed: true;
  start?: number;
};
type Widget = {
  render: (el: HTMLElement, opt: Record<string, unknown>) => string;
  remove: (id: string) => void;
};
declare global {
  interface Window {
    turnstile?: Widget;
  }
}
function Challenge({
  siteKey,
  onToken,
  lang,
}: {
  siteKey: string;
  lang: Locale;
  onToken: (s: string) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [failed, setFailed] = useState(false),
    [retry, setRetry] = useState(0);
  useEffect(() => {
    let id = "",
      cancelled = false;
    setFailed(false);
    onToken("");
    const fail = () => {
      if (!cancelled) {
        onToken("");
        setFailed(true);
      }
    };
    const mount = () => {
      if (!cancelled && ref.current && window.turnstile)
        id = window.turnstile.render(ref.current, {
          sitekey: siteKey,
          language: lang,
          action: "book",
          callback: (token: string) => {
            if (!cancelled) onToken(token);
          },
          "expired-callback": () => {
            if (!cancelled) onToken("");
          },
          "error-callback": fail,
        });
    };
    let script = document.querySelector<HTMLScriptElement>(
      "script[data-challenge]",
    );
    if (!script) {
      script = document.createElement("script");
      script.src =
        "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
      script.dataset.challenge = "true";
    }
    const load = () => {
      if (window.turnstile) mount();
      else loadError();
    };
    const loadError = () => {
      script.remove();
      fail();
    };
    script.addEventListener("load", load);
    script.addEventListener("error", loadError);
    if (!script.isConnected) document.head.appendChild(script);
    if (window.turnstile) mount();
    return () => {
      cancelled = true;
      script.removeEventListener("load", load);
      script.removeEventListener("error", loadError);
      if (!window.turnstile) script.remove();
      if (id) window.turnstile?.remove(id);
    };
  }, [siteKey, onToken, retry, lang]);
  return (
    <>
      <div ref={ref} />
      {failed && (
        <Notice tone="error">
          {tr(
            lang,
            "Verification could not be loaded.",
            "Impossibile caricare la verifica.",
          )}{" "}
          <button type="button" onClick={() => setRetry((v) => v + 1)}>
            {tr(lang, "Retry verification", "Riprova la verifica")}
          </button>
        </Notice>
      )}
    </>
  );
}
const sample = defaultLink();
sample.enabled = true;
sample.meeting = { method: "google_meet", allowGuestOverride: true };
sample.notice = 30;
sample.before = 10;
sample.after = 10;
sample.text.en.title = "A little time to talk";
sample.text.it.title = "Un po’ di tempo per parlare";
sample.text.en.welcome =
  "Pick a time for a conversation about your next project.";
sample.text.it.welcome =
  "Scegli un orario per parlare del tuo prossimo progetto.";
function mockInvite(l: Link, lang: Locale): Invite {
  return {
    id: "demo",
    lang,
    host: "Studio Loop",
    ...translate(l, lang),
    duration: l.duration,
    note: l.note,
    meeting: publicMeeting(l.meeting),
    theme: l.theme.preset,
    paused: false,
    horizon: l.horizon,
    revision: 1,
  };
}
function mockTimes(link: Link, date: string, tz: string, avoid?: number) {
  const host = emptyConfig().host;
  host.paused = false;
  host.profile.zone = "UTC";
  host.schedule.weekly = Array.from({ length: 7 }, () => [
    [540, 720],
    [780, 1020],
  ]);
  const d = Temporal.PlainDate.from(date),
    from = midnight(d, tz),
    end = midnight(d.add({ days: 7 }), tz);
  return slots(
    host,
    { ...link, enabled: true },
    "demo",
    Date.now(),
    [from, end],
    [],
    avoid === undefined
      ? []
      : [
          {
            booking: "demo",
            link: "demo",
            start: avoid,
            duration: link.duration,
            before: link.before,
            after: link.after,
          },
        ],
    avoid === undefined ? undefined : "demo",
  );
}
const zones = Intl.supportedValuesOf("timeZone");
const detected = () =>
  Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
export function Guest({
  preview,
  previewLang,
  previewHost,
  meetingPreview,
  previewKey,
}: {
  preview?: Link;
  previewLang?: Locale;
  previewHost?: string;
  previewKey?: string;
  meetingPreview?: boolean;
}) {
  const previewing = Boolean(preview),
    unsavedPreview = previewing && !previewKey,
    demo = /^(?:\/it)?\/demo\/?$/.test(location.pathname),
    manage = location.pathname === "/manage",
    statusPage = location.pathname === "/status",
    key = previewKey ?? (location.pathname.split("/")[2] || "");
  const [language, setLang] = useLanguage(!preview),
    lang = previewLang ?? language,
    t = (a: string, b: string) => tr(lang, a, b),
    base = "/invites/" + key;
  const [invite, setInvite] = useState<Invite | null>(
      demo ? mockInvite(sample, lang) : null,
    ),
    [receipt, setReceipt] = useState<Receipt | null>(null),
    [moving, setMoving] = useState(false);
  const [tz, setZone] = useState(detected),
    [zoneEdit, setZoneEdit] = useState(tz),
    [date, setDate] = useState(() => localDate(Date.now(), tz).toString()),
    [filter, setFilter] = useState("all");
  const [times, setTimes] = useState<number[]>([]),
    [start, setStart] = useState<number | null>(null),
    [revision, setRev] = useState(1),
    [loading, setLoading] = useState(true),
    [invitationReady, setInvitationReady] = useState(demo),
    [recovering, setRecovering] = useState(false),
    [pageDate, setPageDate] = useState(date),
    [checkingFrom, setCheckingFrom] = useState(date),
    [pageEnd, setPageEnd] = useState(0),
    [findFirst, setFindFirst] = useState(true),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [attempt, setAttempt] = useState(0);
  const [guest, setGuest] = useState({ name: "", email: "", note: "" }),
    [challenge, setChallenge] = useState(""),
    [challengeVersion, setChallengeVersion] = useState(0),
    [fresh, setFresh] = useState(false),
    [cancel, setCancel] = useState(false),
    [checkingChange, setCheckingChange] = useState(false);
  const [override, setOverride] = useState(false),
    [meetingInput, setMeetingInput] = useState("");
  const meetingPolicy = preview
    ? publicMeeting(preview.meeting)
    : invite?.meeting;
  const useOverride = Boolean(meetingPolicy?.allowGuestOverride && override);
  const guestForm = useRef<HTMLFormElement>(null);
  const fieldPrefix = useId();
  const [invalidFields, setInvalidFields] = useState<ContactField[]>([]);
  function markInvalid(fields: string[]) {
    const invalid = contactFields.filter((name) => fields.includes(name));
    if (!invalid.length) return false;
    setInvalidFields(invalid);
    const first = guestForm.current?.elements.namedItem(invalid[0]);
    if (first instanceof HTMLElement) first.focus();
    return true;
  }
  function updateField(key: ContactField, value: string) {
    setGuest((current) => ({ ...current, [key]: value }));
    setInvalidFields((current) => current.filter((field) => field !== key));
  }
  function fieldAttributes(key: ContactField) {
    const invalid = invalidFields.includes(key);
    return {
      name: key,
      "aria-invalid": invalid || undefined,
      "aria-describedby": invalid ? fieldPrefix + key : undefined,
    };
  }
  function fieldError(key: ContactField) {
    if (!invalidFields.includes(key)) return null;
    const message = {
      meetingUrl: t(
        "Enter a valid HTTPS meeting URL without credentials.",
        "Inserisci un URL HTTPS valido per l’incontro, senza credenziali.",
      ),
      name: t(
        "Enter a name between 1 and 100 characters.",
        "Inserisci un nome da 1 a 100 caratteri.",
      ),
      email: t(
        "Enter a complete email address, such as name@example.org.",
        "Inserisci un indirizzo email completo, ad esempio nome@example.org.",
      ),
      note: t(
        "Keep the note to 500 characters or fewer.",
        "La nota può contenere al massimo 500 caratteri.",
      ),
    }[key];
    return (
      <p className="field-error" role="alert" id={fieldPrefix + key}>
        {message}
      </p>
    );
  }
  const request = useRef(""),
    csrf = useRef(""),
    inflight = useRef(false),
    receiptEpoch = useRef(0),
    pendingChange = useRef<{
      input: GuestChange;
      acknowledged: boolean;
    } | null>(null),
    fragment = useRef(location.hash.slice(1));
  const managePath = (path: string) => {
    const booking = new URLSearchParams(location.search).get("booking");
    return (
      "/manage/" +
      path +
      (booking ? "?booking=" + encodeURIComponent(booking) : "")
    );
  };
  const receiptPath = () => {
    const id =
      new URLSearchParams(location.search).get("attempt") ||
      tabStorage.getItem("overlap.attempt.id");
    return id ? "/status?attempt=" + encodeURIComponent(id) : "/status";
  };
  const detailsHeading = useRef<HTMLHeadingElement>(null),
    choicesHeading = useRef<HTMLHeadingElement>(null);
  const outcomeHeading = useRef<HTMLHeadingElement>(null);
  const [showFilters, setShowFilters] = useState(false);
  const [zoneProblem, setZoneProblem] = useState(false);
  const [dayKey, setDayKey] = useState("");
  const [month, setMonth] = useState<string | null>(null);
  const [lookup, setLookup] = useState(0);
  const [expiry, setExpiry] = useState(0);
  const pages = useRef(
    new Map<
      string,
      {
        slots: number[];
        revision: number;
        until?: number;
        checked: number;
        counts: Map<string, { am: number; pm: number }>;
      }
    >(),
  );
  const scope = JSON.stringify([
    base,
    tz,
    attempt,
    moving,
    moving && receipt?.id,
    receipt?.version,
    invite?.revision,
  ]);
  useEffect(() => {
    pages.current.clear();
  }, [scope]);
  // Expiry only changes the month display. A guest action starts the next read.
  useEffect(() => {
    if (!month || loading) return;
    const now = Date.now();
    const deadlines = [...pages.current.values()]
      .map((page) => page.checked + weekFreshness)
      .filter((end) => end > now);
    if (!deadlines.length) return;
    const timer = setTimeout(
      () => {
        const panel = choicesHeading.current?.closest(".guest-work");
        const focused = document.activeElement;
        const ms =
          focused instanceof HTMLElement &&
          (focused.dataset.slot ?? focused.dataset.earliest);
        if (
          ms &&
          panel?.contains(focused) &&
          (pages.current.get(pageDate)?.checked ?? 0) + weekFreshness <=
            Date.now()
        ) {
          panel
            .querySelector<HTMLButtonElement>(
              '[data-day="' + localDate(Number(ms), tz).toString() + '"]',
            )
            ?.focus();
        }
        setExpiry((value) => value + 1);
      },
      Math.min(...deadlines) - now,
    );
    return () => clearTimeout(timer);
  }, [month, loading, expiry, scope, pageDate, tz]);
  const manualZone = useRef(false);
  useEffect(() => {
    const saved = receipt?.zone;
    if (saved && !manualZone.current && zone.safeParse(saved).success) {
      setZone(saved);
      setZoneEdit(saved);
    }
  }, [receipt?.zone]);
  useEffect(() => {
    if (!moving && document.activeElement === document.body)
      outcomeHeading.current?.focus();
  }, [receipt?.state, moving]);
  const returnFocus = useRef(false);
  const [bookingIssue, setBookingIssue] = useState("");
  const [details, setDetails] = useState(false),
    [copied, setCopied] = useState(false);
  useVisit(
    invitationReady &&
      invite?.statistics &&
      !previewing &&
      !demo &&
      !moving &&
      !manage &&
      !statusPage &&
      !receipt &&
      !recovering
      ? invite.id
      : undefined,
    base,
    details && !!start,
    invite?.statistics,
  );
  useEffect(() => {
    if (details) detailsHeading.current?.focus();
  }, [details]);
  useEffect(() => {
    if (!details && !loading && returnFocus.current) {
      returnFocus.current = false;
      const selected =
        start &&
        choicesHeading.current
          ?.closest(".guest-work")
          ?.querySelector<HTMLButtonElement>('[data-slot="' + start + '"]');
      const recovery = choicesHeading.current
        ?.closest(".guest-work")
        ?.querySelector<HTMLButtonElement>("[data-selection-recovery]");
      (selected || recovery || choicesHeading.current)?.focus();
    }
  }, [details, start, loading, dayKey]);
  function unavailableInvitation() {
    setInvitationReady(false);
    setRecovering(false);
    setInvite(null);
    setTimes([]);
    setDetails(false);
    setStart(null);
    setError("invitation_unavailable");
  }
  const act = async (fn: () => Promise<void>) => {
    if (inflight.current) return;
    inflight.current = true;
    setBusy(true);
    setError("");
    try {
      await fn();
    } catch (e) {
      if (
        !manage &&
        !statusPage &&
        !demo &&
        !moving &&
        e instanceof ApiError &&
        e.status === 404 &&
        e.code === "unavailable"
      ) {
        tabStorage.removeItem("overlap.attempt.path." + request.current);
        tabStorage.removeItem("overlap.attempt.id");
        tabStorage.removeItem("overlap.attempt.link");
        request.current = "";
        unavailableInvitation();
        return;
      }
      if (
        !moving &&
        !manage &&
        !statusPage &&
        e instanceof ApiError &&
        e.status === 422 &&
        e.code === "invalid_input" &&
        markInvalid(
          e.fields
            .filter((path) => path.startsWith("guest."))
            .map((path) => path.slice(6)),
        )
      ) {
        tabStorage.removeItem("overlap.attempt.path." + request.current);
        tabStorage.removeItem("overlap.attempt.id");
        tabStorage.removeItem("overlap.attempt.link");
        request.current = "";
        return;
      }
      if (pendingChange.current) setCheckingChange(true);
      if (invite?.siteKey) {
        setChallenge("");
        setChallengeVersion((v) => v + 1);
      }
      if (
        e instanceof ApiError &&
        ["slot_changed", "stale_revision"].includes(e.code)
      ) {
        setBookingIssue(e.code);
        returnFocus.current = true;
        setDetails(false);
        setStart(null);
        request.current = "";
        tabStorage.removeItem("overlap.attempt.link");
        tabStorage.removeItem("overlap.attempt.id");
        setAttempt((a) => a + 1);
      } else {
        if (
          !manage &&
          e instanceof ApiError &&
          [
            "challenge_failed",
            "challenge_required",
            "booking_unavailable",
            "unauthorized",
          ].includes(e.code)
        ) {
          csrf.current = "";
          tabStorage.removeItem("overlap.attempt.path." + request.current);
          request.current = "";
          tabStorage.removeItem("overlap.attempt.link");
          tabStorage.removeItem("overlap.attempt.id");
        }
        if (
          !moving &&
          !manage &&
          !statusPage &&
          !demo &&
          tabStorage.getItem("overlap.attempt.link") &&
          (!(e instanceof ApiError && e.status < 500) ||
            e.code === "request_conflict")
        ) {
          setRecovering(true);
          setInvitationReady(false);
          setAttempt((a) => a + 1);
        } else setError(e instanceof ApiError ? e.code : "unavailable");
      }
    } finally {
      inflight.current = false;
      setBusy(false);
    }
  };
  const formatters = new Map<string, Intl.DateTimeFormat>();
  const fmt = (ms: number, opt: Intl.DateTimeFormatOptions) => {
    const k = JSON.stringify(opt);
    let f = formatters.get(k);
    if (!f) {
      f = new Intl.DateTimeFormat(lang, { timeZone: tz, ...opt });
      formatters.set(k, f);
    }
    return f.format(ms);
  };
  const clock = (ms: number) =>
    fmt(ms, {
      hour: "2-digit",
      minute: "2-digit",
      timeZoneName: "shortOffset",
    });
  const label = (ms: number) =>
    fmt(ms, { weekday: "long", month: "short", day: "numeric" });
  const presentation = receipt?.presentation;
  // Older bookings contain the original title and host name only.
  const copy = presentation
    ? (presentation.localized?.[lang] ?? {
        title: presentation.title,
        welcome: "",
        description: "",
      })
    : preview
      ? translate(preview, lang)
      : invite;
  const title = copy?.title || t("Your appointment", "Il tuo appuntamento");
  useEffect(() => {
    if (!preview && !demo) document.title = title + " · Overlap";
  }, [title, preview, demo]);
  useEffect(() => {
    let live = true;
    function failedAttempt(r: Receipt) {
      if (r.state !== "failed" || r.operation?.kind !== "create") return false;
      const path = tabStorage.getItem(
        "overlap.attempt.path." +
          new URLSearchParams(receiptPath().split("?")[1]).get("attempt"),
      );
      if (
        statusPage &&
        (!path || !/^\/b\/[A-Za-z0-9_-]+(?:\/[a-z0-9-]+)?\/?$/.test(path))
      )
        return false;
      if (statusPage) history.replaceState(null, "", path + "?lang=" + lang);
      request.current = "";
      csrf.current = "";
      tabStorage.removeItem("overlap.attempt.id");
      tabStorage.removeItem("overlap.attempt.link");
      setReceipt(null);
      setStart(null);
      setDetails(false);
      setBookingIssue(r.operation.error || "booking_unavailable");
      setError("");
      setAttempt((v) => v + 1);
      return true;
    }
    async function load() {
      if (unsavedPreview) return;
      if (demo) {
        setInvite(mockInvite(sample, lang));
        return;
      }
      if (manage || statusPage) {
        const epoch = receiptEpoch.current;
        if (manage && fragment.current) {
          const secret = fragment.current;
          const awaiting = new URL(location.href);
          awaiting.hash = "";
          awaiting.searchParams.delete("booking");
          awaiting.searchParams.set("exchange", "pending");
          history.replaceState(null, "", awaiting);
          const exchange = await api<{ booking: string }>("/manage/exchange", {
            secret,
          });
          const nextUrl = new URL(location.href);
          nextUrl.searchParams.delete("exchange");
          nextUrl.searchParams.set("booking", exchange.booking);
          history.replaceState(null, "", nextUrl);

          fragment.current = "";
        }
        if (
          manage &&
          new URLSearchParams(location.search).get("exchange") === "pending"
        )
          throw new ApiError("unauthorized", 401);
        const r = await api<Receipt>(
          manage ? managePath("status") : receiptPath(),
        );
        if (live && epoch === receiptEpoch.current && !pendingChange.current) {
          if (failedAttempt(r)) return;
          setError("");
          csrf.current = r.csrf;
          setReceipt(r);
          setRev(r.revision);
        }
        return;
      }
      const pending = !previewing && tabStorage.getItem("overlap.attempt.id");
      const originalPath =
        pending && tabStorage.getItem("overlap.attempt.path." + pending);
      if (
        pending &&
        originalPath === location.pathname &&
        tabStorage.getItem("overlap.attempt.link")
      ) {
        setRecovering(true);
        setInvitationReady(false);
        try {
          const status = await api<Receipt>(receiptPath());
          if (!live) return;
          if (failedAttempt(status)) {
            setRecovering(false);
            return;
          }
          if (status.state !== "draft") {
            csrf.current = status.csrf;
            setReceipt(status);
            setError("");
            setRecovering(false);
            tabStorage.removeItem("overlap.attempt.link");
            history.replaceState(null, "", receiptPath() + "&lang=" + lang);
            return;
          }
        } catch (e) {
          if (!live) return;
          if (!(
            e instanceof ApiError &&
            e.code === "status_unavailable" &&
            e.status === 404
          ))
            throw e;
          // The POST may still be in flight. A retry must reuse its original UUID.
          request.current = pending;
        }
      }
      const inv = await api<Invite>(base + "?lang=" + lang).catch(
        (cause: unknown) => {
          if (cause instanceof ApiError && cause.status === 404)
            throw new ApiError("invitation_unavailable", 404);
          throw cause;
        },
      );
      if (live) {
        setInvite(inv);
        setInvitationReady(true);
        setRecovering(false);
        setError("");
      }
    }
    void load().catch((e) => {
      if (live) {
        if (e instanceof ApiError && e.code === "invitation_unavailable") {
          unavailableInvitation();
          return;
        }
        setError(e instanceof ApiError ? e.code : "unavailable");
      }
    });
    return () => {
      live = false;
    };
  }, [
    demo,
    previewing,
    unsavedPreview,
    lang,
    base,
    manage,
    statusPage,
    attempt,
  ]);
  useEffect(() => {
    if (
      (receipt && !moving) ||
      ((!invite || !invitationReady || recovering) && !moving)
    )
      return;
    let live = true;
    const controller = new AbortController();
    setLoading(true);
    setError("");
    const readWeek = async (date: string) => {
      setCheckingFrom(date);
      const known = pages.current.get(date);
      if (
        month &&
        known &&
        known.checked + weekFreshness > Date.now() &&
        known.revision === (invite?.revision ?? receipt?.revision) &&
        !findFirst
      )
        return known;
      const result = await fetchWeek(date);
      if (live) {
        if (result.revision !== (invite?.revision ?? receipt?.revision))
          pages.current.clear();
        const checked = Date.now();
        for (const [key, page] of pages.current)
          if (page.checked + weekFreshness <= checked)
            pages.current.delete(key);
        const counts = new Map<string, { am: number; pm: number }>();
        for (const ms of result.slots) {
          const local =
            Temporal.Instant.fromEpochMilliseconds(ms).toZonedDateTimeISO(tz);
          const day = local.toPlainDate().toString();
          const totals = counts.get(day) ?? { am: 0, pm: 0 };
          totals[local.hour < 12 ? "am" : "pm"]++;
          counts.set(day, totals);
        }
        pages.current.delete(date);
        pages.current.set(date, { ...result, checked, counts });
      }
      return result;
    };
    const fetchWeek = async (date: string) => {
      if (demo)
        return {
          slots: mockTimes(
            sample,
            date,
            tz,
            moving ? receipt?.start : undefined,
          ),
          revision: 1,
          until: horizonEnd(Date.now(), "UTC", sample.horizon),
        };
      const route = moving ? managePath("slots") : base + "/slots";
      return api<{ slots: number[]; revision: number; until?: number }>(
        route +
          (route.includes("?") ? "&" : "?") +
          new URLSearchParams({ date, zone: tz }),
        undefined,
        undefined,
        controller.signal,
      );
    };
    const run = async () => {
      const firstDate = findFirst ? localDate(Date.now(), tz).toString() : date;
      let cursor = Temporal.PlainDate.from(firstDate);
      let result = await readWeek(firstDate);
      const stop =
        result.until ??
        midnight(
          localDate(Date.now(), tz).add({ days: invite?.horizon ?? 90 }),
          tz,
        );
      const initialRevision = result.revision;
      while (
        findFirst &&
        !result.slots.length &&
        midnight(cursor.add({ days: 7 }), tz) < stop
      ) {
        if (!live) return;
        cursor = cursor.add({ days: 7 });
        result = await readWeek(cursor.toString());
        if (result.revision !== initialRevision)
          throw new ApiError("stale_revision", 409);
      }
      let updated: Invite | undefined;
      if (!demo && !moving && invite && invite.revision !== result.revision) {
        updated = await api<Invite>(
          base + "?lang=" + lang,
          undefined,
          undefined,
          controller.signal,
        );
        if (updated.revision !== result.revision)
          throw new ApiError("stale_revision", 409);
      }
      return {
        ...result,
        stop,
        updated,
        date: cursor.toString(),
      };
    };
    const load = () =>
      void run()
        .then((r) => {
          if (live && r) {
            if (r.updated) {
              setInvite(r.updated);
              if (start !== null) setBookingIssue("stale_revision");
              setStart(null);
              setDetails(false);
            }
            setPageEnd(r.stop);
            setPageDate(r.date);
            setTimes(r.slots);
            setRev(r.revision);
          }
        })
        .catch((e) => {
          if (live) {
            pages.current.clear();
            setTimes([]);
            if (!moving && e instanceof ApiError && e.status === 404) {
              unavailableInvitation();
            } else setError(e instanceof ApiError ? e.code : "unavailable");
          }
        })
        .finally(() => {
          if (live) setLoading(false);
        });
    const timer = setTimeout(load, findFirst ? 0 : 65);
    return () => {
      clearTimeout(timer);
      live = false;
      controller.abort();
    };
  }, [
    invite,
    receipt,
    moving,
    date,
    tz,
    base,
    demo,
    lang,
    attempt,
    invitationReady,
    recovering,
    lookup,
    findFirst,
  ]);
  useEffect(() => {
    if (
      demo ||
      !receipt ||
      !receipt.operation ||
      (!["prepared", "intent"].includes(receipt.operation.phase) &&
        receipt.conference !== "pending")
    )
      return;
    const epoch = receiptEpoch.current;
    let active = true;
    const current = () =>
      active && receiptEpoch.current === epoch && !pendingChange.current;
    const id = setTimeout(() => {
      if (!current()) return;
      void api<Receipt>(manage ? managePath("status") : receiptPath())
        .then((r) => {
          if (!current()) return;
          setError("");
          setFresh(receipt.state === "pending" && r.state === "confirmed");
          setReceipt(r);
          if (r.state === "failed") setAttempt((v) => v + 1);
        })
        .catch(() => {
          if (current()) setError("unavailable");
        });
    }, 4500);
    return () => {
      active = false;
      clearTimeout(id);
    };
  }, [receipt, demo, manage]);
  const bookingIssueMessage = (code?: string) =>
    code === "slot_changed" || code === "stale_revision"
      ? t(
          "That time changed. Choose an available time again.",
          "La disponibilità è cambiata. Scegli un nuovo orario.",
        )
      : t(
          "We cannot verify availability right now. Try again shortly.",
          "Al momento non possiamo verificare la disponibilità. Riprova tra poco.",
        );
  const showError = () =>
    (manage || statusPage || recovering) &&
    !moving &&
    ["unavailable", "booking_unavailable"].includes(error)
      ? t(
          "We cannot check your booking right now.",
          "Al momento non possiamo verificare la prenotazione.",
        )
      : error === "invitation_unavailable"
        ? t(
            "This invitation is no longer available. Ask the host for a current link.",
            "Questo invito non è più disponibile. Chiedi un link aggiornato all’organizzatore.",
          )
        : [
              "booking_unavailable",
              "unavailable",
              "slot_changed",
              "stale_revision",
            ].includes(error)
          ? bookingIssueMessage(error)
          : error === "paused"
            ? t("Booking is paused.", "Le prenotazioni sono sospese.")
            : error === "unauthorized"
              ? t(
                  "Open the management link from your invitation.",
                  "Apri il link di gestione dal tuo invito.",
                )
              : error.startsWith("challenge")
                ? t(
                    "Complete the verification and retry.",
                    "Completa la verifica e riprova.",
                  )
                : t(
                    "This request is unavailable. Try again shortly.",
                    "Richiesta non disponibile. Riprova tra poco.",
                  );
  const choose = (value: number) => {
    setDayKey(localDate(value, tz).toString());
    setBookingIssue("");
    setStart(value);
    setDetails(true);
    request.current =
      tabStorage.getItem("overlap.attempt.link") === invite?.id
        ? tabStorage.getItem("overlap.attempt.id") || ""
        : "";
    setFresh(false);
  };
  const reset = () => {
    setDayKey("");
    setMonth(null);
    setDetails(false);
    setStart(null);
    setMoving(false);
    setReceipt(null);
    setCancel(false);
    setOverride(false);
    setMeetingInput("");
    setGuest({ name: "", email: "", note: "" });
    setInvalidFields([]);
    request.current = "";
  };
  function finishChange(r: Receipt) {
    pendingChange.current = null;
    setCheckingChange(false);
    setReceipt(r);
    csrf.current = r.csrf;
    setRev(r.revision);
    setFresh(r.state === "confirmed" && r.operation?.phase === "done");
    setMoving(false);
    setCancel(false);
    setDetails(false);
    setStart(null);
    request.current = "";
  }
  async function sendChange(input: GuestChange) {
    const change = pendingChange.current ?? { input, acknowledged: false };
    pendingChange.current = change;
    receiptEpoch.current++;
    if (!change.acknowledged) {
      try {
        await api(managePath("mutate"), change.input, csrf.current);
        change.acknowledged = true;
      } catch (error) {
        if (
          error instanceof ApiError &&
          error.status < 500 &&
          error.code !== "request_conflict"
        ) {
          pendingChange.current = null;
          setCheckingChange(false);
        }
        throw error;
      }
    }
    finishChange(await api<Receipt>(managePath("status")));
  }
  async function recoverChange() {
    const change = pendingChange.current;
    if (!change) return;
    const latest = await api<Receipt>(managePath("status"));
    if (
      change.acknowledged ||
      latest.state === "cancelled" ||
      latest.operation?.id === change.input.request
    ) {
      finishChange(latest);
      return;
    }
    csrf.current = latest.csrf;
    await sendChange(change.input);
  }
  const selectedMethod = receipt
    ? (receipt.meeting?.method ??
      (receipt.exportAllowed === undefined ? "google_meet" : undefined))
    : useOverride
      ? "custom_url"
      : meetingPolicy?.method;
  const meetingLabel =
    selectedMethod === "custom_url"
      ? (receipt ? receipt.meeting?.source === "guest_override" : useOverride)
        ? t("Your meeting link", "Il tuo link per l’incontro")
        : t(
            "Meeting link provided by the host",
            "Link fornito dall’organizzatore",
          )
      : selectedMethod === "in_person"
        ? t("In person", "Di persona")
        : selectedMethod === "google_meet"
          ? "Google Meet"
          : "—";
  const physical = receipt
    ? !busy &&
      !checkingChange &&
      !pendingChange.current &&
      receipt.operation?.phase === "done" &&
      receipt.state === "confirmed" &&
      receipt.meeting?.method === "in_person"
      ? receipt.meeting
      : undefined
    : meetingPolicy?.method === "in_person"
      ? meetingPolicy
      : undefined;
  const meetingChoice = (
    <fieldset>
      <legend>{t("Meeting location", "Luogo dell’incontro")}</legend>
      {meetingPolicy?.allowGuestOverride && (
        <label>
          <input
            type="checkbox"
            checked={override}
            onChange={(e) => {
              setOverride(e.target.checked);
              setMeetingInput("");
              setInvalidFields((current) =>
                current.filter((k) => k !== "meetingUrl"),
              );
            }}
          />{" "}
          {t(
            "Use a different meeting link",
            "Usa un altro link per l'incontro",
          )}
        </label>
      )}
      {useOverride && (
        <>
          <Field label={t("Meeting URL", "URL dell’incontro")}>
            <input
              type="text"
              inputMode="url"
              autoComplete="off"
              {...fieldAttributes("meetingUrl")}
              value={meetingInput}
              onChange={(e) => {
                setMeetingInput(e.target.value);
                setInvalidFields((current) =>
                  current.filter((k) => k !== "meetingUrl"),
                );
              }}
            />
          </Field>
          {fieldError("meetingUrl")}
        </>
      )}
    </fieldset>
  );
  async function submit() {
    if (!start) return;
    if (zoneEdit !== tz) {
      setZoneProblem(true);
      guestForm.current
        ?.querySelector<HTMLInputElement>("input[list]")
        ?.focus();
      return;
    }
    if (preview) return;
    const i = invite;
    const contact = {
      ...guest,
      ...(useOverride ? { meetingUrl: meetingInput } : {}),
      note: i?.note ? guest.note : "",
    };
    if (!moving) {
      if (useOverride && !validMeetingUrl(meetingInput)) {
        markInvalid(["meetingUrl"]);
        return;
      }
      const result = guestDetails.safeParse(contact);
      if (!result.success) {
        markInvalid(result.error.issues.map((issue) => String(issue.path[0])));
        return;
      }
      Object.assign(contact, result.data);
      setInvalidFields([]);
    }
    if (demo) {
      setReceipt({
        id: (moving && receipt?.id) || crypto.randomUUID(),
        operation: { kind: moving ? "move" : "create", phase: "done" },
        link: "demo",
        version: (receipt?.version ?? 0) + 1,
        state: "confirmed",
        start,
        duration: i?.duration ?? 30,
        meet: "",
        meeting: moving
          ? receipt?.meeting
          : useOverride
            ? {
                method: "custom_url",
                source: "guest_override",
                url: meetingInput.trim(),
              }
            : { method: "google_meet", source: "host_default" },
        conference: useOverride ? "not_applicable" : undefined,
        csrf: "",
        revision: 1,
        presentation: bookingPresentation(sample, "Studio Loop", lang),
      });
      setFresh(true);
      setMoving(false);
      setDetails(false);
      return;
    }
    request.current ||= crypto.randomUUID();
    let r: Receipt;
    if (moving && receipt) {
      await sendChange({
        kind: "move",
        booking: receipt.id,
        link: receipt.link,
        version: receipt.version,
        revision,
        start,
        request: request.current,
        confirmed: true,
      });
      return;
    } else {
      if (!csrf.current) {
        const q = await api<{ csrf: string }>("/draft", {});
        csrf.current = q.csrf;
      }
      tabStorage.setItem(
        "overlap.attempt.path." + request.current,
        location.pathname,
      );
      tabStorage.setItem("overlap.attempt.link", i!.id);
      tabStorage.setItem("overlap.attempt.id", request.current);
      await api(
        base + "/book",
        {
          kind: "create",
          link: i!.id,
          revision,
          start,
          request: request.current,
          confirmed: true,
          guest: {
            ...contact,
            zone: tz,
            locale: lang,
          },
          challenge,
        },
        csrf.current,
      );
      history.replaceState(
        null,
        "",
        receiptPath() +
          (receiptPath().includes("?") ? "&" : "?") +
          "lang=" +
          lang,
      );
      tabStorage.removeItem("overlap.attempt.link");
      r = await api<Receipt>(receiptPath());
    }
    csrf.current = r.csrf;
    setReceipt(r);
    setFresh(r.state === "confirmed" && r.operation?.phase === "done");
    setMoving(false);
    setDetails(false);
  }
  async function cancelBooking() {
    if (!receipt) return;
    if (!demo) {
      await sendChange({
        kind: "cancel",
        booking: receipt.id,
        link: receipt.link,
        version: receipt.version,
        revision: receipt.revision,
        request: (request.current ||= crypto.randomUUID()),
        confirmed: true,
      });
    } else setReceipt({ ...receipt, state: "cancelled" });
    setCancel(false);
    setFresh(false);
  }
  const passes = (ms: number) => {
    if (filter === "all") return true;
    const h =
      Temporal.Instant.fromEpochMilliseconds(ms).toZonedDateTimeISO(tz).hour;
    return filter === "am" ? h < 12 : h >= 12;
  };
  const visible = times.filter(passes);
  const filterLabel =
    filter === "all"
      ? t("All", "Tutti")
      : filter === "am"
        ? t("Morning", "Mattina")
        : t("Afternoon", "Pomeriggio");
  function zoneLabel(ms: number, compact = false) {
    const offset = Temporal.Instant.fromEpochMilliseconds(ms)
      .toZonedDateTimeISO(tz)
      .offset.replace(/:00$/, "")
      .replace(/^([+-])0(?=\d)/, "$1");
    const city = tz.split("/").at(-1)!.replaceAll("_", " ");
    const name = new Intl.DateTimeFormat(lang, {
      timeZone: tz,
      timeZoneName: "longGeneric",
    })
      .formatToParts(ms)
      .find((p) => p.type === "timeZoneName")?.value;
    return (
      (tz === "UTC" ? "UTC" : city + " · UTC" + offset) +
      (!compact && name && name !== city && tz !== "UTC"
        ? " (" + name + ")"
        : "")
    );
  }
  function timeSummary(ms: number, duration: number) {
    const end = ms + duration * 60_000;
    return (
      <dl className="appointment-summary">
        <div>
          <dt>{t("Date", "Data")}</dt>
          <dd>{label(ms)}</dd>
        </div>
        <div>
          <dt>{t("Time", "Orario")}</dt>
          <dd>
            {clock(ms)} –{" "}
            {localDate(ms, tz).equals(localDate(end, tz))
              ? ""
              : label(end) + " · "}
            {clock(end)}
          </dd>
        </div>
        <div>
          <dt>{t("Time zone", "Fuso orario")}</dt>
          <dd>
            {zoneLabel(ms)}
            {tz !== "UTC" && " · " + tz}
          </dd>
        </div>
        <div>
          <dt>{t("Duration", "Durata")}</dt>
          <dd>
            {duration} min · {meetingLabel}
          </dd>
        </div>
      </dl>
    );
  }
  const groups = new Map<string, number[]>();
  for (const ms of visible) {
    const d = localDate(ms, tz).toString();
    const group = groups.get(d);
    if (group) group.push(ms);
    else groups.set(d, [ms]);
  }
  const zoneField = (
    <div>
      <Field label={t("Time zone", "Fuso orario")}>
        <input
          list={fieldPrefix + "zones"}
          value={zoneEdit}
          aria-invalid={zoneEdit !== tz}
          aria-describedby={
            zoneProblem ? fieldPrefix + "zone-error" : undefined
          }
          onBlur={(event) => {
            // Let submit report the error after the click lands on its target.
            const next = event.relatedTarget;
            if (
              next instanceof HTMLButtonElement &&
              next.type === "submit" &&
              next.form === guestForm.current &&
              next.form
            )
              return;
            setZoneProblem(zoneEdit !== tz);
          }}
          onChange={(e) => {
            setZoneProblem(false);
            setZoneEdit(e.target.value);
            const nextZone = e.target.value;
            if (nextZone !== tz && zone.safeParse(nextZone).success) {
              manualZone.current = true;
              if (
                start !== null &&
                (details || dayKey === localDate(start, tz).toString())
              ) {
                const selected = localDate(start, nextZone).toString();
                setFindFirst(false);
                setDate(selected);
                setDayKey(selected);
                if (month) setMonth(selected.slice(0, 7));
              } else if (findFirst)
                setDate(localDate(Date.now(), nextZone).toString());
              setZone(nextZone);
            }
          }}
        />
        <datalist id={fieldPrefix + "zones"}>
          {["UTC", ...zones].map((s) => (
            <option key={s}>{s}</option>
          ))}
        </datalist>
      </Field>
      {zoneEdit === tz && tz !== "UTC" && (
        <small>{zoneLabel(start ?? times[0] ?? Date.now())}</small>
      )}
      {zoneProblem && (
        <p className="field-error" role="alert" id={fieldPrefix + "zone-error"}>
          {t(
            "Choose a time zone from the list. Times are still shown in",
            "Scegli un fuso dall’elenco. Gli orari sono ancora espressi in",
          )}{" "}
          {tz}.
        </p>
      )}
    </div>
  );
  const active = dayKey || groups.keys().next().value;
  const timeCounts = new Map<string, number>();
  const daySlots = (groups.get(active ?? "") ?? []).map((ms) => {
    const time = fmt(ms, { hour: "2-digit", minute: "2-digit" });
    timeCounts.set(time, (timeCounts.get(time) ?? 0) + 1);
    return { ms, time };
  });
  const hasLaterPage =
    midnight(Temporal.PlainDate.from(pageDate).add({ days: 7 }), tz) < pageEnd;
  const earlierDisabled =
    loading || pageDate <= localDate(Date.now(), tz).toString();
  const laterDisabled = loading || !hasLaterPage;
  const firstDay = Temporal.PlainDate.from(loading ? checkingFrom : pageDate);
  const rangeStart = midnight(firstDay, tz);
  const rangeEnd = midnight(firstDay.add({ days: 7 }), tz) - 1;
  const weekRange = new Intl.DateTimeFormat(lang, {
    timeZone: tz,
    month: "short",
    day: "numeric",
  }).formatRange(
    rangeStart,
    Math.max(rangeStart, Math.min(rangeEnd, pageEnd ? pageEnd - 1 : rangeEnd)),
  );
  const today = localDate(Date.now(), tz).toString();
  const shown = month ? Temporal.PlainDate.from(month + "-01") : firstDay;
  const lastDay = pageEnd ? localDate(pageEnd - 1, tz).toString() : today;
  const inPage = (day: string, from: string) =>
    day >= from &&
    day < Temporal.PlainDate.from(from).add({ days: 7 }).toString();
  function coverage(day: string) {
    for (const [from, result] of [...pages.current].reverse()) {
      if (
        result.revision === revision &&
        result.checked + weekFreshness > Date.now() &&
        inPage(day, from)
      )
        return { from, counts: result.counts };
    }
  }
  function count(day: string) {
    if (!month && !error && !loading && inPage(day, pageDate))
      return groups.get(day)?.length ?? 0;
    const known = coverage(day);
    if (!known) return undefined;
    const counts = known.counts.get(day) ?? { am: 0, pm: 0 };
    return filter === "am"
      ? counts.am
      : filter === "pm"
        ? counts.pm
        : counts.am + counts.pm;
  }
  function openRange(from: string, day = "", refresh = false) {
    returnFocus.current = false;
    setDayKey(day);
    if (refresh && date === from && !findFirst) setLookup((value) => value + 1);
    if (date !== from || findFirst || refresh) {
      setCheckingFrom(from);
      setLoading(true);
    }
    setFindFirst(false);
    setDate(from);
  }
  function navigate(step: number) {
    if (month) {
      setMonth(shown.add({ months: step }).toString().slice(0, 7));
      return;
    }
    openRange([today, firstDay.add({ days: 7 * step }).toString()].sort()[1]);
  }
  const inShownMonth =
    !month ||
    (active
      ? active.startsWith(month)
      : pageDate.slice(0, 7) <= month &&
        firstDay.add({ days: 6 }).toString().slice(0, 7) >= month);
  function pickDay(day: string) {
    if (
      !loading &&
      !error &&
      inPage(day, pageDate) &&
      (!month || coverage(day)?.from === pageDate)
    )
      setDayKey(day);
    else {
      if (error) setAttempt((value) => value + 1);
      const delta = Temporal.PlainDate.from(today).until(
        Temporal.PlainDate.from(day),
      ).days;
      const from =
        coverage(day)?.from ??
        Temporal.PlainDate.from(today)
          .add({ days: 7 * Math.floor(delta / 7) })
          .toString();
      openRange(from, day, !error && !loading);
    }
  }
  const monthPageFresh =
    !month ||
    (pages.current.get(pageDate)?.checked ?? 0) + weekFreshness > Date.now();
  async function exportFile(r: Receipt) {
    if (!demo) {
      const epoch = ++receiptEpoch.current;
      const latest = await api<Receipt>(
        manage
          ? "/manage/status?" + new URLSearchParams({ booking: r.id })
          : receiptPath(),
      );
      if (epoch !== receiptEpoch.current || pendingChange.current) return;
      // The scoped management route deliberately omits identity and booking details after cancellation.
      const cancelled = manage && latest.state === "cancelled" && !latest.id;
      if (!cancelled && latest.id !== r.id)
        throw new ApiError("unauthorized", 401);
      setReceipt(latest);
      setRev(latest.revision);
      csrf.current = latest.csrf;
      r = latest;
    }
    const file = calendarFile(r, lang, Date.now());
    if (!file) return;
    const url = URL.createObjectURL(
      new Blob([file], { type: "text/calendar;charset=utf-8" }),
    );
    const a = document.createElement("a");
    a.href = url;
    a.download = "overlap.ics";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  const demoNotice = t(
    "Synthetic appointments. No calendar events or emails are sent.",
    "Appuntamenti simulati. Nessun evento o email viene inviato.",
  );
  const GuestRegion = preview ? "section" : "main";
  return (
    <div className="guest-page">
      {!preview && (
        <header className="mast">
          <Brand />
          <nav>
            <LocalePicker lang={lang} onChange={setLang} />
            <Theme lang={lang} />
          </nav>
        </header>
      )}
      <GuestRegion
        lang={lang}
        className="guest-shell"
        data-preset={
          preview?.theme.preset ?? presentation?.theme?.preset ?? invite?.theme
        }
        aria-label={
          preview ? t("Invitation preview", "Anteprima invito") : undefined
        }
      >
        <aside className="invite-panel">
          <img src="/mark.svg" alt="" />
          {(demo || previewing) && (
            <span className="eyebrow">
              {preview
                ? t("Invitation preview", "Anteprima invito")
                : t("Interactive demo", "Demo interattiva")}
            </span>
          )}
          <h1>{title}</h1>
          {(demo || copy?.welcome || copy?.description) && (
            <>
              <div className="wide-welcome">
                {copy?.welcome && <p>{copy?.welcome}</p>}
                {copy?.description && copy?.description !== copy?.welcome && (
                  <p>{copy?.description}</p>
                )}
              </div>
              <details className="compact-welcome">
                <summary>
                  {t("Invitation details", "Dettagli dell’invito")}
                </summary>
                {copy?.welcome && <p>{copy?.welcome}</p>}
                {copy?.description && copy?.description !== copy?.welcome && (
                  <p>{copy?.description}</p>
                )}
                {demo && <p>{demoNotice}</p>}
              </details>
            </>
          )}
          <dl>
            <div>
              <dt>{t("Host", "Organizzatore")}</dt>
              <dd>
                {previewHost || presentation?.name || invite?.host || "—"}
              </dd>
            </div>
            <div>
              <dt>{t("Duration", "Durata")}</dt>
              <dd>
                {receipt?.duration ??
                  invite?.duration ??
                  (unsavedPreview ? preview?.duration : undefined) ??
                  "—"}{" "}
                min
              </dd>
            </div>
            <div>
              <dt>{t("Where", "Dove")}</dt>
              <dd>{meetingLabel}</dd>
            </div>
            {physical?.venue && (
              <div>
                <dt>{t("Venue", "Luogo")}</dt>
                <dd
                  style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}
                >
                  {physical.venue}
                </dd>
              </div>
            )}
            {physical?.address && (
              <div>
                <dt>{t("Address", "Indirizzo")}</dt>
                <dd
                  style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}
                >
                  {physical.address}
                </dd>
              </div>
            )}
            {physical?.instructions && (
              <div>
                <dt>{t("Arrival instructions", "Indicazioni per l’arrivo")}</dt>
                <dd
                  style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}
                >
                  {physical.instructions}
                </dd>
              </div>
            )}
          </dl>
          {demo && <p className="small demo-notice">{demoNotice}</p>}
        </aside>
        <section className="guest-work">
          {error && (
            <Notice tone="error">
              {showError()}{" "}
              {error !== "invitation_unavailable" &&
                !(manage && error === "unauthorized" && !fragment.current) && (
                  <button
                    disabled={busy}
                    onClick={() =>
                      pendingChange.current
                        ? void act(recoverChange)
                        : setAttempt((a) => a + 1)
                    }
                  >
                    {t("Retry", "Riprova")}
                  </button>
                )}
            </Notice>
          )}
          {unsavedPreview && meetingPolicy?.allowGuestOverride && meetingChoice}
          {meetingPreview ? (
            <p>{meetingLabel}</p>
          ) : unsavedPreview ? (
            <Notice>
              {t(
                "Save the invitation to see live availability.",
                "Salva l’invito per vedere la disponibilità reale.",
              )}
            </Notice>
          ) : checkingChange ? null : (statusPage || manage || recovering) &&
            !receipt ? (
            error ? null : (
              <p role="status">
                {t("Checking your booking…", "Verifica della prenotazione…")}
              </p>
            )
          ) : !invitationReady && !receipt ? (
            error ? null : (
              <p role="status">
                {t("Loading your invitation…", "Caricamento dell’invito…")}
              </p>
            )
          ) : receipt && !moving ? (
            <>
              {receipt.state === "confirmed" && (
                <svg
                  aria-hidden="true"
                  className={
                    fresh ? "confirmed-mark converge" : "confirmed-mark"
                  }
                  viewBox="0 0 160 110"
                >
                  <defs>
                    <clipPath id="confirmation-lens">
                      <circle cx="56" cy="55" r="44" />
                    </clipPath>
                  </defs>
                  <circle className="disc-host" cx="56" cy="55" r="44" />
                  <circle className="disc-guest" cx="104" cy="55" r="44" />
                  <circle
                    className="disc-lens"
                    cx="104"
                    cy="55"
                    r="44"
                    clipPath="url(#confirmation-lens)"
                  />
                </svg>
              )}
              <h2
                className="receipt-heading"
                data-state={receipt.state}
                aria-live="polite"
                tabIndex={-1}
                ref={outcomeHeading}
              >
                {receipt.state === "confirmed"
                  ? t("Booking confirmed", "Prenotazione confermata")
                  : receipt.state === "cancelled"
                    ? t("Booking cancelled", "Prenotazione annullata")
                    : receipt.state === "needs_review"
                      ? t(
                          "The host is reviewing your booking",
                          "La prenotazione è in verifica con l'organizzatore",
                        )
                      : receipt.state === "pending"
                        ? t("Checking your booking", "Verifica in corso")
                        : t(
                            "Booking unavailable",
                            "Prenotazione non disponibile",
                          )}
              </h2>
              {receipt.start > 0 && (
                <>
                  <p>
                    <strong>{title}</strong>
                    {presentation?.name && " · " + presentation.name}
                  </p>
                  {timeSummary(receipt.start, receipt.duration)}
                </>
              )}
              {receipt.operation && receipt.operation.phase !== "done" && (
                <Notice
                  tone={
                    receipt.operation.phase === "failed" ? "error" : "warning"
                  }
                >
                  {receipt.operation.phase === "failed" &&
                  receipt.operation.kind === "create"
                    ? bookingIssueMessage(receipt.operation.error)
                    : receipt.operation.phase === "failed"
                      ? t(
                          "The requested change did not complete.",
                          "La modifica richiesta non è stata completata.",
                        )
                      : receipt.operation.phase === "review"
                        ? t(
                            "Check the status here for the host’s decision.",
                            "Controlla qui lo stato per conoscere l’esito della verifica.",
                          )
                        : t(
                            "Your request is being checked.",
                            "La richiesta è in verifica.",
                          )}
                </Notice>
              )}
              {(receipt.state === "needs_review" ||
                receipt.operation?.phase === "review") && (
                <button
                  disabled={busy}
                  onClick={() =>
                    void act(async () => {
                      const epoch = ++receiptEpoch.current;
                      const latest = await api<Receipt>(
                        manage ? managePath("status") : receiptPath(),
                      );
                      if (
                        epoch === receiptEpoch.current &&
                        !pendingChange.current
                      )
                        finishChange(latest);
                    })
                  }
                >
                  {t(
                    "Refresh booking status",
                    "Aggiorna lo stato della prenotazione",
                  )}
                </button>
              )}
              {receipt.state === "confirmed" && (
                <>
                  {receipt.meeting?.method === "custom_url" ? (
                    <>
                      {receipt.meeting.url && (
                        <a
                          className="button"
                          rel="noopener noreferrer"
                          href={receipt.meeting.url}
                        >
                          {t("Join meeting", "Partecipa all’incontro")}
                        </a>
                      )}
                      <p>
                        {t(
                          "Overlap schedules the appointment. Access to the meeting depends on the external service.",
                          "Overlap organizza l’appuntamento. L’accesso all’incontro dipende dal servizio esterno.",
                        )}
                      </p>
                    </>
                  ) : selectedMethod !== "google_meet" ? null : receipt.meet ? (
                    <a className="button" rel="noreferrer" href={receipt.meet}>
                      {t("Join Google Meet", "Partecipa con Google Meet")}
                    </a>
                  ) : (
                    <p>
                      {demo
                        ? t(
                            "Meet is simulated in this demo.",
                            "Meet è simulato in questa demo.",
                          )
                        : receipt.conference === "failed"
                          ? t(
                              "Meet needs the host’s attention.",
                              "L’organizzatore deve verificare Meet.",
                            )
                          : t(
                              "The Meet link is pending.",
                              "Il link Meet è in preparazione.",
                            )}
                    </p>
                  )}
                  {canExport(receipt) &&
                    !error &&
                    !busy &&
                    !checkingChange &&
                    !pendingChange.current && (
                      <>
                        <button
                          disabled={busy}
                          onClick={() => void act(() => exportFile(receipt))}
                        >
                          {t(
                            "Add to calendar (.ics)",
                            "Aggiungi al calendario (.ics)",
                          )}
                        </button>
                        <p className="small">
                          {t(
                            "If you receive a Google Calendar invitation, accept it there. Importing this file too may add a duplicate.",
                            "Se ricevi un invito Google Calendar, accettalo lì. Importare anche questo file potrebbe duplicare l’appuntamento.",
                          )}
                        </p>
                      </>
                    )}
                  {receipt.management && !manage && (
                    <div className="actions">
                      <a
                        className="button primary"
                        href={"/manage?lang=" + lang + "#" + receipt.management}
                      >
                        {t("Manage booking", "Gestisci prenotazione")}
                      </a>
                      <button
                        onClick={() =>
                          void navigator.clipboard
                            .writeText(
                              location.origin +
                                "/manage?lang=" +
                                lang +
                                "#" +
                                receipt.management,
                            )
                            .then(() => setCopied(true))
                            .catch(() => setError("copy_unavailable"))
                        }
                      >
                        {copied
                          ? t("Copied", "Copiato")
                          : t("Copy management link", "Copia link di gestione")}
                      </button>
                    </div>
                  )}
                  {(manage || demo) &&
                    (!receipt.operation ||
                      ["done", "failed"].includes(receipt.operation.phase)) && (
                      <div className="actions">
                        <button
                          disabled={busy}
                          onClick={() => {
                            setMonth(null);
                            setDayKey("");
                            setMoving(true);
                            setFindFirst(true);
                            setDate(localDate(Date.now(), tz).toString());
                            setDetails(false);
                            setStart(null);
                            request.current = "";
                          }}
                        >
                          {t("Reschedule", "Sposta")}
                        </button>
                        <button
                          className="destructive"
                          disabled={busy}
                          onClick={() => {
                            setCancel(true);
                            request.current = "";
                          }}
                        >
                          {t("Cancel booking", "Annulla prenotazione")}
                        </button>
                      </div>
                    )}
                </>
              )}
              {cancel && (
                <div className="notice" data-tone="warning">
                  <p>
                    {t(
                      "Cancel this appointment and free the time?",
                      "Vuoi annullare questo appuntamento e liberare l’orario?",
                    )}
                  </p>
                  <button
                    disabled={busy}
                    className="destructive"
                    onClick={() => void act(cancelBooking)}
                  >
                    {t("Confirm cancellation", "Conferma annullamento")}
                  </button>{" "}
                  <button onClick={() => setCancel(false)}>
                    {t("Keep appointment", "Mantieni appuntamento")}
                  </button>
                </div>
              )}
              {demo && (
                <button onClick={reset}>
                  {t("Start again", "Ricomincia")}
                </button>
              )}
            </>
          ) : details && start ? (
            <form
              ref={guestForm}
              noValidate
              onSubmit={(e) => {
                e.preventDefault();
                void act(submit);
              }}
            >
              <button
                type="button"
                onClick={() => {
                  const selectedDay = localDate(start, tz).toString();
                  if (!visible.includes(start)) setFilter("all");
                  if (!inPage(selectedDay, pageDate))
                    openRange(selectedDay, selectedDay);
                  else if (month && !monthPageFresh)
                    openRange(pageDate, selectedDay, true);
                  else setDayKey(selectedDay);
                  if (month) setMonth(selectedDay.slice(0, 7));
                  returnFocus.current = true;
                  setDetails(false);
                }}
              >
                ← {t("Change time", "Cambia orario")}
              </button>
              <h2 ref={detailsHeading} tabIndex={-1}>
                {moving
                  ? t("Confirm new time", "Conferma nuovo orario")
                  : preview
                    ? t("Selected time", "Orario selezionato")
                    : t("Your details", "I tuoi dati")}
              </h2>
              {moving && receipt && (
                <p>
                  <strong>{t("Current time", "Orario attuale")}</strong> ·{" "}
                  {label(receipt.start)} · {clock(receipt.start)} · {tz}
                </p>
              )}
              {moving && <strong>{t("Proposed time", "Nuovo orario")}</strong>}
              {timeSummary(start, receipt?.duration ?? invite?.duration ?? 30)}
              {zoneField}
              {!moving && meetingPolicy?.allowGuestOverride && meetingChoice}
              {!moving && !preview && (
                <>
                  <Field label={t("Name", "Nome")}>
                    <input
                      required
                      maxLength={100}
                      {...fieldAttributes("name")}
                      value={guest.name}
                      autoComplete="name"
                      onChange={(e) => updateField("name", e.target.value)}
                    />
                  </Field>
                  {fieldError("name")}
                  <Field label="Email">
                    <input
                      required
                      type="email"
                      autoComplete="email"
                      maxLength={254}
                      {...fieldAttributes("email")}
                      value={guest.email}
                      onChange={(e) => updateField("email", e.target.value)}
                    />
                  </Field>
                  {fieldError("email")}
                  {invite?.note && (
                    <Field label={t("Optional note", "Nota facoltativa")}>
                      <textarea
                        maxLength={500}
                        {...fieldAttributes("note")}
                        value={guest.note}
                        onChange={(e) => updateField("note", e.target.value)}
                      />
                    </Field>
                  )}
                  {invite?.note && fieldError("note")}
                  <p className="small">
                    {t(
                      "Your host uses your name and email to manage this appointment and send the Google Calendar invitation.",
                      "L’organizzatore usa il nome e l’email per gestire l’appuntamento e inviare l’invito Google Calendar.",
                    )}
                  </p>
                </>
              )}
              {invite?.siteKey && !moving && !preview && (
                <Challenge
                  key={challengeVersion}
                  lang={lang}
                  siteKey={invite.siteKey}
                  onToken={setChallenge}
                />
              )}
              {!preview && (
                <button
                  disabled={
                    busy || Boolean(invite?.siteKey && !challenge && !moving)
                  }
                  className="primary"
                >
                  {moving
                    ? t("Confirm reschedule", "Conferma spostamento")
                    : t("Confirm booking", "Conferma prenotazione")}
                </button>
              )}
            </form>
          ) : (
            <>
              <h2 ref={choicesHeading} tabIndex={-1}>
                {moving
                  ? t("Choose a new time", "Scegli un nuovo orario")
                  : t("Find a time", "Trova un orario")}
              </h2>
              {bookingIssue && !error && (
                <Notice tone="warning">
                  {bookingIssueMessage(bookingIssue)}
                </Notice>
              )}
              {!loading &&
                !error &&
                monthPageFresh &&
                (!month ||
                  (visible[0] &&
                    localDate(visible[0], tz).toString().startsWith(month))) &&
                visible.length > 0 && (
                  <div className="quick-time">
                    <button
                      data-earliest={visible[0]}
                      onClick={() => choose(visible[0])}
                    >
                      {t("Pick earliest time", "Scegli il primo orario")} ·{" "}
                      {label(visible[0])} · {clock(visible[0])}
                    </button>
                  </div>
                )}
              <div className="day-period">
                <span className="period-label" id={fieldPrefix + "period"}>
                  {t("Time of day", "Momento della giornata")}
                </span>
                <div
                  className="period-filter"
                  role="group"
                  aria-labelledby={fieldPrefix + "period"}
                >
                  {[
                    ["all", "All", "Tutti"],
                    ["am", "Morning", "Mattina"],
                    ["pm", "Afternoon", "Pomeriggio"],
                  ].map(([v, en, it]) => (
                    <button
                      key={v}
                      aria-pressed={filter === v}
                      onClick={() => {
                        setDayKey(active ?? "");
                        setFilter(v);
                      }}
                    >
                      {t(en, it)}
                    </button>
                  ))}
                </div>
              </div>
              <div className="week-picker">
                <div className="week-bar">
                  <span className="week-range" aria-live="polite">
                    {month
                      ? fmt(midnight(shown, tz), {
                          month: "long",
                          year: "numeric",
                        })
                      : weekRange}
                  </span>
                  <div className="week-controls">
                    <button
                      className="view-switch"
                      disabled={!pageEnd}
                      aria-pressed={Boolean(month)}
                      onClick={() =>
                        setMonth(
                          month ? null : (active || pageDate).slice(0, 7),
                        )
                      }
                    >
                      {month ? t("Week", "Settimana") : t("Month", "Mese")}
                    </button>
                    <button
                      aria-label={t("Earlier dates", "Date precedenti")}
                      title={t("Earlier dates", "Date precedenti")}
                      aria-disabled={
                        month ? month <= today.slice(0, 7) : earlierDisabled
                      }
                      onClick={() => {
                        if (
                          !(month
                            ? month <= today.slice(0, 7)
                            : earlierDisabled)
                        )
                          navigate(-1);
                      }}
                    >
                      <span aria-hidden="true">‹</span>
                    </button>
                    <button
                      aria-label={t("Later dates", "Date successive")}
                      title={t("Later dates", "Date successive")}
                      aria-disabled={
                        month ? month >= lastDay.slice(0, 7) : laterDisabled
                      }
                      onClick={() => {
                        if (
                          !(month
                            ? month >= lastDay.slice(0, 7)
                            : laterDisabled)
                        )
                          navigate(1);
                      }}
                    >
                      <span aria-hidden="true">›</span>
                    </button>
                  </div>
                </div>
                <GuestDates
                  first={shown}
                  month={Boolean(month)}
                  lang={lang}
                  tz={tz}
                  today={today}
                  until={pageEnd}
                  active={active}
                  count={count}
                  checking={(day) => loading && inPage(day, checkingFrom)}
                  onPick={pickDay}
                  filterLabel={filterLabel}
                />
                {month && (
                  <p className="small">
                    {t(
                      "Counts match the filter. 0: no times. ×: outside the booking window. Choose ? to check a date.",
                      "I numeri indicano gli orari per il filtro. 0: nessuno. ×: fuori intervallo. Scegli ? per verificare una data.",
                    )}
                  </p>
                )}
              </div>
              {start !== null &&
                !details &&
                !loading &&
                (!visible.includes(start) ||
                  active !== localDate(start, tz).toString() ||
                  !inShownMonth ||
                  !monthPageFresh) && (
                  <Notice>
                    {!loading &&
                    !error &&
                    monthPageFresh &&
                    inPage(localDate(start, tz).toString(), pageDate) &&
                    !times.includes(start)
                      ? t(
                          "Your selected time is no longer available.",
                          "L’orario selezionato non è più disponibile.",
                        )
                      : t(
                          "Your selected time is outside this view.",
                          "L’orario selezionato è fuori da questa vista.",
                        )}{" "}
                    <button
                      data-selection-recovery
                      onClick={() => {
                        setStart(null);
                        choicesHeading.current?.focus();
                      }}
                    >
                      {t("Clear selection", "Cancella selezione")}
                    </button>
                  </Notice>
                )}
              {loading ? (
                <Notice>
                  {t("Checking calendars…", "Verifica dei calendari…")}
                </Notice>
              ) : (
                !error && (
                  <>
                    {month && (!inShownMonth || !monthPageFresh) ? (
                      <p>
                        {t(
                          "Choose a date in this month.",
                          "Scegli una data in questo mese.",
                        )}
                      </p>
                    ) : daySlots.length ? (
                      <>
                        <h3
                          className="slot-heading"
                          id={fieldPrefix + "available-times"}
                        >
                          {t("Available times", "Orari disponibili")}
                          <span>{active && label(groups.get(active)![0])}</span>
                        </h3>
                        <div
                          className="slot-grid"
                          role="group"
                          aria-labelledby={fieldPrefix + "available-times"}
                        >
                          {daySlots.map(({ ms, time }) => {
                            const withOffset = clock(ms);
                            return (
                              <button
                                data-slot={ms}
                                aria-label={withOffset}
                                aria-pressed={start === ms}
                                key={ms}
                                onClick={() => choose(ms)}
                              >
                                {timeCounts.get(time)! > 1 ? withOffset : time}
                                {start === ms && (
                                  <small className="slot-selected">
                                    {t("Selected", "Selezionato")}
                                  </small>
                                )}
                              </button>
                            );
                          })}
                        </div>
                      </>
                    ) : (
                      <Notice>
                        {visible.length && active
                          ? t(
                              "No matching times on this date. Choose another date or filter.",
                              "Nessun orario per questa data. Scegli un’altra data o filtro.",
                            )
                          : times.length
                            ? t(
                                "No times match this filter. Select All to see other times.",
                                "Nessun orario corrisponde al filtro. Seleziona Tutti per vedere gli altri orari.",
                              )
                            : hasLaterPage
                              ? t(
                                  "No times available in these seven days. Try later dates.",
                                  "Nessun orario disponibile in questi sette giorni. Prova con le date successive.",
                                )
                              : t(
                                  "No more times are available from this date. Ask the person who shared the invitation about another time.",
                                  "Non ci sono altri orari disponibili da questa data. Chiedi a chi ti ha inviato l’invito di concordare un altro orario.",
                                )}
                        {filter !== "all" && (
                          <button onClick={() => setFilter("all")}>
                            {t("Clear filter", "Rimuovi filtro")}
                          </button>
                        )}
                        {!times.length && hasLaterPage && (
                          <button
                            onClick={() => {
                              setMonth(null);
                              openRange(firstDay.add({ days: 7 }).toString());
                            }}
                          >
                            {t("Next seven days", "Sette giorni successivi")}
                          </button>
                        )}
                      </Notice>
                    )}
                  </>
                )
              )}
              {!month && (
                <p className="small">
                  {t(
                    "Counts match the filter. 0: no times. ×: outside the booking window.",
                    "I numeri indicano gli orari per il filtro. 0: nessuno. ×: fuori intervallo.",
                  )}
                </p>
              )}
              <button
                type="button"
                className="filter-disclosure"
                aria-controls={fieldPrefix + "filters"}
                aria-expanded={showFilters}
                onClick={() => setShowFilters(!showFilters)}
              >
                {t("Date and time zone", "Data e fuso")} ·{" "}
                {zoneLabel(
                  start ??
                    groups.get(active ?? "")?.[0] ??
                    midnight(
                      active ? Temporal.PlainDate.from(active) : shown,
                      tz,
                    ),
                  true,
                )}
              </button>
              <div
                id={fieldPrefix + "filters"}
                className="time-filters"
                data-open={showFilters}
              >
                <div className="controls">
                  {zoneField}
                  <Field label={t("Starting date", "Data iniziale")}>
                    <input
                      type="date"
                      value={loading ? date : pageDate}
                      max={
                        pageEnd
                          ? localDate(pageEnd - 1, tz).toString()
                          : undefined
                      }
                      min={localDate(Date.now(), tz).toString()}
                      onChange={(e) => {
                        if (e.target.value && e.target.validity.valid) {
                          openRange(e.target.value, e.target.value);
                          if (month) setMonth(e.target.value.slice(0, 7));
                        }
                      }}
                    />
                  </Field>
                </div>
              </div>
              {moving && (
                <button onClick={() => setMoving(false)}>
                  {t("Keep original time", "Mantieni l’orario originale")}
                </button>
              )}
            </>
          )}
        </section>
      </GuestRegion>
      {!preview && (
        <footer>
          {!demo && (
            <a href={lang === "it" ? "/it/privacy/" : "/privacy/"}>Privacy</a>
          )}{" "}
          <a href="/" rel="noreferrer">
            {t("Powered by Overlap", "Con Overlap")}
          </a>
        </footer>
      )}
    </div>
  );
}
