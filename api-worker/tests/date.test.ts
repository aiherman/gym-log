import assert from "node:assert/strict";
import test from "node:test";
import { calcStreak, dateOffsetBjt, formatUtcSqlDatetime, monthStartBjt, monthsAgoBjt, todayBjt } from "../src/lib/date";

test("BJT date helpers handle UTC midnight crossing accurately (UTC 17:00 = BJT next day 01:00)", () => {
  const utc17 = new Date("2026-08-15T17:00:00.000Z"); // 2026-08-16 01:00 BJT
  assert.equal(todayBjt(utc17), "2026-08-16");
  assert.equal(dateOffsetBjt(-1, utc17), "2026-08-15");
  assert.equal(dateOffsetBjt(-6, utc17), "2026-08-10");
  assert.equal(monthStartBjt(utc17), "2026-08-01");
  assert.equal(monthsAgoBjt(6, utc17), "2026-02-16");
});

test("formatUtcSqlDatetime formats SQLite compatible UTC datetime", () => {
  const d = new Date("2026-08-28T12:34:56.789Z");
  assert.equal(formatUtcSqlDatetime(d), "2026-08-28 12:34:56");
});

test("calcStreak computes current and longest streaks accurately", () => {
  assert.deepEqual(calcStreak([], "2026-08-28"), { currentStreak: 0, longestStreak: 0 });

  // Trained today + yesterday + day before
  assert.deepEqual(
    calcStreak(["2026-08-20", "2026-08-21", "2026-08-22", "2026-08-23", "2026-08-26", "2026-08-27", "2026-08-28"], "2026-08-28"),
    { currentStreak: 3, longestStreak: 4 },
  );

  // Trained yesterday (not yet today) keeps streak alive
  assert.deepEqual(
    calcStreak(["2026-08-26", "2026-08-27"], "2026-08-28"),
    { currentStreak: 2, longestStreak: 2 },
  );

  // Gap >= 2 days resets currentStreak to 0
  assert.deepEqual(
    calcStreak(["2026-08-24", "2026-08-25"], "2026-08-28"),
    { currentStreak: 0, longestStreak: 2 },
  );

  // Duplicate dates do not inflate streak
  assert.deepEqual(
    calcStreak(["2026-08-27", "2026-08-27", "2026-08-28"], "2026-08-28"),
    { currentStreak: 2, longestStreak: 2 },
  );
});
