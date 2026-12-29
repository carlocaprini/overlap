import { DatabaseSync } from "node:sqlite";
import { Store, type SQL, type Bind } from "../src/runtime/db";
import { defaultLink } from "../src/domain/config";
import { Ledger, type Mutation } from "../src/runtime/bookings";
import { random } from "../src/runtime/security";
import {
  type Provider,
  type Observation,
  type EventIntent,
} from "../src/providers/calendar";
export function store(path = ":memory:") {
  const sqlite = new DatabaseSync(path);
  let number = 0;
  const sql = {
    exec(q: string, ...args: Bind[]) {
      if (q.trim().replace(/;$/, "").includes(";")) {
        sqlite.exec(q);
        return [];
      }
      const stmt = sqlite.prepare(q);
      return stmt.all(...args);
    },
  } as SQL;
  const db = new Store(sql, (fn) => {
    const name = "s" + ++number;
    sqlite.exec("SAVEPOINT " + name);
    try {
      const result = fn();
      sqlite.exec("RELEASE " + name);
      return result;
    } catch (e) {
      sqlite.exec("ROLLBACK TO " + name);
      sqlite.exec("RELEASE " + name);
      throw e;
    }
  });
  db.migrate();
  return db;
}
export class Mock implements Provider {
  events = new Map<string, Observation>();
  writes = 0;
  beforeWrite?: () => Promise<void>;
  afterWrite?: () => Promise<void>;
  beforeBusy?: () => Promise<void>;
  uncertain = false;
  async busy() {
    await this.beforeBusy?.();
    return [];
  }
  async observe(i: EventIntent) {
    return this.events.get(i.id) ?? null;
  }
  async write(kind: string, i: EventIntent) {
    this.writes++;
    await this.beforeWrite?.();
    if (this.uncertain) throw Error("unacknowledged");
    this.events.set(i.id, {
      id: i.id,
      booking: i.booking,
      op: i.op,
      start: i.start,
      end: i.start + i.duration * 60000,
      email: i.guest.email,
      etag: "v" + this.writes,
      meet: "",
      location: i.physicalLocation ?? i.externalUrl,
      description: i.description,
      nativeConference: false,
      cancelled: kind === "cancel",
    });
    await this.afterWrite?.();
  }
}
export function fixture(path = ":memory:", collectStatistics = true) {
  const db = store(path);
  db.run(
    "INSERT INTO connections VALUES('google','synthetic','','1',?,'verified',0)",
    JSON.stringify([{ id: "destination", owner: true }]),
  );
  const { file } = db.config(),
    id = crypto.randomUUID(),
    link = defaultLink();
  link.enabled = true;
  link.notice = 0;
  link.horizon = 10;
  file.links.push({
    id,
    config: link,
    ...(collectStatistics ? {} : { statistics: false }),
  });
  file.host.paused = false;
  file.host.calendars.destination = "destination";
  file.host.schedule.weekly = Array.from({ length: 7 }, () => [[0, 1440]]);
  db.save(file, 1, "owner", "setup");
  const provider = new Mock(),
    ledger = new Ledger(
      db,
      random(),
      "https://example.invalid",
      async () => provider,
      async () => {},
    );
  const tomorrow = new Date();
  tomorrow.setUTCHours(10, 0, 0, 0);
  tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
  const input = (offset = 0): Mutation => ({
    kind: "create",
    link: id,
    revision: db.config().revision,
    request: crypto.randomUUID(),
    start: tomorrow.getTime() + offset * 60000,
    confirmed: true,
    guest: {
      name: "Sample Guest",
      email: "guest@example.invalid",
      locale: "en",
      zone: "UTC",
      note: "",
    },
  });
  return { db, provider, ledger, input, id };
}
