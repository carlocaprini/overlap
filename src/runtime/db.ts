import { stopConfirmations } from "./confirmation-store";
import { generatedMeeting } from "../domain/meeting";
import {
  emptyConfig,
  defaultFocusPolicy,
  fileSchema,
  localDate,
  type Config,
} from "../domain/config";
import { canonical, check, Fault, random } from "./security";
const ledgerTables = `CREATE TABLE bookings(id TEXT PRIMARY KEY,link TEXT NOT NULL,version INTEGER NOT NULL,state TEXT NOT NULL CHECK(state IN ('pending','confirmed','cancelled','failed','needs_review')),start INTEGER NOT NULL CHECK(start>=0),duration INTEGER NOT NULL CHECK(duration BETWEEN 1 AND 60),before INTEGER NOT NULL CHECK(before BETWEEN 0 AND 240),after INTEGER NOT NULL CHECK(after BETWEEN 0 AND 240),destination TEXT NOT NULL,event TEXT NOT NULL UNIQUE,guest TEXT NOT NULL,snapshot TEXT NOT NULL,salt TEXT NOT NULL,manage TEXT NOT NULL,status TEXT NOT NULL,etag TEXT NOT NULL,meet TEXT NOT NULL,ended INTEGER,stat_owner INTEGER NOT NULL DEFAULT 0,stat_confirmed TEXT,stat_cancelled TEXT) STRICT;
        CREATE INDEX bookings_start ON bookings(start);
        CREATE INDEX bookings_manage ON bookings(manage);
        CREATE INDEX bookings_status ON bookings(status);
        CREATE TABLE holds(booking TEXT NOT NULL REFERENCES bookings(id) DEFERRABLE INITIALLY DEFERRED,link TEXT NOT NULL,start INTEGER NOT NULL,duration INTEGER NOT NULL CHECK(duration BETWEEN 1 AND 60),before INTEGER NOT NULL,after INTEGER NOT NULL CHECK(after BETWEEN 0 AND 240),CHECK(start>=0 AND before BETWEEN 0 AND 240),PRIMARY KEY(booking,start)) STRICT;
        CREATE INDEX holds_start ON holds(start);
        CREATE TABLE ops(id TEXT PRIMARY KEY,booking TEXT NOT NULL REFERENCES bookings(id),kind TEXT NOT NULL CHECK(kind IN ('create','move','cancel','repair')),actor TEXT NOT NULL,fingerprint TEXT NOT NULL,target INTEGER NOT NULL,revision INTEGER NOT NULL,phase TEXT NOT NULL CHECK(phase IN ('prepared','intent','review','done','failed')),attempt INTEGER NOT NULL DEFAULT 0,due INTEGER NOT NULL,fence INTEGER NOT NULL DEFAULT 0,dispatch_etag TEXT NOT NULL DEFAULT '',delete_ack INTEGER NOT NULL DEFAULT 0,error TEXT NOT NULL DEFAULT '',stat_owner INTEGER NOT NULL DEFAULT 0) STRICT;
        CREATE UNIQUE INDEX ops_active ON ops(booking) WHERE phase NOT IN ('done','failed');
        CREATE INDEX ops_due ON ops(phase,due);
        CREATE TABLE conference(booking TEXT PRIMARY KEY REFERENCES bookings(id),state TEXT NOT NULL CHECK(state IN ('pending','ready','failed','not_applicable')),attempt INTEGER NOT NULL,due INTEGER NOT NULL) STRICT;
        CREATE INDEX conference_due ON conference(state,due)`;
