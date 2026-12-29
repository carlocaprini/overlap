import { TemplateEditor } from "./notifications";
import type { HostEmail } from "../domain/email";
import { useEffect, useRef, useState } from "react";
import {
  defaultLink,
  linkSchema,
  invitationPath,
  renderEventTitle,
  translate,
  type Link,
  type Locale,
} from "../domain/config";
import { Guest } from "./guest";
import { ApiError, Field } from "./common";
import { Policy } from "./policy";
const schedulingLabels = {
  duration: "Meeting length (min)",
  step: "Start interval (min)",
  notice: "Minimum notice (min)",
  horizon: "Booking horizon (days)",
  before: "Buffer before (min)",
  after: "Buffer after (min)",
} as const;
type SchedulingKey = keyof typeof schedulingLabels;
const schedulingKeys = Object.keys(schedulingLabels) as SchedulingKey[];
export interface Saved {
  id: string;
  config: Link;
  key: string;
}
export type Command = (
  tool: string,
  body: Record<string, unknown>,
) => Promise<void>;
function CardPreview({
  link,
  lang,
  host,
}: {
  link: Link;
  lang: Locale;
  host: string;
}) {
  const [url, set] = useState("/project.png");
  useEffect(() => {
    let live = true,
      blob = "";
    if (link.preview) {
      void import("../brand/card").then(({ linkCard }) => {
        if (!live) return;
        blob = URL.createObjectURL(
          new Blob([linkCard(link, lang, host)], { type: "image/png" }),
        );
        set(blob);
      });
    } else set("/project.png");
    return () => {
      live = false;
      if (blob) URL.revokeObjectURL(blob);
    };
  }, [link, lang, host]);
  const t = translate(link, lang);
  return (
    <figure className="social">
      <img alt={link.preview ? t.imageAlt || t.title : "Overlap"} src={url} />
      <figcaption>
        <strong>{link.preview ? t.socialTitle || t.title : "Overlap"}</strong>
        <p>{link.preview ? t.socialDescription || t.description : ""}</p>
      </figcaption>
    </figure>
  );
}
export function Links({
  links,
  host,
  command,
  revision,
  defaultLocale,
  email,
  mailReady,
  zone,
  onDirtyChange,
}: {
  links: Saved[];
  host: string;
  command: Command;
  revision: number;
  defaultLocale: Locale;
  email?: HostEmail;
  mailReady?: boolean;
  zone: string;
  onDirtyChange: (dirty: boolean) => void;
}) {
  const [edit, setEdit] = useState<string | null>(null),
    [draft, set] = useState<Link>(defaultLink),
    [lang, setLang] = useState<Locale>("en"),
    [preview, setPreview] = useState<false | "availability" | "meeting">(false),
    [narrow, setNarrow] = useState(false),
    [mode, setMode] = useState("light"),
    [tab, setTab] = useState("Invitation"),
    [shareLang, setShareLang] = useState<Record<string, Locale>>({}),
    [copyResult, setCopyResult] = useState({ id: "", message: "" });
  const initialDraft = useRef("");
  const dirty = edit !== null && JSON.stringify(draft) !== initialDraft.current;
  useEffect(() => {
    onDirtyChange(dirty);
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty, onDirtyChange]);
  const [baseRevision, setBaseRevision] = useState(revision);
  const [problems, setProblems] = useState<{ path: string; reason: string }[]>(
    [],
  );
  const problemSummary = useRef<HTMLDivElement>(null);
  const focusSummary = useRef(false);
  useEffect(() => {
    if (focusSummary.current && problems.length) {
      focusSummary.current = false;
      problemSummary.current?.focus();
    }
  }, [problems]);
  function showProblems(issues: { path: string; reason: string }[]) {
    const path = issues[0]?.path ?? "";
    if (schedulingKeys.some((k) => k === path) || path.startsWith("schedule."))
      setTab("Scheduling");
    else {
      setTab(
        /social|image|shareLocale|preview/.test(path)
          ? "Sharing"
          : "Invitation",
      );
      const locale = path.split(".")[1];
      if (locale === "en" || locale === "it") setLang(locale);
    }
    focusSummary.current = true;
    setProblems(issues);
  }
  function problemText(issue: { path: string; reason: string }) {
    const key = schedulingKeys.find((k) => k === issue.path);
    if (key) {
      const field = linkSchema.shape[key];
      return (
        schedulingLabels[key] +
        " must be a whole number between " +
        field.minValue +
        " and " +
        field.maxValue +
        "."
      );
    }
    return issue.path ? issue.path + " — " + issue.reason : issue.reason;
  }
  const save = async () => {
    const parsed = linkSchema.safeParse(draft);
    if (!parsed.success) {
      showProblems(
        parsed.error.issues.map((issue) => ({
          path: issue.path.map(String).join("."),
          reason: issue.message,
        })),
      );
      return;
    }
    try {
      if (edit === "new")
        await command("create_booking_link", {
          revision: baseRevision,
          config: draft,
        });
      else
        await command("update_booking_link", {
          revision: baseRevision,
          id: edit,
          patch: draft,
          acknowledgeMeetingTransition:
            JSON.parse(initialDraft.current).meeting?.method === "in_person" &&
            draft.meeting.method !== "in_person",
        });
    } catch (error) {
      if (
        error instanceof ApiError &&
        error.code === "invalid_input" &&
        error.fields.length
      ) {
        showProblems(
          error.fields.map((path) => ({
            path: path.replace(/^(config|patch)\./, ""),
            reason: "Check this value.",
          })),
        );
        return;
      }
      throw error;
    }
    setProblems([]);
    setEdit(null);
  };
  if (edit === null)
    return (
      <section>
        <div className="section-title">
          <h2>Booking links</h2>
          <button
            className="primary"
            onClick={() => {
              const next = { ...defaultLink(), shareLocale: defaultLocale };
              initialDraft.current = JSON.stringify(next);
              set(next);
              setTab("Invitation");
              setPreview(false);
              setBaseRevision(revision);
              setEdit("new");
            }}
          >
            Create link
          </button>
        </div>
        {links.length === 0 && (
          <p>
            No invitations yet. Create a link to set its hours and guest
            presentation.
          </p>
        )}
        {links.map((l) => (
          <article className="row-card" key={l.id}>
            <h3>{translate(l.config, "en").title}</h3>
            <p>
              {l.config.duration} minutes ·{" "}
              {l.config.enabled ? "Enabled" : "Disabled"}
            </p>
            <Field label="Share language">
              <select
                value={shareLang[l.id] || l.config.shareLocale}
                onChange={(e) => {
                  setShareLang({
                    ...shareLang,
                    [l.id]: e.target.value as Locale,
                  });
                  setCopyResult({ id: "", message: "" });
                }}
              >
                <option value="en">English</option>
                <option value="it">Italiano</option>
              </select>
            </Field>
            <div className="actions">
              <button
                onClick={() => {
                  initialDraft.current = JSON.stringify(l.config);
                  set(structuredClone(l.config));
                  setTab("Invitation");
                  setBaseRevision(revision);
                  setEdit(l.id);
                  setPreview(false);
                }}
              >
                Edit
              </button>
              <button
                onClick={() =>
                  void command("duplicate_booking_link", { id: l.id })
                }
              >
                Duplicate
              </button>
              <button
                onClick={() =>
                  void command("set_booking_link_status", {
                    id: l.id,
                    enabled: !l.config.enabled,
                  })
                }
              >
                {l.config.enabled ? "Disable" : "Enable"}
              </button>
              <a
                href={invitationPath(
                  l.key,
                  l.config.slug,
                  shareLang[l.id] || l.config.shareLocale,
                )}
              >
                Open invitation
              </a>
              <button
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(
                      location.origin +
                        invitationPath(
                          l.key,
                          l.config.slug,
                          shareLang[l.id] || l.config.shareLocale,
                        ),
                    );
                    setCopyResult({ id: l.id, message: "URL copied." });
                  } catch {
                    setCopyResult({
                      id: l.id,
                      message:
                        "Copy the Open invitation link using your browser.",
                    });
                  }
                }}
              >
                Copy URL
              </button>
            </div>
            {copyResult.id === l.id && (
              <p role="status">{copyResult.message}</p>
            )}
          </article>
        ))}
      </section>
    );
  return (
    <section>
      <div className="section-title">
        <div>
          <h2>{edit === "new" ? "Create invitation" : "Edit invitation"}</h2>
          {dirty && <small>Unsaved changes</small>}
        </div>
        <button
          onClick={() => {
            if (dirty && !confirm("Discard your unsaved invitation changes?"))
              return;
            setProblems([]);
            setEdit(null);
          }}
        >
          Discard draft
        </button>
      </div>
      <div className="segments">
        {["Invitation", "Sharing", "Scheduling"].map((v) => (
          <button aria-pressed={tab === v} key={v} onClick={() => setTab(v)}>
            {v}
          </button>
        ))}
      </div>
      {baseRevision !== revision && (
        <p className="notice" data-tone="warning" role="alert">
          This draft is based on an older revision. Discard it and reopen the
          saved link before editing.
        </p>
      )}
      {problems.length > 0 && (
        <div
          className="notice"
          data-tone="error"
          role="alert"
          tabIndex={-1}
          ref={problemSummary}
        >
          <strong>Check the invitation settings</strong>
          <ul>
            {problems.map((issue, i) => (
              <li key={i} id={"link-problem-" + i}>
                {problemText(issue)}
              </li>
            ))}
          </ul>
        </div>
      )}
      <form
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void save().catch(() => {});
        }}
      >
        {tab !== "Scheduling" && (
          <Field label="Content language">
            <select
              value={lang}
              onChange={(e) => setLang(e.target.value as Locale)}
            >
              <option value="en">English</option>
              <option value="it">Italiano</option>
            </select>
          </Field>
        )}
        {tab === "Invitation" && (
          <>
            <label>
              <input
                type="checkbox"
                checked={draft.enabled}
                onChange={(e) => set({ ...draft, enabled: e.target.checked })}
              />{" "}
              Enable new bookings
            </label>
            <TemplateEditor
              value={draft.confirmationEmail ?? { enabled: false }}
              change={(v) => set({ ...draft, confirmationEmail: v })}
              global={email}
              perLink
              lang={lang}
            />
            {draft.confirmationEmail?.enabled &&
              (!email?.enabled || !mailReady) && (
                <p>
                  Enable confirmation emails and authorize Gmail in
                  Notifications to send from this link.
                </p>
              )}
            <fieldset>
              <legend>Meeting location</legend>
              <Field label="Default meeting method">
                <select
                  value={draft.meeting.method}
                  onChange={(e) => {
                    const allowGuestOverride =
                      draft.meeting.method === "in_person"
                        ? false
                        : draft.meeting.allowGuestOverride;
                    set({
                      ...draft,
                      meeting:
                        e.target.value === "in_person"
                          ? {
                              method: "in_person",
                              address: "",
                              venue: undefined,
                              instructions: undefined,
                            }
                          : e.target.value === "custom_url"
                            ? {
                                method: "custom_url",
                                url: "",
                                allowGuestOverride,
                              }
                            : { method: "google_meet", allowGuestOverride },
                    });
                  }}
                >
                  <option value="google_meet">
                    Automatically generate Google Meet
                  </option>
                  <option value="custom_url">Custom meeting URL</option>
                  <option value="in_person">In person</option>
                </select>
              </Field>
              {draft.meeting.method === "custom_url" && (
                <Field label="Custom meeting URL">
                  <input
                    type="url"
                    required
                    value={draft.meeting.url}
                    onChange={(e) =>
                      set({
                        ...draft,
                        meeting: {
                          method: "custom_url",
                          allowGuestOverride:
                            draft.meeting.method === "custom_url" &&
                            draft.meeting.allowGuestOverride,
                          url: e.target.value,
                        },
                      })
                    }
                  />
                </Field>
              )}
              {draft.meeting.method === "in_person" && (
                <>
                  <p>
                    The venue, address and arrival instructions are visible to
                    anyone who opens this booking link. Do not include secrets
                    or access codes.
                  </p>
                  <Field label="Venue">
                    <input
                      value={draft.meeting.venue ?? ""}
                      onChange={(e) =>
                        set({
                          ...draft,
                          meeting: {
                            ...draft.meeting,
                            venue: e.target.value,
                          } as Link["meeting"],
                        })
                      }
                    />
                  </Field>
                  <Field label="Address">
                    <input
                      required
                      value={draft.meeting.address}
                      onChange={(e) =>
                        set({
                          ...draft,
                          meeting: {
                            ...draft.meeting,
                            address: e.target.value,
                          } as Link["meeting"],
                        })
                      }
                    />
                  </Field>
                  <Field label="Arrival instructions">
                    <textarea
                      value={draft.meeting.instructions ?? ""}
                      onChange={(e) =>
                        set({
                          ...draft,
                          meeting: {
                            ...draft.meeting,
                            instructions: e.target.value,
                          } as Link["meeting"],
                        })
                      }
                    />
                  </Field>
                </>
              )}
              {draft.meeting.method !== "in_person" && (
                <label>
                  <input
                    type="checkbox"
                    checked={draft.meeting.allowGuestOverride}
                    onChange={(e) => {
                      if (draft.meeting.method === "in_person") return;
                      set({
                        ...draft,
                        meeting: {
                          ...draft.meeting,
                          allowGuestOverride: e.target.checked,
                        },
                      });
                    }}
                  />{" "}
                  Allow guests to provide their own meeting link
                </label>
              )}
              <button
                type="button"
                onClick={() =>
                  setPreview(preview === "meeting" ? false : "meeting")
                }
              >
                {preview === "meeting"
                  ? "Close meeting preview"
                  : "Preview meeting choices"}
              </button>
            </fieldset>
            {(["title", "description", "welcome"] as const).map((k) => (
              <Field
                label={
                  {
                    title: "Invitation title",
                    description: "Description",
                    welcome: "Welcome message",
                  }[k]
                }
                key={k}
              >
                <textarea
                  rows={k === "title" ? 1 : 2}
                  maxLength={{ title: 100, description: 400, welcome: 800 }[k]}
                  value={draft.text[lang][k]}
                  onChange={(e) =>
                    set({
                      ...draft,
                      text: {
                        ...draft.text,
                        [lang]: { ...draft.text[lang], [k]: e.target.value },
                      },
                    })
                  }
                />
              </Field>
            ))}
            <Field label="Calendar event title">
              <input
                value={draft.eventTitle?.[lang] ?? ""}
                onChange={(e) => {
                  const titles = {
                    en: "",
                    it: "",
                    ...draft.eventTitle,
                    [lang]: e.target.value,
                  };
                  set({ ...draft, eventTitle: titles });
                }}
              />
            </Field>
            <p>
              Optional. Use {"{{host.name}}"} and {"{{guest.name}}"} for
              participant names. An empty language uses the other language, then
              the invitation title.
            </p>
            <p>
              Preview:{" "}
              {draft.eventTitle?.[lang] ||
              draft.eventTitle?.[lang === "en" ? "it" : "en"]
                ? renderEventTitle(
                    draft.eventTitle?.[lang] ||
                      draft.eventTitle?.[lang === "en" ? "it" : "en"] ||
                      "",
                    "Sample Host",
                    "Sample Guest",
                  )
                : translate(draft, lang).title}
            </p>
            <div className="controls">
              <Field label="Optional URL label">
                <input
                  value={draft.slug ?? ""}
                  onChange={(e) =>
                    set({ ...draft, slug: e.target.value || null })
                  }
                />
              </Field>
              <Field label="Theme">
                <select
                  value={draft.theme.preset}
                  onChange={(e) =>
                    set({
                      ...draft,
                      theme: {
                        version: 1,
                        preset: e.target.value as Link["theme"]["preset"],
                      },
                    })
                  }
                >
                  {["indigo", "apricot", "plum", "raspberry"].map((s) => (
                    <option key={s}>{s}</option>
                  ))}
                </select>
              </Field>
            </div>
            <label>
              <input
                type="checkbox"
                checked={draft.note}
                onChange={(e) => set({ ...draft, note: e.target.checked })}
              />{" "}
              Allow an optional guest note
            </label>
          </>
        )}
        {tab === "Sharing" && (
          <>
            <p>Anyone with the URL can view and cache its preview.</p>
            <label>
              <input
                type="checkbox"
                checked={draft.preview}
                onChange={(e) => set({ ...draft, preview: e.target.checked })}
              />{" "}
              Show personalized social preview
            </label>
            <Field label="Default share language">
              <select
                value={draft.shareLocale}
                onChange={(e) =>
                  set({ ...draft, shareLocale: e.target.value as Locale })
                }
              >
                <option value="en">English</option>
                <option value="it">Italiano</option>
              </select>
            </Field>
            {(["socialTitle", "socialDescription", "imageAlt"] as const).map(
              (k) => (
                <Field
                  key={k}
                  label={
                    {
                      socialTitle: "Share title",
                      socialDescription: "Share description",
                      imageAlt: "Image description",
                    }[k]
                  }
                >
                  <input
                    value={draft.text[lang][k]}
                    onChange={(e) =>
                      set({
                        ...draft,
                        text: {
                          ...draft.text,
                          [lang]: { ...draft.text[lang], [k]: e.target.value },
                        },
                      })
                    }
                  />
                </Field>
              ),
            )}
            <Field label="Card artwork">
              <select
                value={draft.text[lang].image ?? ""}
                onChange={(e) =>
                  set({
                    ...draft,
                    text: {
                      ...draft.text,
                      [lang]: {
                        ...draft.text[lang],
                        image: (e.target.value || null) as
                          "intersection" | "horizon" | null,
                      },
                    },
                  })
                }
              >
                <option value="">Default</option>
                <option value="intersection">Intersection</option>
                <option value="horizon">Horizon</option>
              </select>
            </Field>
            <CardPreview link={draft} lang={lang} host={host} />
          </>
        )}
        {tab === "Scheduling" && (
          <>
            <div className="segments" aria-label="Meeting length presets">
              {[15, 30, 45, 60].map((minutes) => (
                <button
                  type="button"
                  key={minutes}
                  aria-pressed={draft.duration === minutes}
                  onClick={() => set({ ...draft, duration: minutes })}
                >
                  {minutes} min
                </button>
              ))}
            </div>
            <div className="controls">
              {schedulingKeys.map((k) => {
                const field = linkSchema.shape[k],
                  problemIndex = problems.findIndex((p) => p.path === k);
                return (
                  <Field key={k} label={schedulingLabels[k]}>
                    <input
                      required
                      type="number"
                      step={1}
                      min={field.minValue ?? undefined}
                      max={field.maxValue ?? undefined}
                      value={Number.isFinite(draft[k]) ? draft[k] : ""}
                      aria-invalid={problemIndex >= 0 || undefined}
                      aria-describedby={
                        problemIndex >= 0
                          ? "link-problem-" + problemIndex
                          : undefined
                      }
                      onChange={(e) => {
                        set({ ...draft, [k]: e.target.valueAsNumber });
                        setProblems((current) =>
                          current.filter((issue) => issue.path !== k),
                        );
                      }}
                    />
                  </Field>
                );
              })}
            </div>
            <Policy
              zone={zone}
              invalidPaths={problems
                .filter((p) => p.path.startsWith("schedule."))
                .map((p) => p.path.slice(9))}
              value={draft.schedule}
              set={(schedule) => set({ ...draft, schedule })}
            />
          </>
        )}
        <div className="actions">
          <button className="primary" disabled={baseRevision !== revision}>
            Save invitation
          </button>
          <button
            type="button"
            onClick={() =>
              setPreview(preview === "availability" ? false : "availability")
            }
          >
            {preview === "availability"
              ? "Close guest preview"
              : "Preview guest experience"}
          </button>
        </div>
      </form>
      {preview && (
        <div className="preview" data-mode={mode}>
          <div className="actions">
            <button onClick={() => setLang(lang === "en" ? "it" : "en")}>
              {lang === "en" ? "Italiano" : "English"}
            </button>
            <button
              onClick={() => setMode(mode === "light" ? "dark" : "light")}
            >
              {mode === "light" ? "Dark preview" : "Light preview"}
            </button>
            <button onClick={() => setNarrow(!narrow)}>
              {narrow ? "Wide preview" : "Mobile preview"}
            </button>
          </div>
          {preview === "availability" && edit !== "new" && (
            <p>
              Availability uses the saved invitation and calendars.{" "}
              {dirty &&
                "Unsaved edits to text, styling and meeting settings appear in this preview. "}
              Selecting a time does not create a booking.
            </p>
          )}
          <div
            className="preview-viewport"
            style={{ maxWidth: narrow ? 390 : undefined }}
          >
            {linkSchema.safeParse(draft).success ? (
              <Guest
                key={edit + preview}
                meetingPreview={preview === "meeting"}
                preview={draft}
                previewKey={
                  preview === "availability"
                    ? links.find((link) => link.id === edit)?.key
                    : undefined
                }
                previewLang={lang}
                previewHost={host}
              />
            ) : (
              <p role="status">
                Check the invitation fields to preview this draft.
              </p>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
