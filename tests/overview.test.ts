import { test } from "node:test";
import assert from "node:assert/strict";
import { overviewAgenda } from "../src/runtime/overview";
import { store } from "./support";

for (const [season, from, until] of [
  ["spring", "2027-03-27T23:00Z", "2027-03-28T22:00Z"],
  ["autumn", "2027-10-30T22:00Z", "2027-10-31T23:00Z"],
]) {
  test(
    "owner agenda uses half-open host days across the " +
      season +
      " clock change",
    () => {
      const db = store(),
        midnight = Date.parse(from),
        tomorrow = Date.parse(until);
      function seed(id: string, start: number, state = "confirmed") {
        db.run(
          "INSERT INTO bookings(id,link,version,state,start,duration,before,after,destination,event,guest,snapshot,salt,manage,status,etag,meet,ended) VALUES(?, 'link', 1, ?, ?,30,0,0,'dest',?,'{}',?,'','','','','',NULL)",
          id,
          state,
          start,
          id,
          JSON.stringify({ name: "Studio Loop", title: "Meeting" }),
        );
      }
      seed("ends-at-midnight", midnight - 30 * 60000);
      seed("carry-in", midnight - 15 * 60000);
      for (let i = 0; i < 12; i++) seed("day-" + i, midnight + i * 3600000);
      seed("last", tomorrow - 60000, "pending");
      seed("cancelled", midnight, "cancelled");
      seed("failed", tomorrow, "failed");
      seed("next", tomorrow, "needs_review");
      for (const id of ["ends-at-midnight", "day-4", "day-5"])
        db.run("INSERT INTO conference VALUES(?, 'failed', 1, 0)", id);
      db.run(
        "INSERT INTO ops(id,booking,kind,actor,fingerprint,target,revision,phase,due) VALUES('repair','day-4','repair','owner','',0,1,'intent',0)",
      );
      const result = overviewAgenda(db, midnight + 5 * 60000, "Europe/Rome");
      assert.equal(result.until, tomorrow);
      assert.equal(result.today.length, 14);
      assert.equal(result.today[0].id, "carry-in");
      assert.equal(result.today.at(-1)?.id, "last");
      assert.equal(result.next!.id, "next");
      assert.equal(result.firstReview, null);
      assert.equal(result.missingMeet, "day-5");
      assert.deepEqual(Object.keys(result.today[0]).sort(), [
        "duration",
        "id",
        "start",
        "state",
        "title",
      ]);
    },
  );
}
