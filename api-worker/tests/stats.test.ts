import assert from "node:assert/strict";
import test from "node:test";
import { computePRsAndChase } from "../src/routes/command-center";
import { calcEstimated1RM, computeStrengthGrowth } from "../src/routes/stats";

test("calcEstimated1RM computes Epley 1RM and handles edge reps safely", () => {
  assert.equal(calcEstimated1RM(100, 1), 100);
  assert.equal(calcEstimated1RM(100, 10), 133.3);
  assert.equal(calcEstimated1RM(80, 5), 93.3);
  assert.equal(calcEstimated1RM(60, 40), 120); // capped at 30 reps
  assert.equal(calcEstimated1RM(0, 10), 0);
});

test("computeStrengthGrowth aggregates multi-day growth by upper/lower zone and top 3", () => {
  const res = computeStrengthGrowth([
    { motion_name: "卧推", motion_id: 1, motion_image: null, zone: "upper", date: "2026-10-01", day_max: 60 },
    { motion_name: "卧推", motion_id: 1, motion_image: "bench.png", zone: "upper", date: "2026-10-15", day_max: 75 },
    { motion_name: "卧推", motion_id: 1, motion_image: null, zone: "upper", date: "2026-11-01", day_max: 70 },

    { motion_name: "深蹲", motion_id: 2, motion_image: null, zone: "lower", date: "2026-10-02", day_max: 80 },
    { motion_name: "深蹲", motion_id: 2, motion_image: null, zone: "lower", date: "2026-10-10", day_max: 90 },
    { motion_name: "深蹲", motion_id: 2, motion_image: null, zone: "lower", date: "2026-11-05", day_max: 102.5 },

    // Only 2 days -> filtered out
    { motion_name: "推举", motion_id: 3, motion_image: null, zone: "upper", date: "2026-10-01", day_max: 30 },
    { motion_name: "推举", motion_id: 3, motion_image: null, zone: "upper", date: "2026-11-01", day_max: 45 },

    // No peak growth over first_kg -> filtered out
    { motion_name: "划船", motion_id: 4, motion_image: null, zone: "upper", date: "2026-10-01", day_max: 60 },
    { motion_name: "划船", motion_id: 4, motion_image: null, zone: "upper", date: "2026-10-10", day_max: 55 },
    { motion_name: "划船", motion_id: 4, motion_image: null, zone: "upper", date: "2026-10-20", day_max: 60 },
  ]);

  assert.equal(res.upper.length, 1);
  assert.equal(res.upper[0].motion_name, "卧推");
  assert.equal(res.upper[0].first_kg, 60);
  assert.equal(res.upper[0].peak_kg, 75);
  assert.equal(res.upper[0].last_kg, 70);
  assert.equal(res.upper[0].delta_kg, 15);
  assert.equal(res.upper[0].motion_image, "bench.png");

  assert.equal(res.lower.length, 1);
  assert.equal(res.lower[0].motion_name, "深蹲");
  assert.equal(res.lower[0].delta_kg, 22.5);
});

test("computePRsAndChase identifies current-month PRs and milestone chase candidates", () => {
  const res = computePRsAndChase(
    [
      // 卧推: broke previous max 80 in current month -> 82.5; also qualifies for chase (next 85, gap 2.5)
      { motion_name: "卧推", motion_id: 1, date: "2026-11-01", day_max: 75 },
      { motion_name: "卧推", motion_id: 1, date: "2026-11-20", day_max: 80 },
      { motion_name: "卧推", motion_id: 1, date: "2026-12-03", day_max: 82.5 },

      // 深蹲: peak 100 is before monthStart, current month 95 -> NOT a new PR; gap to 105 is 5 -> chase
      { motion_name: "深蹲", motion_id: 2, date: "2026-10-01", day_max: 90 },
      { motion_name: "深蹲", motion_id: 2, date: "2026-11-15", day_max: 100 },
      { motion_name: "深蹲", motion_id: 2, date: "2026-12-02", day_max: 95 },

      // 硬拉: first logged in current month -> new PR (previous_max_kg null, delta_kg null)
      { motion_name: "硬拉", motion_id: 3, date: "2026-12-01", day_max: 110 },
    ],
    "2026-12-01",
  );

  assert.equal(res.new_pr_count, 2);
  assert.deepEqual(
    res.new_prs.map((p) => ({ name: p.motion_name, pr: p.pr_kg, prev: p.previous_max_kg, delta: p.delta_kg })),
    [
      { name: "硬拉", pr: 110, prev: null, delta: null },
      { name: "卧推", pr: 82.5, prev: 80, delta: 2.5 },
    ],
  );

  assert.deepEqual(
    res.chase_list.map((c) => ({ name: c.motion_name, peak: c.peak_kg, next: c.next_milestone_kg, gap: c.gap_kg })),
    [
      { name: "卧推", peak: 82.5, next: 85, gap: 2.5 },
      { name: "深蹲", peak: 100, next: 105, gap: 5 },
    ],
  );
});
