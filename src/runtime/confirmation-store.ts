import { emailTemplate } from "../domain/email";
import type { Host, Link, Locale } from "../domain/config";
import type { Store } from "./db";
export function captureConfirmation(
  db: Store,
  id: string,
  host: Host,
  link: Link,
  lang: Locale,
) {
  if (!host.confirmationEmail?.enabled || !link.confirmationEmail?.enabled)
    return;
  const grant = db.one<{ subject: string; email: string; generation: number }>(
    "SELECT subject,email,g.generation FROM gmail_grant g JOIN connections c ON c.provider='google' AND g.subject=c.identity WHERE g.health='verified'",
  );
  db.run(
    "INSERT INTO confirmation_jobs(booking,template,subject,sender,generation,state,due) VALUES(?,?,?,?,?,'prepared',0)",
    id,
    grant
      ? JSON.stringify(
          emailTemplate(host.confirmationEmail, link.confirmationEmail, lang),
        )
      : "",
    grant?.subject ?? "",
    grant?.email ?? "",
    grant?.generation ?? 0,
  );
}
export function deliveryStatus(db: Store, id: string) {
  const job = db.one<{
    state: string;
    reason: string;
    revision: number;
    senderReady: number;
  }>(
    "SELECT j.state,j.reason,j.revision,EXISTS(SELECT 1 FROM gmail_grant g JOIN connections c ON c.identity=g.subject AND c.provider='google' WHERE g.health='verified' AND g.subject=j.subject AND g.email=j.sender) senderReady FROM confirmation_jobs j WHERE j.booking=?",
    id,
  );
  return job
    ? { ...job, senderReady: Boolean(job.senderReady) }
    : { state: "not_scheduled", reason: "", revision: 0, senderReady: false };
}
