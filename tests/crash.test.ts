import { test } from "node:test";
import assert from "node:assert/strict";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fixture, store, Mock } from "./support";
import { Ledger, type Mutation } from "../src/runtime/bookings";

for (const kind of ["create", "move", "cancel"] as const) {
  for (const phase of [
    "prepared",
    "intent",
    "remote_committed",
    "response",
    "local_rollback",
    "acknowledged",
  ] as const) {
    test(kind + " recovers twice after restart at " + phase, async (t) => {
      const dir = mkdtempSync(join(tmpdir(), "overlap-ledger-"));
      t.after(() => rmSync(dir, { recursive: true, force: true }));
      const original = join(dir, "live.db"),
        copy = join(dir, "restart.db");
      const { db, ledger, input, provider } = fixture(original);
      let m: Mutation = input();
      if (kind !== "create") {
        const previous = await ledger.submit(m, "guest", "status", () => {});
        const booking = ledger.booking(previous.id)!;
        m = {
          kind,
          booking: booking.id,
          version: booking.version,
          revision: 2,
          request: crypto.randomUUID(),
          link: booking.link,
          confirmed: true,
          ...(kind === "move" ? { start: booking.start + 120 * 60000 } : {}),
        };
      }
      const remote = new Mock();
      let saved = false;
      const snapshot = (point: string) => {
        if (saved || phase !== point) return;
        copyFileSync(original, copy);
        remote.events = structuredClone(provider.events);
        remote.writes = provider.writes;
        saved = true;
      };
      provider.beforeBusy = async () => snapshot("prepared");
      provider.beforeWrite = async () => snapshot("intent");
      provider.afterWrite = async () => snapshot("remote_committed");
      const observe = provider.observe.bind(provider);
      provider.observe = async (i) => {
        const row = await observe(i);
        if (ledger.operation(m.request)?.phase === "prepared")
          snapshot("prepared");
        else snapshot("response");
        return row;
      };
      if (phase === "local_rollback")
        db.run(
          "CREATE TRIGGER interrupt_ack BEFORE UPDATE OF phase ON ops WHEN NEW.phase='done' BEGIN SELECT RAISE(ABORT,'simulated interruption'); END",
        );
      const result = await ledger.submit(m, "guest", "status", () => {});
      if (phase === "local_rollback") {
        assert.equal(result.phase, "intent");
        db.run("DROP TRIGGER interrupt_ack");
        snapshot("local_rollback");
      }
      snapshot("acknowledged");
      assert.ok(saved);
      const writes = remote.writes;
      for (let restart = 0; restart < 2; restart++) {
        const reopened = store(copy),
          recovery = new Ledger(
            reopened,
            ledger.key,
            ledger.origin,
            async () => remote,
            async () => {},
          );
        await recovery.execute(m.request);
        const op = recovery.operation(m.request)!;
        const expected =
          phase === "prepared"
            ? "failed"
            : phase === "intent"
              ? "intent"
              : "done";
        assert.equal(op.phase, expected);
        const holds = recovery.holds(0, Date.now() + 10 * 86400000);
        const count =
          expected === "done"
            ? kind === "cancel"
              ? 0
              : 1
            : expected === "intent"
              ? kind === "move"
                ? 2
                : 1
              : kind === "create"
                ? 0
                : 1;
        assert.equal(holds.length, count);
        const replay = await recovery.submit(m, "guest", "status", () => {});
        assert.equal(replay.id, result.id);
        assert.equal(replay.phase, expected);
        assert.equal(remote.writes, writes);
        assert.equal(
          remote.events.size,
          kind === "create" && ["prepared", "intent"].includes(phase) ? 0 : 1,
        );
      }
    });
  }
}
