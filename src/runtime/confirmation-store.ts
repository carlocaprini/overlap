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
    "SELECT j.state,j.reason,j.revision,EXISTS(SELECT 1 FROM gmail_grant g JOIN connections c ON c.identity=g.subject AND c.provider='google' WHERE g.health='verified' AND g.subject=j.subject AND g.email=j.sender) senderReady FROM confirmation_jobs j WHERE j.kind='confirmation' AND j.booking=?",
    id,
  );
  return job
    ? { ...job, senderReady: Boolean(job.senderReady) }
    : { state: "not_scheduled", reason: "", revision: 0, senderReady: false };
}

// An in-flight attempt can still succeed. Keep its completion fence and mark
// only its right to retry. Prepared and queued jobs can be suppressed now.
export function stopConfirmations(db: Store, reason: string, link?: string) {
  const filter = link
    ? " AND booking IN (SELECT id FROM bookings WHERE link=?)"
    : "";
  db.run(
    "UPDATE confirmation_jobs SET reason=?,state=CASE WHEN state='sending' THEN state ELSE 'suppressed' END,revision=revision+CASE WHEN state='sending' THEN 0 ELSE 1 END WHERE kind='confirmation' AND state IN ('prepared','queued','sending')" +
      filter,
    reason,
    ...(link ? [link] : []),
  );
}
export function wakeConfirmation(db: Store, id: string) {
  db.run(
    "UPDATE confirmation_jobs SET reason='',due=0,revision=revision+1 WHERE kind='confirmation' AND booking=? AND state='queued' AND reason='operation_pending'",
    id,
  );
}
export function actionableConfirmations(db: Store) {
  return db.one<{ count: number }>(
    `SELECT count(*) count FROM confirmation_jobs j JOIN bookings b ON b.id=j.booking
    JOIN config f ON json_extract(f.body,'$.host.confirmationEmail.enabled')=1
    JOIN json_each(f.body,'$.links') l ON json_extract(l.value,'$.id')=b.link
    LEFT JOIN gmail_grant g ON g.subject=(SELECT identity FROM connections WHERE provider='google')
    WHERE j.kind='confirmation' AND b.state='confirmed' AND b.start+b.duration*60000>? AND b.salt<>'' AND b.manage<>'' AND b.guest<>'{}'
    AND json_extract(l.value,'$.config.confirmationEmail.enabled')=1
    AND NOT EXISTS(SELECT 1 FROM ops o WHERE o.booking=b.id AND o.phase NOT IN ('done','failed'))
    AND ( (j.reason='setup_required' AND coalesce(g.health,'disconnected')<>'verified') OR
      (j.template<>'' AND j.state IN ('uncertain','failed','suppressed') AND
        (g.subject=j.subject AND g.email=j.sender OR g.subject IS NULL)))`,
    Date.now(),
  )!.count;
}
