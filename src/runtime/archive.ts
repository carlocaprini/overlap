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
] as const;
const pageSize = 32;
type Table = (typeof tables)[number];

const manifestSchema = z.strictObject({
  version: z.literal(2),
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
function clearStage(db: Store) {
  db.run("DELETE FROM archive_rows");
  db.run("DELETE FROM archive_meta");
}
function emptyInstallation(db: Store) {
  db.writable();
  check(
    !db.one(
      "SELECT 1 FROM shares UNION ALL SELECT 1 FROM bookings UNION ALL SELECT 1 FROM connections UNION ALL SELECT 1 FROM tokens LIMIT 1",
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
      for (const t of tables) {
        const fields = columns(db, t)
          .map((k) => "'" + k + "'," + k)
          .join(",");
        db.run(
          "INSERT INTO archive_rows(category,body) SELECT ?,json_object(" +
            fields +
            ") FROM " +
            t +
            " ORDER BY rowid",
          t,
        );
      }
      const m: Manifest = {
        version: 2,
        id: crypto.randomUUID(),
        at: Date.now(),
        rows: db.one<{ n: number }>("SELECT count(*) n FROM archive_rows")!.n,
      };
      db.run(
        "INSERT INTO archive_meta VALUES(?,'export',?,0,?)",
        m.id,
        m.rows,
        Date.now() + 3600000,
      );
      return m;
    });
    return {
      manifest: await seal(key, "archive-manifest-v2", m),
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
  const m = manifestSchema.parse(
    await unseal(key, "archive-manifest-v2", input.manifest),
  );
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
      db.run(
        "INSERT INTO archive_meta VALUES(?,'import',?,0,?)",
        m.id,
        m.rows,
        Date.now() + 3600000,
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
      Date.now() + 3600000,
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
        "SELECT body FROM archive_rows WHERE category='config'",
      )!;
      const file = fileSchema.parse(JSON.parse(JSON.parse(config.body).body));
      file.host.paused = true;
      file.host.calendars = { destination: null, google: [], icloud: [] };
      for (const l of file.links) l.config.enabled = false;
      db.save(file, 1, "owner", "restore");
      for (const t of tables) {
        if (t === "config") continue;
        const cols = columns(db, t);
        // Quarantine preserves reconciliation evidence and strips credentials and private guest content.
        const projection = cols.map((k) => {
          if (
            t === "bookings" &&
            ["manage", "status", "salt", "meet"].includes(k)
          )
            return "''";
          if (t === "bookings" && k === "guest") return "'{}'";
          if (t === "ops" && k === "phase")
            return "CASE WHEN json_extract(body,'$.phase') IN ('done','failed') THEN json_extract(body,'$.phase') ELSE 'review' END";
          return "json_extract(body,'$." + k + "')";
        });
        if (t === "audit") db.run("DELETE FROM audit");
        db.run(
          "INSERT INTO " +
            t +
            "(" +
            cols.join(",") +
            ") SELECT " +
            projection.join(",") +
            " FROM archive_rows WHERE category=? ORDER BY seq",
          t,
        );
      }
      db.run("DELETE FROM grants");
      db.run("UPDATE tokens SET revoked=1");
      db.run("DELETE FROM sessions WHERE kind<>'owner'");
      db.run("CREATE TABLE restore_quarantine(created INTEGER NOT NULL)");
      db.run("INSERT INTO restore_quarantine VALUES(?)", Date.now());
      clearStage(db);
      return { quarantined: true };
    });
  }
  const page = input.page;
  check(page !== undefined && page < pageCount(m), "invalid_page");
  const count = Math.min(pageSize, m.rows - page * pageSize);
  const context = "archive-v2:" + m.id + ":" + page;
  if (action === "export-page") {
    const rows = db.rows<{ category: Table; body: string }>(
      "SELECT category,body FROM archive_rows WHERE seq>? ORDER BY seq LIMIT ?",
      page * pageSize,
      count,
    );
    check(rows.length === count, "incomplete_archive");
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
        tables.includes(row.category) && typeof row.body === "string",
        "invalid_archive",
      );
      db.run(
        "INSERT INTO archive_rows(category,body) VALUES(?,?)",
        row.category,
        row.body,
      );
    }
    db.run("UPDATE archive_meta SET received=received+1 WHERE id=?", m.id);
    return { received: page + 1 };
  });
}
