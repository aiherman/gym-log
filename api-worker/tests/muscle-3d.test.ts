import assert from "node:assert/strict";
import test from "node:test";
import { aggregateMuscle3DStates, resolveMuscle3DIds } from "../src/lib/muscle-3d";

test("resolveMuscle3DIds maps fine-grained Chinese muscles and falls back by longest substring", () => {
  assert.deepEqual(resolveMuscle3DIds("三角肌前束"), ["deltoid_anterior"]);
  assert.deepEqual(resolveMuscle3DIds("三角肌中束"), ["deltoid_lateral"]);
  assert.deepEqual(resolveMuscle3DIds("三角肌后束"), ["deltoid_posterior"]);
  assert.deepEqual(resolveMuscle3DIds("斜方肌上束"), ["trapezius_upper"]);
  assert.deepEqual(resolveMuscle3DIds("斜方肌下束"), ["trapezius_lower", "trapezius_middle"]);
  assert.deepEqual(resolveMuscle3DIds("背阔肌"), ["latissimus_dorsi"]);
  assert.deepEqual(resolveMuscle3DIds("股四头肌"), [
    "rectus_femoris",
    "vastus_lateralis",
    "vastus_medialis",
    "vastus_intermedius",
  ]);
  assert.deepEqual(resolveMuscle3DIds("腹直肌"), ["rectus_abdominis_upper", "rectus_abdominis_lower"]);
  // Substring matching: "斜方肌下束（左侧）" should hit "斜方肌下束" rather than generic "斜方肌"
  assert.deepEqual(resolveMuscle3DIds("斜方肌下束（左侧）"), ["trapezius_lower", "trapezius_middle"]);
  assert.deepEqual(resolveMuscle3DIds("未知肌群"), []);
});

test("aggregateMuscle3DStates combines primary/secondary volume, body_load, days_since, and recent exercises", () => {
  const res = aggregateMuscle3DStates({
    today: "2026-12-05",
    weekActionRows: [
      {
        primary_muscles: '["胸大肌"]',
        secondary_muscles: '["三角肌前束","肱三头肌"]',
        n: 2,
      },
    ],
    weekBodyLoadRows: [
      { body_part: "胸部", level: "high", n: 1 },
    ],
    histActionRows: [
      { primary_muscles: '["三角肌前束"]', last_date: "2026-12-03" },
      { primary_muscles: '["背阔肌"]', last_date: "2026-11-25" },
    ],
    histBodyLoadRows: [
      { body_part: "胸部", last_date: "2026-12-04" },
      { body_part: "背阔肌", last_date: "2026-11-28" },
    ],
    recentExerciseRows: [
      { motion_name: "杠铃平板卧推", primary_muscles: '["胸大肌"]', last_date: "2026-12-04" },
      { motion_name: "哑铃上斜卧推", primary_muscles: '["胸大肌"]', last_date: "2026-12-01" },
      { motion_name: "杠铃平板卧推", primary_muscles: '["胸大肌"]', last_date: "2026-11-30" },
      { motion_name: "蝴蝶机夹胸", primary_muscles: '["胸大肌"]', last_date: "2026-11-28" },
      { motion_name: "俯卧撑", primary_muscles: '["胸大肌"]', last_date: "2026-11-20" },
      { motion_name: "绳索夹胸", primary_muscles: '["胸大肌"]', last_date: "2026-11-18" },
    ],
  });

  // 胸大肌: primary 2*2=4 + body_load high 3*1=3 => 7
  assert.equal(res.pec_major_mid.volume_7d, 7);
  assert.equal(res.pec_major_mid.days_since, 1);
  assert.equal(res.pec_major_mid.last_date, "2026-12-04");
  assert.deepEqual(res.pec_major_mid.recent_exercises, [
    "杠铃平板卧推",
    "哑铃上斜卧推",
    "蝴蝶机夹胸",
    "俯卧撑",
  ]);

  // 三角肌前束: secondary 0.6*2=1.2; last_date 2026-12-03 => 2 days_since
  assert.equal(res.deltoid_anterior.volume_7d, 1.2);
  assert.equal(res.deltoid_anterior.days_since, 2);

  // 背阔肌: histAction 2026-11-25, histBodyLoad 2026-11-28 => most recent 2026-11-28 (7 days_since)
  assert.equal(res.latissimus_dorsi.days_since, 7);
  assert.equal(res.latissimus_dorsi.last_date, "2026-11-28");
});