const ledgerNames = ["bookings", "holds", "ops", "conference"] as const;
export type Bind = string | number | null;
export interface SQL {
  exec<T = Record<string, Bind>>(query: string, ...args: Bind[]): Iterable<T>;
}
export class Store {
  constructor(
    public sql: SQL,
    public tx: <T>(fn: () => T) => T,
  ) {}
  rows<T>(query: string, ...args: Bind[]) {
    return Array.from(this.sql.exec<T>(query, ...args));
  }
  one<T>(query: string, ...args: Bind[]) {
    return this.rows<T>(query, ...args)[0];
  }
  run(query: string, ...args: Bind[]) {
    this.sql.exec(query, ...args);
  }
  migrate() {
    this.tx(() => {
      this.migrateLedger();
      this.migrateFocusLedger();
      this.run(
        "CREATE TABLE IF NOT EXISTS focus_authorizations(provider TEXT PRIMARY KEY CHECK(provider='icloud'),generation INTEGER NOT NULL,enabled INTEGER NOT NULL CHECK(enabled IN (0,1))) STRICT",
      );
      this.run(
        "CREATE TABLE IF NOT EXISTS focus_revision(singleton INTEGER PRIMARY KEY CHECK(singleton=1),revision INTEGER NOT NULL CHECK(revision BETWEEN 1 AND 9007199254740991)) STRICT",
      );
      this.run("INSERT OR IGNORE INTO focus_revision VALUES(1,1)");
      this.installFocusRevisionTriggers();
      const currentConfig = this.one<{ body: string }>(
        "SELECT body FROM config WHERE singleton=1",
      );
      if (currentConfig) {
        const parsed = JSON.parse(currentConfig.body);
        if (parsed.schemaVersion === 1)
          this.run(
            "UPDATE config SET body=? WHERE singleton=1",
            JSON.stringify(fileSchema.parse(parsed)),
          );
      }
      for (const prefix of ["", "incoming_"]) {
        for (const [table, column, definition] of [
          ["bookings", "stat_owner", "INTEGER NOT NULL DEFAULT 0"],
          ["bookings", "stat_confirmed", "TEXT"],
          ["bookings", "stat_cancelled", "TEXT"],
          ["ops", "stat_owner", "INTEGER NOT NULL DEFAULT 0"],
        ]) {
          const name = prefix + table;
          if (
            this.one(
              "SELECT 1 FROM sqlite_master WHERE type='table' AND name=?",
              name,
            ) &&
            !this.one(
              "SELECT 1 FROM pragma_table_info(?) WHERE name=?",
              name,
              column,
            )
          )
            this.run(
              "ALTER TABLE " +
                name +
                " ADD COLUMN " +
                column +
                " " +
                definition,
            );
        }
      }
      const initializeMeasurements = !this.one(
        "SELECT 1 FROM sqlite_master WHERE name='stat_windows'",
      );
      this
        .run(`CREATE TABLE IF NOT EXISTS stat_days(link TEXT NOT NULL,day TEXT NOT NULL,visits INTEGER NOT NULL CHECK(visits>=0),details INTEGER NOT NULL CHECK(details>=0),PRIMARY KEY(link,day)) STRICT;
        CREATE TABLE IF NOT EXISTS stat_windows(segment INTEGER PRIMARY KEY,link TEXT NOT NULL,start INTEGER NOT NULL,end INTEGER,zone TEXT NOT NULL,first_day TEXT NOT NULL,last_day TEXT,generation INTEGER NOT NULL) STRICT;
        CREATE TABLE IF NOT EXISTS stat_visits(link TEXT NOT NULL,token TEXT NOT NULL,steps INTEGER NOT NULL CHECK(steps BETWEEN 1 AND 3),expires INTEGER NOT NULL,PRIMARY KEY(link,token)) STRICT;
        CREATE TABLE IF NOT EXISTS booking_revisions(singleton INTEGER PRIMARY KEY CHECK(singleton=1),owner_revision INTEGER NOT NULL,booking_revision INTEGER NOT NULL) STRICT;
        CREATE TABLE IF NOT EXISTS stat_capacity(id INTEGER PRIMARY KEY CHECK(id=1),live INTEGER NOT NULL CHECK(live BETWEEN 0 AND 4096)) STRICT;
        INSERT OR IGNORE INTO stat_capacity VALUES(1,0);
        CREATE TRIGGER IF NOT EXISTS stat_admitted AFTER INSERT ON stat_visits BEGIN UPDATE stat_capacity SET live=live+1 WHERE id=1; END;
        CREATE TRIGGER IF NOT EXISTS stat_forgotten AFTER DELETE ON stat_visits BEGIN UPDATE stat_capacity SET live=live-1 WHERE id=1; END;
        CREATE UNIQUE INDEX IF NOT EXISTS stat_open_window ON stat_windows(link) WHERE end IS NULL;
        CREATE INDEX IF NOT EXISTS stat_link_windows ON stat_windows(link,start DESC);
        CREATE INDEX IF NOT EXISTS stat_expiry ON stat_visits(expires);
        CREATE INDEX IF NOT EXISTS stat_day ON stat_days(day,link);
        CREATE INDEX IF NOT EXISTS stat_active ON bookings(link,state) WHERE stat_owner=0 AND state IN ('confirmed','needs_review');
        CREATE INDEX IF NOT EXISTS verified_create ON ops(booking) WHERE kind='create' AND phase='done';
        CREATE INDEX IF NOT EXISTS stat_confirmation_day ON bookings(stat_confirmed,link) WHERE stat_confirmed IS NOT NULL;
        CREATE INDEX IF NOT EXISTS stat_cancellation_day ON bookings(stat_cancelled,link) WHERE stat_cancelled IS NOT NULL;`);

      if (
        initializeMeasurements &&
        !this.one("SELECT 1 FROM sqlite_master WHERE name='restore_quarantine'")
      ) {
        const { file, revision } = this.config();
        const now = Date.now();
        for (const link of file.links)
          if (link.statistics !== false)
            this.openMeasurement(
              link.id,
              file.host.profile.zone,
              revision,
              now,
            );
      }
      // A multipart import started on the previous release has no staging
      // tables for statistics. It may resume and finish in the new release.
      if (
        this.one("SELECT 1 FROM sqlite_master WHERE name='incoming_config'")
      ) {
        for (const table of ["stat_days", "stat_windows"]) {
          const definition = this.one<{ sql: string }>(
            "SELECT sql FROM sqlite_master WHERE name=?",
            table,
          )!.sql;
          this.run(
            definition.replace(
              /^CREATE TABLE [^(]+/,
              "CREATE TABLE IF NOT EXISTS incoming_" + table,
            ),
          );
        }
        for (const table of [
          "focus_blocks",
          "focus_holds",
          "focus_ops",
          "focus_intents",
        ]) {
          if (
            this.one(
              "SELECT 1 FROM sqlite_master WHERE name=?",
              "incoming_" + table,
            )
          )
            continue;
          const definition = this.one<{ sql: string }>(
            "SELECT sql FROM sqlite_master WHERE type='table' AND name=?",
            table,
          )!.sql;
          this.run(
            definition
              .replace(
                /^CREATE TABLE "?\w+"?/i,
                "CREATE TABLE incoming_" + table,
              )
              .replace(
                /REFERENCES (focus_blocks|focus_ops)/gi,
                "REFERENCES incoming_$1",
              ),
          );
          for (const index of this.rows<{ sql: string }>(
            "SELECT sql FROM sqlite_master WHERE type='index' AND tbl_name=? AND sql IS NOT NULL",
            table,
          ))
            this.run(
              index.sql.replace(
                /INDEX (\w+) ON (\w+)/i,
                "INDEX incoming_$1 ON incoming_$2",
              ),
            );
        }
      }
      if (
        !this.one("SELECT 1 FROM pragma_table_info('audit') WHERE name='error'")
      ) {
        this.run("ALTER TABLE audit ADD COLUMN error TEXT NOT NULL DEFAULT ''");
        this.pruneDestinations();
      }
      if (
        this.one("SELECT 1 FROM sqlite_master WHERE name='incoming_audit'") &&
        !this.one(
          "SELECT 1 FROM pragma_table_info('incoming_audit') WHERE name='error'",
        )
      )
        this.run(
          "ALTER TABLE incoming_audit ADD COLUMN error TEXT NOT NULL DEFAULT ''",
        );
      this.run(
        "CREATE INDEX IF NOT EXISTS audit_operation ON audit(correlation,outcome)",
      );
    });
  }
  private migrateLedger() {
    this.run(
      "CREATE TABLE IF NOT EXISTS migrations(version INTEGER PRIMARY KEY)",
    );
    const version = this.one<{ v: number }>(
      "SELECT max(version) v FROM migrations",
    )?.v;
    check(
      !version ||
        version === 1 ||
        version === 2 ||
        version === 3 ||
        version === 4,
      "unsupported_schema",
      503,
    );
    this.run(
      "CREATE TABLE IF NOT EXISTS gmail_grant(singleton INTEGER PRIMARY KEY CHECK(singleton=1),subject TEXT NOT NULL,email TEXT NOT NULL,generation INTEGER NOT NULL,secret TEXT NOT NULL,health TEXT NOT NULL)",
    );
    this.run(
      "CREATE TABLE IF NOT EXISTS confirmation_jobs(booking TEXT NOT NULL,kind TEXT NOT NULL DEFAULT 'confirmation',template TEXT NOT NULL,subject TEXT NOT NULL,sender TEXT NOT NULL,generation INTEGER NOT NULL,state TEXT NOT NULL,due INTEGER NOT NULL,attempt INTEGER NOT NULL DEFAULT 0,revision INTEGER NOT NULL DEFAULT 1,reason TEXT NOT NULL DEFAULT '',PRIMARY KEY(booking,kind))",
    );
    if (
      !this.rows<{ name: string }>("PRAGMA table_info(confirmation_jobs)").some(
        (column) => column.name === "kind",
      )
    ) {
      this.run(
        "ALTER TABLE confirmation_jobs RENAME TO confirmation_jobs_legacy",
      );
      this.run(
        "CREATE TABLE confirmation_jobs(booking TEXT NOT NULL,kind TEXT NOT NULL DEFAULT 'confirmation',template TEXT NOT NULL,subject TEXT NOT NULL,sender TEXT NOT NULL,generation INTEGER NOT NULL,state TEXT NOT NULL,due INTEGER NOT NULL,attempt INTEGER NOT NULL DEFAULT 0,revision INTEGER NOT NULL DEFAULT 1,reason TEXT NOT NULL DEFAULT '',PRIMARY KEY(booking,kind))",
      );
      this.run(
        "INSERT INTO confirmation_jobs(booking,template,subject,sender,generation,state,due,attempt,revision,reason) SELECT booking,template,subject,sender,generation,state,due,attempt,revision,reason FROM confirmation_jobs_legacy",
      );
      this.run("DROP TABLE confirmation_jobs_legacy");
    }
    this.run(
      "CREATE INDEX IF NOT EXISTS confirmation_due ON confirmation_jobs(state,due)",
    );
    this.run(
      "CREATE TABLE IF NOT EXISTS challenge_claims(proof TEXT PRIMARY KEY,intent TEXT NOT NULL,verification TEXT NOT NULL,expires INTEGER NOT NULL)",
    );
    this.run(
      "CREATE INDEX IF NOT EXISTS challenge_expiry ON challenge_claims(expires)",
    );
    this.run(
      "CREATE TABLE IF NOT EXISTS provider_backoff(provider TEXT PRIMARY KEY,generation INTEGER NOT NULL,until INTEGER NOT NULL)",
    );
    this.run(
      "CREATE TABLE IF NOT EXISTS connection_success(provider TEXT PRIMARY KEY,generation INTEGER NOT NULL,checked INTEGER NOT NULL)",
    );
    if (version)
      this.run(
        "INSERT INTO connection_success SELECT provider,generation,checked FROM connections WHERE health='verified' AND checked IS NOT NULL ON CONFLICT(provider) DO UPDATE SET generation=excluded.generation,checked=excluded.checked WHERE excluded.generation<>connection_success.generation OR excluded.checked>connection_success.checked",
      );
    if (version === 3 || version === 4) return;
    this.run(
      "CREATE TABLE IF NOT EXISTS destinations(id TEXT PRIMARY KEY,account TEXT NOT NULL,calendar TEXT NOT NULL)",
    );
    if (version) {
      this.run(
        "INSERT OR IGNORE INTO destinations SELECT json_extract(s.value,'$.id'), c.identity,json_extract(s.value,'$.external') FROM connections c, json_each(c.sources) s WHERE c.provider='google' AND json_extract(s.value,'$.external') IS NOT NULL",
      );
      // A pre-release v1 ledger may contain rows that predate database constraints.
      // Rebuild atomically. Invalid source rows abort the entire migration.
      for (const t of ledgerNames)
        this.run("ALTER TABLE " + t + " RENAME TO prior_" + t);
      for (const index of [
        "bookings_start",
        "bookings_manage",
        "bookings_status",
        "holds_start",
        "ops_active",
        "ops_due",
        "conference_due",
      ])
        this.run("DROP INDEX IF EXISTS " + index);
      this.run(ledgerTables);
      for (const t of ledgerNames) {
        const columns = this.rows<{ name: string }>(
          "SELECT name FROM pragma_table_info(?) WHERE name IN (SELECT name FROM pragma_table_info(?))",
          t,
          "prior_" + t,
        )
          .map((c) => c.name)
          .join(",");
        this.run(
          "INSERT INTO " +
            t +
            "(" +
            columns +
            ") SELECT " +
            columns +
            " FROM prior_" +
            t,
        );
      }
      for (const t of [...ledgerNames].reverse())
        this.run("DROP TABLE prior_" + t);
      this.run("INSERT OR IGNORE INTO migrations VALUES(2),(3)");
      return;
    }
    this
      .run(`CREATE TABLE config(singleton INTEGER PRIMARY KEY CHECK(singleton=1), revision INTEGER NOT NULL, body TEXT NOT NULL);
        CREATE TABLE shares(id TEXT PRIMARY KEY, key TEXT UNIQUE NOT NULL);
        CREATE TABLE connection_epochs(provider TEXT PRIMARY KEY,generation INTEGER NOT NULL);
        CREATE TABLE source_health(source TEXT PRIMARY KEY,health TEXT NOT NULL,checked INTEGER NOT NULL,last_success INTEGER);
        CREATE TABLE connections(provider TEXT PRIMARY KEY CHECK(provider IN ('google','icloud')),identity TEXT NOT NULL,secret TEXT NOT NULL,generation INTEGER NOT NULL,sources TEXT NOT NULL,health TEXT NOT NULL,checked INTEGER);
        CREATE TABLE sessions(hash TEXT PRIMARY KEY, kind TEXT NOT NULL, subject TEXT NOT NULL, csrf TEXT NOT NULL, generation TEXT NOT NULL,expires INTEGER NOT NULL,idle INTEGER NOT NULL);
        CREATE TABLE grants(hash TEXT PRIMARY KEY,session TEXT NOT NULL,body TEXT NOT NULL,expires INTEGER NOT NULL);
        CREATE TABLE tokens(id TEXT PRIMARY KEY,name TEXT NOT NULL,hash TEXT NOT NULL UNIQUE,scopes TEXT NOT NULL,expires INTEGER NOT NULL,created INTEGER NOT NULL,revoked INTEGER NOT NULL DEFAULT 0,used INTEGER);
        CREATE TABLE audit(id INTEGER PRIMARY KEY,at INTEGER NOT NULL,actor TEXT NOT NULL,channel TEXT NOT NULL,label TEXT NOT NULL,action TEXT NOT NULL,resource TEXT NOT NULL,outcome TEXT NOT NULL,correlation TEXT NOT NULL);
        CREATE INDEX audit_time ON audit(at);
        CREATE TABLE budgets(key TEXT PRIMARY KEY,until INTEGER NOT NULL,count INTEGER NOT NULL);
        ${ledgerTables};
        CREATE TABLE requests(id TEXT PRIMARY KEY,actor TEXT NOT NULL,fingerprint TEXT NOT NULL,result TEXT NOT NULL);
        INSERT INTO migrations VALUES(1),(2),(3)`);
    this.run("INSERT INTO config VALUES(1,1,?)", JSON.stringify(emptyConfig()));
  }
  private migrateFocusLedger() {
    const version = this.one<{ version: number }>(
      "SELECT max(version) AS version FROM migrations",
    )?.version;
    if (version === 4) return;
    check(version === 3, "unsupported_schema", 503);
    this
      .run(`CREATE TABLE focus_blocks(id TEXT PRIMARY KEY,version INTEGER NOT NULL,state TEXT NOT NULL CHECK(state IN ('pending','confirmed','cancelled','failed','needs_review')),start INTEGER NOT NULL,duration INTEGER NOT NULL CHECK(duration IN (30,45,60)),before INTEGER NOT NULL CHECK(before BETWEEN 0 AND 240),after INTEGER NOT NULL CHECK(after BETWEEN 0 AND 240),provider TEXT NOT NULL CHECK(provider IN ('google','icloud')),account TEXT NOT NULL,calendar TEXT NOT NULL,source TEXT NOT NULL,event TEXT NOT NULL,title TEXT,objective TEXT,etag TEXT NOT NULL DEFAULT '',created INTEGER NOT NULL,ended INTEGER,UNIQUE(provider,account,calendar,event)) STRICT;
      CREATE TABLE focus_holds(block TEXT NOT NULL REFERENCES focus_blocks(id) DEFERRABLE INITIALLY DEFERRED,start INTEGER NOT NULL,duration INTEGER NOT NULL CHECK(duration IN (30,45,60)),before INTEGER NOT NULL CHECK(before BETWEEN 0 AND 240),after INTEGER NOT NULL CHECK(after BETWEEN 0 AND 240),PRIMARY KEY(block,start)) STRICT;
      CREATE INDEX focus_holds_start ON focus_holds(start);
      CREATE TABLE focus_ops(id TEXT PRIMARY KEY,block TEXT NOT NULL REFERENCES focus_blocks(id),kind TEXT NOT NULL CHECK(kind IN ('create','move','cancel')),actor TEXT NOT NULL,fingerprint TEXT NOT NULL,target INTEGER NOT NULL,revision INTEGER NOT NULL,phase TEXT NOT NULL CHECK(phase IN ('prepared','intent','review','done','failed')),attempt INTEGER NOT NULL DEFAULT 0,due INTEGER NOT NULL,fence INTEGER NOT NULL DEFAULT 0,dispatch_etag TEXT NOT NULL DEFAULT '',delete_ack INTEGER NOT NULL DEFAULT 0,error TEXT NOT NULL DEFAULT '') STRICT;
      CREATE UNIQUE INDEX focus_ops_active ON focus_ops(block) WHERE phase NOT IN ('done','failed');
      CREATE INDEX focus_ops_due ON focus_ops(phase,due);
      CREATE TABLE focus_intents(digest TEXT PRIMARY KEY,fingerprint TEXT NOT NULL,block TEXT NOT NULL REFERENCES focus_blocks(id),operation TEXT NOT NULL REFERENCES focus_ops(id),expires INTEGER) STRICT;
      CREATE TABLE IF NOT EXISTS focus_authorizations(provider TEXT PRIMARY KEY CHECK(provider='icloud'),generation INTEGER NOT NULL,enabled INTEGER NOT NULL CHECK(enabled IN (0,1))) STRICT;
      INSERT INTO migrations VALUES(4)`);
  }
  private openMeasurement(
    link: string,
    zone: string,
    generation: number,
    at: number,
  ) {
    this.run(
      "INSERT INTO stat_windows(link,start,zone,first_day,generation) VALUES(?,?,?,?,?)",
      link,
      at,
      zone,
      localDate(at, zone).toString(),
      generation,
    );
  }
  closeMeasurement(at: number, link?: string) {
    const sql = "SELECT segment,start,zone FROM stat_windows WHERE end IS NULL";
    const windows = link
      ? this.rows<{ segment: number; start: number; zone: string }>(
          sql + " AND link=?",
          link,
        )
      : this.rows<{ segment: number; start: number; zone: string }>(sql);
    for (const open of windows)
      this.run(
        "UPDATE stat_windows SET end=?,last_day=? WHERE segment=?",
        at,
        localDate(Math.max(open.start, at - 1), open.zone).toString(),
        open.segment,
      );
  }
  measurementGeneration(link: string) {
    return this.one<{ generation: number }>(
      "SELECT generation FROM stat_windows WHERE link=? AND end IS NULL",
      link,
    )?.generation;
  }
  pruneDestinations() {
    this.run(
      "DELETE FROM destinations WHERE id NOT IN (SELECT destination FROM bookings)",
    );
  }
  rememberDestination(id: string) {
    this.run(
      "INSERT OR IGNORE INTO destinations SELECT ?,c.identity,json_extract(s.value,'$.external') FROM connections c,json_each(c.sources) s WHERE c.provider='google' AND json_extract(s.value,'$.id')=? AND json_type(s.value,'$.external')='text'",
      id,
      id,
    );
  }
  writable() {
    check(
      !this.one(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name='restore_quarantine'",
      ),
      "restore_quarantine",
      409,
    );
  }
  focusRevision() {
    return this.one<{ revision: number }>(
      "SELECT revision FROM focus_revision WHERE singleton=1",
    )!.revision;
  }
  installFocusRevisionTriggers() {
    this.run("DROP TRIGGER IF EXISTS focus_revision_connections_update");
    this.run(
      "CREATE TRIGGER focus_revision_connections_update AFTER UPDATE ON connections WHEN OLD.identity IS NOT NEW.identity OR OLD.generation IS NOT NEW.generation OR OLD.sources IS NOT NEW.sources OR OLD.health IS NOT NEW.health BEGIN UPDATE focus_revision SET revision=revision+1 WHERE singleton=1; END",
    );
    for (const table of [
      "config",
      "holds",
      "focus_holds",
      "connections",
      "connection_epochs",
      "focus_authorizations",
    ])
      for (const action of ["INSERT", "UPDATE", "DELETE"]) {
        if (table === "connections" && action === "UPDATE") continue;
        this.run(
          `CREATE TRIGGER IF NOT EXISTS focus_revision_${table}_${action.toLowerCase()} AFTER ${action} ON ${table} BEGIN UPDATE focus_revision SET revision=revision+1 WHERE singleton=1; END`,
        );
      }
  }
  config() {
    const row = this.one<{
      revision: number;
      bookingRevision: number;
      body: string;
    }>(
      "SELECT c.body,c.revision,coalesce(r.booking_revision,c.revision) bookingRevision FROM config c LEFT JOIN booking_revisions r ON r.singleton=c.singleton AND r.owner_revision=c.revision WHERE c.singleton=1",
    )!;
    const file = fileSchema.parse(JSON.parse(row.body));
    for (const link of file.links)
      link.config.meeting ??= { ...generatedMeeting };
    return {
      revision: row.revision,
      bookingRevision: row.bookingRevision,
      file,
    };
  }
  audit(
    actor: string,
    action: string,
    resource: string,
    outcome = "success",
    correlation = "",
    error = "",
  ) {
    const token = this.one<{ name: string }>(
      "SELECT name FROM tokens WHERE id=?",
      actor,
    );
    const channel = token
      ? "mcp"
      : actor === "owner"
        ? "owner"
        : actor === "system"
          ? "system"
          : "guest";
    const safeActor = channel === "guest" ? "guest" : actor;
    this.run(
      "INSERT INTO audit(at,actor,channel,label,action,resource,outcome,correlation,error) VALUES(?,?,?,?,?,?,?,?,?)",
      Date.now(),
      safeActor,
      channel,
      token?.name ?? channel,
      action,
      resource,
      outcome,
      correlation,
      error,
    );
  }
  denied(actor: string, action: string) {
    // Sample repeated denials per actor/action, keeping private audit volume bounded.
    if (
      !this.one(
        "SELECT 1 FROM audit WHERE actor=? AND action=? AND outcome='denied' AND at>? LIMIT 1",
        actor,
        action,
        Date.now() - 60000,
      )
    )
      this.audit(actor, action, "", "denied");
  }
  focusDestination(
    file: Config,
    destination: NonNullable<Config["host"]["focus"]["destination"]>,
  ) {
    check(
      file.host.calendars[destination.provider].includes(destination.id),
      "focus_destination_not_selected",
      409,
    );
    const { provider, id } = destination;
    const connection = this.one<{
      generation: number;
      identity: string;
      health: string;
      sources: string;
    }>(
      "SELECT generation,identity,health,sources FROM connections WHERE provider=?",
      provider,
    );
    const source = (
      JSON.parse(connection?.sources ?? "[]") as {
        id: string;
        owner?: boolean;
        available?: boolean;
        external?: string;
        writeDenied?: boolean;
        focusWritable?: boolean;
        focusGeneration?: number;
      }[]
    ).find((row) => row.id === id);
    check(
      connection &&
        connection.health === "verified" &&
        typeof connection.identity === "string" &&
        connection.identity.length > 0 &&
        source &&
        source.available === true &&
        typeof source.external === "string" &&
        source.external.length > 0,
      "focus_destination_unavailable",
      409,
    );
    if (provider === "google")
      check(
        source.owner === true && !source.writeDenied,
        "focus_destination_unavailable",
        409,
      );
    else
      check(
        source.focusWritable === true &&
          source.focusGeneration === connection.generation &&
          this.one(
            "SELECT 1 FROM focus_authorizations WHERE provider='icloud' AND enabled=1 AND generation=?",
            connection.generation,
          ),
        "focus_destination_unavailable",
        409,
      );
    return {
      provider,
      source: id,
      account: connection.identity,
      calendar: source.external,
      generation: connection.generation,
    };
  }
  save(
    input: unknown,
    revision: number,
    actor: string,
    action: string,
    dry = false,
    record?: { resource: string; correlation: string },
    transitions: string[] = [],
  ) {
    this.writable();
    const raw = input as {
      schemaVersion?: unknown;
      host?: {
        focus?: { destination?: { provider?: unknown; id?: unknown } | null };
        calendars?: { google?: unknown; icloud?: unknown };
      };
    } | null;
    const legacyInput = raw?.schemaVersion === 1;
    const destination = raw?.host?.focus?.destination;
    if (
      raw?.schemaVersion === 2 &&
      destination &&
      (destination.provider === "google" ||
        destination.provider === "icloud") &&
      typeof destination.id === "string"
    ) {
      const selected = raw.host?.calendars?.[destination.provider];
      if (Array.isArray(selected))
        check(
          selected.includes(destination.id),
          "focus_destination_not_selected",
          409,
        );
    }
    const file = fileSchema.parse(input);
    return this.tx(() => {
      const previous = this.config();
      check(previous.revision === revision, "stale_revision", 409);
      const exits = previous.file.links
        .filter(
          (old) =>
            old.config.meeting.method === "in_person" &&
            file.links.some(
              (next) =>
                next.id === old.id &&
                next.config.meeting.method !== "in_person",
            ),
        )
        .map((link) => link.id);
      if (!dry && exits.length) {
        const rawLinks = (
          input as {
            links?: {
              id?: string;
              config?: { meeting?: { method?: string } };
            }[];
          }
        ).links;
        check(
          exits.every((id) => {
            const next = file.links.find((row) => row.id === id)!;
            return (
              transitions.includes(id) &&
              rawLinks?.find((row) => row.id === id)?.config?.meeting
                ?.method === next.config.meeting.method
            );
          }),
          "meeting_transition_confirmation_required",
          409,
        );
      }
      if (legacyInput)
        check(
          canonical(previous.file.host.focus) ===
            canonical(defaultFocusPolicy()) &&
            !this.one("SELECT 1 FROM focus_holds LIMIT 1"),
          "unsupported_schema",
          409,
        );
      check(
        previous.file.links.every((l) => file.links.some((n) => n.id === l.id)),
        "disable_links_instead",
      );
      if (file.host.profile.zone !== previous.file.host.profile.zone) {
        check(
          !this.one("SELECT 1 FROM holds LIMIT 1") &&
            !this.one("SELECT 1 FROM focus_holds LIMIT 1") &&
            !previous.file.host.schedule.overrides.length &&
            !previous.file.host.focus.overrides.length &&
            !previous.file.links.some(
              (l) => l.config.schedule.overrides.length,
            ),
          "timezone_dependencies",
          409,
        );
      }
      const c = file.host.calendars;
      for (const required of this.rows<{
        provider: "google" | "icloud";
        source: string;
      }>(
        "SELECT DISTINCT b.provider,b.source FROM focus_blocks b JOIN focus_holds h ON h.block=b.id",
      ))
        check(
          c[required.provider].includes(required.source),
          "focus_destination_in_use",
          409,
        );
      const focus = file.host.focus;
      if (
        focus.destination &&
        (focus.enabled ||
          canonical(focus.destination) !==
            canonical(previous.file.host.focus.destination)) &&
        canonical(focus) !== canonical(previous.file.host.focus)
      ) {
        this.focusDestination(file, focus.destination);
      }
      for (const provider of ["google", "icloud"] as const) {
        const ids = [
          ...c[provider].filter(
            (id) => !previous.file.host.calendars[provider].includes(id),
          ),
          ...(provider === "google" &&
          c.destination &&
          c.destination !== previous.file.host.calendars.destination
            ? [c.destination]
            : []),
        ];
        if (!ids.length) continue;
        const connection = this.one<{ sources: string }>(
          "SELECT sources FROM connections WHERE provider=?",
          provider,
        );
        const sources: {
          id: string;
          owner: boolean;
          writeDenied?: boolean;
          available?: boolean;
        }[] = JSON.parse(connection?.sources ?? "[]");
        check(
          ids.every((id) =>
            sources.some((s) => s.id === id && s.available !== false),
          ),
          "unknown_calendar",
        );
        if (
          provider === "google" &&
          c.destination &&
          c.destination !== previous.file.host.calendars.destination
        )
          check(
            sources.some(
              (s) => s.id === c.destination && s.owner && !s.writeDenied,
            ),
            "destination_not_owned",
          );
      }
      if (dry) {
        const changes: string[] = [];
        for (const section of [
          "profile",
          "confirmationEmail",
          "paused",
          "schedule",
          "calendars",
          "focus",
        ] as const)
          if (
            JSON.stringify(file.host[section]) !==
            JSON.stringify(previous.file.host[section])
          )
            changes.push("host." + section);
        for (const l of file.links) {
          const old = previous.file.links.find((x) => x.id === l.id);
          if (!old || canonical(l) !== canonical(old))
            changes.push("links." + l.id);
        }
        return {
          revision,
          changed: changes.length > 0,
          changes,
          meetingTransitions: exits,
        };
      }
      if (
        previous.file.host.confirmationEmail?.enabled &&
        !file.host.confirmationEmail?.enabled
      )
        stopConfirmations(this, "disabled");
      for (const row of file.links)
        if (
          previous.file.links.find((l) => l.id === row.id)?.config
            .confirmationEmail?.enabled &&
          !row.config.confirmationEmail?.enabled
        )
          stopConfirmations(this, "disabled", row.id);
      for (const provider of ["google", "icloud"] as const) {
        const old = previous.file.host.calendars;
        if (
          JSON.stringify(old[provider]) !== JSON.stringify(c[provider]) ||
          (provider === "google" && old.destination !== c.destination)
        )
          this.run(
            "UPDATE connections SET health='unknown',checked=NULL WHERE provider=? AND health='verified'",
            provider,
          );
      }
      const zone = file.host.profile.zone;
      const now = Date.now();
      if (action !== "restore")
        for (const link of file.links) {
          const old = previous.file.links.find((l) => l.id === link.id);
          const wasOn = !!old && old.statistics !== false;
          const on = link.statistics !== false;
          if (on === wasOn && (!on || zone === previous.file.host.profile.zone))
            continue;
          const generation =
            wasOn && on ? this.measurementGeneration(link.id) : revision + 1;
          if (wasOn) this.closeMeasurement(now, link.id);
          if (on)
            this.openMeasurement(
              link.id,
              zone,
              generation ?? revision + 1,
              now,
            );
          else this.run("DELETE FROM stat_visits WHERE link=?", link.id);
        }
      for (const l of file.links)
        if (!previous.file.links.some((row) => row.id === l.id))
          this.run("INSERT INTO shares VALUES(?,?)", l.id, random());
      this.run(
        "UPDATE config SET body=?,revision=revision+1 WHERE singleton=1",
        JSON.stringify(file),
      );
      // Consecutive statistics-only revisions describe the same bookable slots.
      // Other saves and provider revision bumps invalidate the mapping by revision.
      if (
        action === "statistics_setting" ||
        file.links.some(
          (link, index) =>
            link.statistics !== previous.file.links[index]?.statistics,
        )
      ) {
        const bookingTerms = (config: Config) =>
          canonical({
            ...config,
            links: config.links.map(({ id, config }) => ({ id, config })),
          });
        if (bookingTerms(file) === bookingTerms(previous.file))
          this.run(
            "INSERT OR REPLACE INTO booking_revisions VALUES(1,?,?)",
            revision + 1,
            previous.bookingRevision,
          );
      }
      this.audit(
        actor,
        action,
        record?.resource ?? "configuration",
        "success",
        record?.correlation ?? String(revision + 1),
      );
      return { revision: revision + 1, changed: true };
    });
  }
  budgetAvailable(key: string, max: number) {
    const now = Date.now();
    const window = this.one<{ count: number; until: number }>(
      "SELECT count,until FROM budgets WHERE key=?",
      key,
    );
    if (window && window.until > now && window.count >= max)
      throw new Fault(
        "rate_limited",
        429,
        Math.max(1, Math.ceil((window.until - now) / 1000)),
      );
  }
  budget(key: string, max: number, period: number) {
    const now = Date.now();
    this.run(
      "INSERT INTO budgets VALUES(?,?,1) ON CONFLICT(key) DO UPDATE SET count=CASE WHEN until<=? THEN 1 ELSE count+1 END,until=CASE WHEN until<=? THEN excluded.until ELSE until END",
      key,
      now + period,
      now,
      now,
    );
    const window = this.one<{ count: number; until: number }>(
      "SELECT count,until FROM budgets WHERE key=?",
      key,
    )!;
    if (window.count > max)
      throw new Fault(
        "rate_limited",
        429,
        Math.max(1, Math.ceil((window.until - now) / 1000)),
      );
  }
}
