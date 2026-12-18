import { useRef, useState } from "react";
import type { Locale } from "../domain/config";
import {
  emailTemplate,
  hostEmail,
  sampleEmail,
  variables,
  type HostEmail,
} from "../domain/email";
import type { State } from "./admin";
import { Field } from "./common";

export function TemplateEditor({
  value,
  change,
  global,
  perLink,
  lang,
}: {
  value: HostEmail;
  change: (v: HostEmail) => void;
  global?: HostEmail;
  perLink: boolean;
  lang: Locale;
}) {
  const [join, setJoin] = useState(false);
  const template = emailTemplate(
    perLink ? global : value,
    perLink ? value : undefined,
    lang,
  );
  const schema = hostEmail.safeParse(value);
  let preview, error;
  try {
    if (schema.success) preview = sampleEmail(template, lang, join);
    else
      error = schema.error.issues
        .map((i) => i.path.join(".") + " — " + i.message)
        .join(" ");
  } catch {
    error = "The rendered confirmation exceeds the message or header limits.";
  }
  const fields = perLink
    ? (["subject", "body"] as const)
    : (["subject", "body", "signatures"] as const);
  return (
    <fieldset>
      <legend>
        {perLink ? "Confirmation email" : "Confirmation template"}
      </legend>
      <label>
        <input
          type="checkbox"
          checked={value.enabled}
          onChange={(e) => change({ ...value, enabled: e.target.checked })}
        />{" "}
        {perLink
          ? "Send a confirmation email for this link"
          : "Enable confirmation emails"}
      </label>
      {!perLink && (
        <>
          <Field label="Sender display name">
            <input
              maxLength={160}
              value={value.senderName ?? ""}
              onChange={(e) => change({ ...value, senderName: e.target.value })}
              placeholder="Host profile name"
            />
          </Field>
          <Field label="Shared signature">
            <textarea
              maxLength={3000}
              value={value.signature ?? ""}
              onChange={(e) => change({ ...value, signature: e.target.value })}
            />
          </Field>
        </>
      )}
      <p>
        Use *emphasis*, **strong emphasis** or [label](https://example.org).
        Available placeholders:{" "}
        {variables.map((v) => "{{" + v + "}}").join(", ")}.
      </p>
      {fields.map((field) => {
        const local = value[field]?.[lang],
          inherit = local === undefined;
        const name = {
          subject: "Subject",
          body: "Personal message",
          signatures: "Signature",
        }[field];
        function set(text: string | undefined) {
          const updated = { ...value[field] };
          if (text === undefined) delete updated[lang];
          else updated[lang] = text;
          change({ ...value, [field]: updated });
        }
        return (
          <div key={field}>
            <label>
              <input
                type="checkbox"
                checked={!inherit}
                onChange={(e) =>
                  set(
                    e.target.checked
                      ? template[field === "signatures" ? "signature" : field]
                      : undefined,
                  )
                }
              />{" "}
              Customize {name.toLowerCase()} ({lang.toUpperCase()})
            </label>
            {!inherit && (
              <Field label={name}>
                {field === "subject" ? (
                  <input
                    maxLength={160}
                    value={local}
                    onChange={(e) => set(e.target.value)}
                  />
                ) : (
                  <textarea
                    maxLength={3000}
                    value={local}
                    onChange={(e) => set(e.target.value)}
                  />
                )}
              </Field>
            )}
          </div>
        );
      })}
      {error && <p role="alert">{error}</p>}
      <details>
        <summary>Preview confirmation ({lang.toUpperCase()})</summary>
        <label>
          <input
            type="checkbox"
            checked={join}
            onChange={(e) => setJoin(e.target.checked)}
          />{" "}
          Include a sample meeting link
        </label>
        {preview && (
          <article lang={lang}>
            <h4>{preview.subject}</h4>
            <p lang="en">
              Links in this preview are examples. Activating them keeps the
              editor open.
            </p>
            <div
              onClick={(event) => {
                if (
                  event.target instanceof Element &&
                  event.target.closest("a")
                )
                  event.preventDefault();
              }}
              dangerouslySetInnerHTML={{ __html: preview.html }}
            />
            <details>
              <summary lang="en">Plain text</summary>
              <p style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
                {preview.text}
              </p>
            </details>
          </article>
        )}
      </details>
    </fieldset>
  );
}
export function EmailSettings({
  state,
  allowAuthorization,
  draft,
  setDraft,
  save,
  discard,
  post,
}: {
  state: State;
  allowAuthorization: () => boolean;
  draft: HostEmail;
  setDraft: (v: HostEmail) => void;
  save: () => Promise<void>;
  discard: () => void;
  post: (path: string, data: unknown) => Promise<unknown>;
}) {
  const dirty =
    JSON.stringify(draft) !==
    JSON.stringify(state.host.confirmationEmail ?? { enabled: false });
  const [lang, setLang] = useState<Locale>("en");
  const [test, setTest] = useState("");
  const pendingTest = useRef<{ key: string; request: string } | undefined>(
    undefined,
  );
  const mail = state.mail;
  const hasGoogle = state.health.some((p) => p.provider === "google");
  return (
    <section>
      <h2>Notifications</h2>
      <h3>Gmail connection</h3>
      <p>
        {mail.address ?? "No verified sender"} ·{" "}
        {mail.health.replaceAll("_", " ")}. Confirmations requiring attention:{" "}
        {mail.actionable}.
      </p>
      <p>
        Overlap requests your verified email address and permission to send
        booking confirmations from the Google account connected to Calendar.
      </p>
      <button
        disabled={dirty || state.synthetic || !hasGoogle}
        onClick={() =>
          allowAuthorization() &&
          void post("/email/connect", { revision: state.revision })
            .then((r) => location.assign((r as { url: string }).url))
            .catch(() => {})
        }
      >
        {mail.address ? "Reconnect Gmail" : "Authorize Gmail"}
      </button>
      {mail.address && (
        <button
          onClick={() =>
            void post("/email/disconnect", { revision: state.revision }).catch(
              () => {},
            )
          }
        >
          Disconnect Gmail
        </button>
      )}
      <Field label="Template language">
        <select
          value={lang}
          onChange={(e) => setLang(e.target.value as Locale)}
        >
          <option value="en">English</option>
          <option value="it">Italiano</option>
        </select>
      </Field>
      <TemplateEditor
        value={draft}
        change={setDraft}
        perLink={false}
        lang={lang}
      />
      <button
        disabled={!hostEmail.safeParse(draft).success}
        onClick={() => void save().catch(() => {})}
      >
        Save email settings
      </button>
      {dirty && (
        <>
          <button onClick={discard}>Discard email edits</button>
          <p>Save or discard your email edits before authorizing Gmail.</p>
        </>
      )}
      {state.synthetic ? (
        <p>
          This demo supports email previews. Gmail authorization is disabled.
        </p>
      ) : !hasGoogle ? (
        <p>
          Connect Google Calendar in Calendars, then return here to authorize
          Gmail.
        </p>
      ) : (
        draft.enabled &&
        mail.health !== "verified" && (
          <p>
            Authorize Gmail to send confirmations. Guests can continue booking.
          </p>
        )
      )}
      <button
        disabled={mail.health !== "verified" || dirty}
        onClick={() => {
          setTest("");
          const key = lang + ":" + state.revision;
          if (pendingTest.current?.key !== key)
            pendingTest.current = { key, request: crypto.randomUUID() };
          void post("/email/test", {
            lang,
            revision: state.revision,
            request: pendingTest.current.request,
          })
            .then((r) => {
              const outcome = (r as { state: string }).state;
              if (outcome !== "sending") pendingTest.current = undefined;
              setTest("Test email: " + outcome.replaceAll("_", " "));
            })
            .catch(() =>
              setTest(
                "The test result is unavailable. Retry to check the same request.",
              ),
            );
        }}
      >
        Send test email to verified owner
      </button>
      <p role="status">{test}</p>
    </section>
  );
}
