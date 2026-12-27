import { emptyInstallation, quarantineRow } from "./archive";
import { z } from "zod";
import { fileSchema } from "../domain/config";
import type { Store } from "./db";
import type { Settings } from "./connections";
import { check, seal, unseal } from "./security";
export async function backupOperation(
  db: Store,
  env: Settings,
  path: string,
  v: unknown,
  validate: () => void,
) {
  const tables = [
    "config",
    "shares",
    "destinations",
    "bookings",
    "holds",
    "ops",
    "conference",
    "requests",
    "audit",
    "stat_windows",
    "stat_days",
    "focus_blocks",
    "focus_holds",
    "focus_ops",
    "focus_intents",
  ] as const;
  if (path === "/admin/backup") {
    const snapshot = Object.fromEntries(
      tables.map((t) => [t, db.rows("SELECT * FROM " + t + " LIMIT 10001")]),
    );
    check(
      Object.values(snapshot).every((rows) => rows.length <= 10000),
      "backup_limit",
      413,
    );
    const data = {
      version: 2,
      origin: env.PUBLIC_ORIGIN,
      at: Date.now(),
      snapshot,
    };
    check(
      new TextEncoder().encode(JSON.stringify(data)).length <= 3 * 1024 * 1024,
      "backup_limit",
      413,
    );
    return {
      envelope: await seal(env.CREDENTIAL_KEY, "overlap-backup-v2", data),
    };
  }
  const input = z
    .strictObject({
      envelope: z.string().max(5 * 1024 * 1024),
      confirmIsolation: z.literal(true),
    })
    .parse(v);
  type Backup = {
    version: number;
    origin: string;
    at: number;
    snapshot: Record<string, Record<string, number | string | null>[]>;
  };
  let backup: Backup;
  try {
    backup = await unseal<Backup>(
      env.CREDENTIAL_KEY,
      "overlap-backup-v2",
      input.envelope,
    );
    check(backup.version === 2, "unsupported_backup");
  } catch {
    backup = await unseal<Backup>(
      env.CREDENTIAL_KEY,
      "overlap-backup-v1",
      input.envelope,
    );
    check(backup.version === 1, "unsupported_backup");
  }
  validate();
  // Import into a new installation for investigation only. Never reactivate historical grants or capabilities.
  db.tx(() => {
    emptyInstallation(db);
    const file = fileSchema.parse(
      JSON.parse(String(backup.snapshot.config[0].body)),
    );
    file.host.paused = true;
    file.host.focus.enabled = false;
    file.host.focus.destination = null;
    file.host.calendars = { destination: null, google: [], icloud: [] };
    for (const row of file.links) row.config.enabled = false;
    db.save(file, 1, "owner", "restore");
    for (const t of [
      "destinations",
      "bookings",
      "holds",
      "ops",
      "conference",
      "requests",
      "audit",
      "stat_windows",
      "stat_days",
      "focus_blocks",
      "focus_holds",
      "focus_ops",
      "focus_intents",
    ] as const) {
      if (t === "audit" && backup.snapshot.audit) db.run("DELETE FROM audit");
      const cols = db
        .rows<{ name: string }>("PRAGMA table_info(" + t + ")")
        .map((c) => c.name);
      for (const row of backup.snapshot[t] ?? []) {
        quarantineRow(t, row);
        db.run(
          "INSERT INTO " +
            t +
            "(" +
            cols.join(",") +
            ") VALUES(" +
            cols.map(() => "?").join(",") +
            ")",
          ...cols.map((c) => row[c]),
        );
      }
    }
    db.run(
      "UPDATE focus_blocks SET state='needs_review' WHERE id IN (SELECT block FROM focus_ops WHERE phase='review')",
    );
    if (backup.snapshot.audit)
      db.audit(
        "owner",
        "restore",
        "configuration",
        "success",
        String(db.config().revision),
      );
    db.closeMeasurement(backup.at);
    db.pruneDestinations();
    db.run("DELETE FROM grants");
    db.run("UPDATE tokens SET revoked=1");
    db.run("DELETE FROM sessions WHERE kind<>'owner'");
    db.run("CREATE TABLE restore_quarantine(created INTEGER NOT NULL)");
    db.run("INSERT INTO restore_quarantine VALUES(?)", Date.now());
  });
  return { quarantined: true };
}
