import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes, scryptSync } from "node:crypto";
import { readFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";

test(
  "host alarm observes a durable uncertain focus intent without a duplicate write",
  { timeout: 45000 },
  async (t) => {
    const origin = "http://127.0.0.1:8787",
      password = randomBytes(18).toString("base64url"),
      salt = randomBytes(16);
    const verifier = [
      "scrypt1",
      salt.toString("base64url"),
      scryptSync(password, salt, 32, {
        N: 32768,
        r: 8,
        p: 3,
        maxmem: 67108864,
      }).toString("base64url"),
    ].join(".");
    const dir = await mkdtemp(join(tmpdir(), "overlap-focus-alarm-"));
    const worker = await readFile(".build/worker.js", "utf8");
    const mf = new Miniflare(
      convertV4MiniflareOptions({
        name: "focus-alarm",
        host: "127.0.0.1",
        port: 0,
        cf: {},
        modules: true,
        script: worker,
        compatibilityDate: "2026-12-01",
        compatibilityFlags: ["nodejs_compat"],
        unsafeInspectDurableObjects: true,
        durableObjectsPersist: dir,
        durableObjects: { HOST: { className: "HostObject", useSQLite: true } },
        bindings: {
          PUBLIC_ORIGIN: origin,
          OWNER_VERIFIER: verifier,
          CAPABILITY_KEY: "s".repeat(43),
          CREDENTIAL_KEY: "s".repeat(43),
          LOCAL_FIXTURES: "true",
        },
      }),
    );
    t.after(async () => {
      await mf.dispose();
      await rm(dir, { recursive: true, force: true });
    });
    const send = (path, body, session = {}) =>
      mf.dispatchFetch(origin + "/api/v1" + path, {
        method: body === undefined ? "GET" : "POST",
        headers: {
          Origin: origin,
          "Content-Type": "application/json",
          ...session,
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    const login = await send("/login", { password });
    assert.equal(login.status, 200);
    const session = {
      Cookie: login.headers.get("set-cookie").split(";")[0],
      "X-CSRF": (await login.json()).csrf,
    };
    const json = async (path, body) => {
      const response = await send(path, body, session);
      const value = await response.json();
      assert.equal(response.status, 200, JSON.stringify(value));
      return value;
    };
    await json("/admin/fixture", {});
    let state = await json("/admin/state");
    let file = await json("/admin/export");
    const source = state.health.find((item) => item.provider === "google")
      .sources[0].id;
    file.host.calendars.google = [source];
    file.host.calendars.destination = source;
    await json("/admin/config", { revision: state.revision, dry: false, file });
    state = await json("/admin/state");
    await json("/admin/focus/coverage", { revision: state.revision });
    state = await json("/admin/state");
    file = await json("/admin/export");
    file.host.focus.enabled = true;
    file.host.focus.destination = { provider: "google", id: source };
    file.host.focus.weekly = Array.from({ length: 7 }, () => [[0, 1440]]);
    await json("/admin/config", { revision: state.revision, dry: false, file });
    const tomorrow = new Date();
    tomorrow.setUTCHours(10, 0, 0, 0);
    tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
    const start = tomorrow.getTime();
    const availability = await json("/admin/tools/get_focus_availability", {
      from: start,
      to: start + 3600000,
      duration: 30,
    });
    const request = crypto.randomUUID();
    const created = await json("/admin/tools/create_focus_block", {
      start,
      duration: 30,
      revision: availability.revision,
      request,
    });
    assert.equal(created.block.state, "confirmed");
    const db = await mf.unsafeGetDurableObjectStorage(
      "focus-alarm",
      "HostObject",
      { name: "installation" },
    );
    // Model interruption after dispatch: the recorded event survives while the
    // durable operation remains uncertain. The real Durable Object alarm runs.
    await db.exec(
      "UPDATE focus_ops SET phase='intent',due=0 WHERE id=?",
      request,
    );
    await db.exec(
      "UPDATE focus_blocks SET state='pending' WHERE id=?",
      created.block.id,
    );
    const deadline = Date.now() + 25000;
    let phase = "intent";
    while (Date.now() < deadline && phase !== "done") {
      await new Promise((resolve) => setTimeout(resolve, 500));
      phase = (
        await db.exec("SELECT phase FROM focus_ops WHERE id=?", request)
      )[0].phase;
    }
    assert.equal(phase, "done");
    assert.equal(
      (
        await db.exec(
          "SELECT state FROM focus_blocks WHERE id=?",
          created.block.id,
        )
      )[0].state,
      "confirmed",
    );
    assert.equal(
      (await db.exec("SELECT count(*) AS count FROM fixture_focus_events"))[0]
        .count,
      1,
    );
    for (let i = 0; i < 55; i++)
      await db.exec(
        "INSERT INTO focus_blocks(id,version,state,start,duration,before,after,provider,account,calendar,source,event,title,objective,created) VALUES(?,1,'confirmed',?,30,0,0,'google','synthetic','calendar','source',?,'Focus','',?)",
        crypto.randomUUID(),
        Date.now() - 86400000 + i * 60000,
        crypto.randomUUID(),
        Date.now() - 86400000,
      );
    const upcoming = await json("/admin/focus/upcoming", {
      limit: 50,
      offset: 0,
    });
    assert.ok(upcoming.items.some((item) => item.id === created.block.id));
  },
);
