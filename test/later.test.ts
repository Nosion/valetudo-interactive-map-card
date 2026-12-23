import assert from "node:assert/strict";
import { test } from "node:test";
import { describe, inHours, nextTime } from "../src/later.ts";

const at = (text: string) => new Date(text).getTime();
test("the next 07:00 is today before it, tomorrow after it", () => {
  assert.equal(nextTime("07:00", at("2026-05-04T06:59:30")), at("2026-05-04T07:00:00") / 1000);
  assert.equal(nextTime("07:00", at("2026-05-04T07:00:00")), at("2026-05-05T07:00:00") / 1000);
  assert.equal(nextTime("00:15", at("2026-12-31T23:50:00")), at("2027-01-01T00:15:00") / 1000);
  assert.equal(nextTime("", 0), undefined);
});
test("hours from now land on a whole minute, never early", () => {
  assert.equal(inHours(1, at("2026-05-04T06:10:01")), at("2026-05-04T07:11:00") / 1000);
  assert.equal(inHours(2, at("2026-05-04T06:10:00")), at("2026-05-04T08:10:00") / 1000);
});
test("says today or tomorrow", () => {
  const now = at("2026-12-31T22:00:00");
  assert.equal(describe(at("2026-12-31T23:05:00") / 1000, now), "today at 23:05");
  assert.equal(describe(at("2027-01-01T00:05:00") / 1000, now), "tomorrow at 00:05");
});
