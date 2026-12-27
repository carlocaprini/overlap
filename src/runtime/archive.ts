import { z } from "zod";
import { fileSchema } from "../domain/config";
import type { Store } from "./db";
import { check, seal, unseal } from "./security";

const tables = [
  "config",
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
const pageSize = 32;
type Table = (typeof tables)[number];

// Isolated restores never resume guest sessions or replay guest writes.
export function quarantineRow(
  table: string,
  value: Record<string, string | number | null>,
) {
  if (table === "bookings" || table === "ops") value.stat_owner ??= 0;
  if (table === "bookings") {
    value.stat_confirmed ??= null;
    value.stat_cancelled ??= null;
  }
  if (table === "bookings")
    Object.assign(value, {
      manage: "",
      status: "",
      salt: "",
      meet: "",
      guest: "{}",
    });
  if (table === "ops") {
    if (value.kind === "create" || value.actor === "guest:" + value.booking) {
      value.actor = "guest";
      value.fingerprint = "";
    }
    if (!["done", "failed"].includes(String(value.phase)))
      value.phase = "review";
  }
  if (table === "focus_blocks") {
    value.title = null;
    value.objective = null;
  }
  if (
    table === "focus_ops" &&
    !["done", "failed"].includes(String(value.phase))
  )
    value.phase = "review";
  if (table === "audit") value.error ??= "";
}

const manifestSchema = z.strictObject({
  version: z.union([z.literal(2), z.literal(3)]),
  id: z.uuid(),
  rows: z.number().int().positive(),
  at: z.number().int().positive(),
});
type Manifest = z.infer<typeof manifestSchema>;
function stage(db: Store) {
  db.run(
    "CREATE TABLE IF NOT EXISTS archive_meta(id TEXT PRIMARY KEY,mode TEXT NOT NULL,rows INTEGER NOT NULL,received INTEGER NOT NULL,expires INTEGER NOT NULL)",
  );
  db.run(
    "CREATE TABLE IF NOT EXISTS archive_rows(seq INTEGER PRIMARY KEY,category TEXT NOT NULL,body TEXT NOT NULL)",
  );
}
export function purgeArchive(db: Store) {
  if (
    db.one("SELECT 1 FROM sqlite_master WHERE name='archive_meta'") &&
    db.one("SELECT 1 FROM archive_meta WHERE expires<=?", Date.now())
  )
    clearStage(db);
}
const retention = 2 * 86400000;
function clearStage(db: Store) {
  for (const t of [...tables].reverse()) {
    for (const action of ["insert", "update", "delete"])
      db.run("DROP TRIGGER IF EXISTS archive_" + t + "_" + action);
    db.run("DROP TABLE IF EXISTS incoming_" + t);
  }
  db.run("DROP TABLE IF EXISTS archive_original");
  db.run("DROP TABLE IF EXISTS archive_counts");
  db.run("DROP TABLE IF EXISTS archive_cursor");
  db.run("DELETE FROM archive_rows");
  db.run("DELETE FROM archive_meta");
}
function fields(db: Store, t: Table, prefix: string) {
  return columns(db, t)
    .map((k) => "'" + k + "'," + prefix + k)
    .join(",");
}
// Record only the first change to each original row while the owner downloads pages.
function beginSnapshot(db: Store) {
  db.run(
    "CREATE TABLE archive_original(category TEXT, num INTEGER, body TEXT, PRIMARY KEY(category,num))",
  );
  db.run(
    "CREATE TABLE archive_counts(category TEXT PRIMARY KEY, total INTEGER, last INTEGER)",
  );
  db.run(
    "CREATE TABLE archive_cursor(page INTEGER PRIMARY KEY, category TEXT,num INTEGER)",
  );
  for (const t of tables) {
    db.run(
      "INSERT INTO archive_counts SELECT ?,count(*),coalesce(max(rowid),0) FROM " +
        t,
      t,
    );
    for (const action of ["update", "delete", "insert"]) {
      const prefix = action === "insert" ? "NEW." : "OLD.";
      const body =
        action === "insert"
          ? "NULL"
          : "json_object(" + fields(db, t, prefix) + ")";
      db.run(
        "CREATE TRIGGER archive_" +
          t +
          "_" +
          action +
          " " +
          (action === "insert" ? "AFTER " : "BEFORE ") +
          action +
          " ON " +
          t +
          " WHEN " +
          prefix +
          "rowid<=(SELECT last FROM archive_counts WHERE category='" +
          t +
          "') AND NOT EXISTS(SELECT 1 FROM archive_original WHERE category='" +
          t +
          "' AND num=" +
          prefix +
          "rowid) BEGIN INSERT INTO archive_original VALUES('" +
          t +
          "'," +
          prefix +
          "rowid," +
          body +
          "); END",
      );
    }
  }
  db.run("INSERT INTO archive_cursor VALUES(0,?,0)", tables[0]);
}
function snapshotPage(db: Store, page: number, count: number) {
  const cursor = db.one<{ category: Table; num: number }>(
    "SELECT category,num FROM archive_cursor WHERE page=?",
    page,
  );
  check(cursor, "archive_order", 409);
  const rows: { category: Table; body: string }[] = [];
  for (const t of tables.slice(tables.indexOf(cursor.category))) {
    const after = t === cursor.category ? cursor.num : 0;
    const batch = db.rows<{ num: number; body: string }>(
      "SELECT * FROM (SELECT x.rowid AS num,json_object(" +
        fields(db, t, "x.") +
        ") AS body FROM " +
        t +
        " x WHERE x.rowid>? AND x.rowid<=(SELECT last FROM archive_counts WHERE category=?) AND NOT EXISTS(SELECT 1 FROM archive_original o WHERE o.category=? AND o.num=x.rowid) UNION ALL SELECT num,body FROM archive_original WHERE category=? AND num>? AND body IS NOT NULL) ORDER BY num LIMIT ?",
      after,
      t,
      t,
      t,
      after,
      count - rows.length,
    );
    for (const r of batch) rows.push({ category: t, body: r.body });
    if (rows.length === count) {
      db.run(
        "INSERT OR IGNORE INTO archive_cursor VALUES(?,?,?)",
        page + 1,
        t,
        batch[batch.length - 1].num,
      );
      break;
    }
  }
  check(rows.length === count, "incomplete_archive");
  return rows;
}
export function emptyInstallation(db: Store) {
  db.writable();
  check(
    !db.one(
      "SELECT 1 FROM shares UNION ALL SELECT 1 FROM bookings UNION ALL SELECT 1 FROM focus_blocks UNION ALL SELECT 1 FROM focus_authorizations UNION ALL SELECT 1 FROM connections UNION ALL SELECT 1 FROM tokens LIMIT 1",
    ) && db.config().revision === 1,
    "restore_requires_empty",
    409,
  );
}
function columns(db: Store, t: Table) {
  return db
    .rows<{ name: string }>("PRAGMA table_info(" + t + ")")
    .map((c) => c.name);
}
function pageCount(m: Manifest) {
  return Math.ceil(m.rows / pageSize);
}
export async function archivePart(
  db: Store,
  key: string,
  action: string,
  raw: unknown,
  authorize: () => void,
) {
  stage(db);
  purgeArchive(db);
  if (action === "export-start") {
    const m = db.tx(() => {
      authorize();
      db.writable();
      clearStage(db);
      beginSnapshot(db);
      const m: Manifest = {
        version: 3,
        id: crypto.randomUUID(),
        at: Date.now(),
        rows: db.one<{ n: number }>("SELECT sum(total) n FROM archive_counts")!
          .n,
      };
      db.run(
        "INSERT INTO archive_meta VALUES(?,'export',?,0,?)",
        m.id,
        m.rows,
        Date.now() + retention,
      );
      return m;
    });
    return {
      manifest: await seal(key, "archive-manifest-v3", m),
      pages: pageCount(m),
    };
  }
  const input = z
    .strictObject({
      manifest: z.string().max(4096),
      page: z.number().int().nonnegative().optional(),
      envelope: z
        .string()
        .max(6 * 1024 * 1024)
        .optional(),
      confirmIsolation: z.literal(true).optional(),
    })
    .parse(raw);
  let manifest: unknown;
  try {
    manifest = await unseal(key, "archive-manifest-v3", input.manifest);
    check(
      (manifest as { version?: number }).version === 3,
      "unsupported_backup",
    );
  } catch {
    manifest = await unseal(key, "archive-manifest-v2", input.manifest);
    check(
      (manifest as { version?: number }).version === 2,
      "unsupported_backup",
    );
  }
  const m = manifestSchema.parse(manifest);
  authorize();
  const mode = action.startsWith("export") ? "export" : "import";
  if (action === "import-start") {
    check(input.confirmIsolation, "confirmation_required");
    return db.tx(() => {
      emptyInstallation(db);
      const old = db.one<{ id: string; received: number; mode: string }>(
        "SELECT * FROM archive_meta",
      );
      if (old?.id === m.id && old.mode === "import")
        return { received: old.received };
      clearStage(db);
      for (const t of tables) {
        const ddl = db.one<{ sql: string }>(
          "SELECT sql FROM sqlite_master WHERE type='table' AND name=?",
          t,
        )!.sql;
        db.run(
          ddl
            .replace(/^CREATE TABLE "?\w+"?/i, "CREATE TABLE incoming_" + t)
            .replace(
              /REFERENCES (bookings|focus_blocks|focus_ops)/gi,
              "REFERENCES incoming_$1",
            ),
        );
        for (const index of db.rows<{ sql: string }>(
          "SELECT sql FROM sqlite_master WHERE type='index' AND tbl_name=? AND sql IS NOT NULL",
          t,
        )) {
          db.run(
            index.sql.replace(
              /INDEX (\w+) ON (\w+)/i,
              "INDEX incoming_$1 ON incoming_$2",
            ),
          );
        }
      }
      db.run(
        "INSERT INTO archive_meta VALUES(?,'import',?,0,?)",
        m.id,
        m.rows,
        Date.now() + retention,
      );
      return { received: 0 };
    });
  }
  const current = () => {
    const meta = db.one<{ received: number }>(
      "SELECT received FROM archive_meta WHERE id=? AND mode=? AND expires>?",
      m.id,
      mode,
      Date.now(),
    );
    check(meta, "archive_expired", 409);
    db.run(
      "UPDATE archive_meta SET expires=? WHERE id=?",
      Date.now() + retention,
      m.id,
    );
    return meta;
  };
  current();
  if (action === "export-end") {
    db.tx(() => clearStage(db));
    return { complete: true };
  }
  if (action === "import-end") {
    return db.tx(() => {
      emptyInstallation(db);
      check(current().received === pageCount(m), "incomplete_archive", 409);
      const config = db.one<{ body: string }>(
        "SELECT body FROM incoming_config",
      )!;
      const file = fileSchema.parse(JSON.parse(config.body));
      file.host.paused = true;
      file.host.focus.enabled = false;
      file.host.focus.destination = null;
      file.host.calendars = { destination: null, google: [], icloud: [] };
      for (const l of file.links) l.config.enabled = false;
      db.save(file, 1, "owner", "restore");
      const restored = tables.filter((t) => t !== "config");
      for (const t of [...restored].reverse()) db.run("DROP TABLE " + t);
      for (const t of restored)
        db.run("ALTER TABLE incoming_" + t + " RENAME TO " + t);
      db.installFocusRevisionTriggers();
      db.run(
        "UPDATE focus_blocks SET state='needs_review' WHERE id IN (SELECT block FROM focus_ops WHERE phase='review')",
      );
      db.closeMeasurement(m.at);
      db.run("DELETE FROM grants");
      db.run("UPDATE tokens SET revoked=1");
      db.run("DELETE FROM sessions WHERE kind<>'owner'");
      db.audit(
        "owner",
        "restore",
        "configuration",
        "success",
        String(db.config().revision),
      );
      db.pruneDestinations();
      db.run("CREATE TABLE restore_quarantine(created INTEGER NOT NULL)");
      db.run("INSERT INTO restore_quarantine VALUES(?)", Date.now());
      clearStage(db);
      return { quarantined: true };
    });
  }
  const page = input.page;
  check(page !== undefined && page < pageCount(m), "invalid_page");
  const count = Math.min(pageSize, m.rows - page * pageSize);
  const context = "archive-v" + m.version + ":" + m.id + ":" + page;
  if (action === "export-page") {
    const rows = db.tx(() => snapshotPage(db, page, count));
    return { envelope: await seal(key, context, rows) };
  }
  check(action === "import-page" && input.envelope, "invalid_action");
  const rows = await unseal<{ category: Table; body: string }[]>(
    key,
    context,
    input.envelope,
  );
  authorize();
  check(rows.length === count, "incomplete_archive");
  return db.tx(() => {
    const received = current().received;
    if (page < received) return { received };
    check(page === received, "archive_order", 409);
    for (const row of rows) {
      check(
        tables.includes(row.category) &&
          (m.version === 3 || !row.category.startsWith("focus_")) &&
          typeof row.body === "string",
        "invalid_archive",
      );
      const t = row.category,
        value = JSON.parse(row.body) as Record<string, string | number | null>;
      quarantineRow(t, value);
      const names = columns(db, t);
      db.run(
        "INSERT INTO incoming_" +
          t +
          "(" +
          names.join(",") +
          ") VALUES(" +
          names.map(() => "?").join(",") +
          ")",
        ...names.map((n) => value[n]),
      );
    }
    db.run("UPDATE archive_meta SET received=received+1 WHERE id=?", m.id);
    return { received: page + 1 };
  });
}
