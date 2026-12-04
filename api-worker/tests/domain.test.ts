import assert from "node:assert/strict";
import test from "node:test";
import {
  LOWER_KEYWORDS,
  UPPER_KEYWORDS,
  bodyPartToKey,
  extractJson,
  extractText,
  goalMainZone,
  parseInterval,
  parseJsonArray,
  parsePlanTitle,
  titleZone,
  zoneOfBodyPart,
  zoneSqlExpr,
} from "../src/lib/domain";

test("parseJsonArray handles JSON array strings, comma strings, and edge cases", () => {
  assert.deepEqual(parseJsonArray('["哑铃","杠铃"]'), ["哑铃", "杠铃"]);
  assert.deepEqual(parseJsonArray('  ["胸大肌", "三角肌前束"]  '), ["胸大肌", "三角肌前束"]);
  assert.deepEqual(parseJsonArray(["自重", " 壶铃 "]), ["自重", "壶铃"]);
  assert.deepEqual(parseJsonArray("哑铃,杠铃、绳索/龙门架"), ["哑铃", "杠铃", "绳索", "龙门架"]);
  assert.deepEqual(parseJsonArray("[broken json, 哑铃]"), ["[broken json", "哑铃]"]);
  assert.deepEqual(parseJsonArray(null), []);
  assert.deepEqual(parseJsonArray(""), []);
});

test("bodyPartToKey and zoneOfBodyPart map muscles consistently", () => {
  assert.equal(bodyPartToKey("胸大肌"), "chest");
  assert.equal(bodyPartToKey("竖脊肌"), "back");
  assert.equal(bodyPartToKey("股四头肌"), "legs");
  assert.equal(zoneOfBodyPart("竖脊肌"), "upper");
  assert.equal(zoneOfBodyPart("臀大肌"), "lower");
  assert.equal(zoneOfBodyPart("腹直肌"), "core");
});

test("zoneSqlExpr classifies erector spinae as upper body rather than lower body", () => {
  assert.equal(UPPER_KEYWORDS.includes("竖脊肌"), true);
  assert.equal(LOWER_KEYWORDS.includes("竖脊肌"), false);

  const sql = zoneSqlExpr("e");
  assert.match(sql, /%竖脊肌%/);
  assert.equal((sql.match(/竖脊肌/g) || []).length, 3);
  const firstWhen = sql.split("THEN 'upper'")[0];
  assert.ok(firstWhen.split("AND NOT")[0].includes("e.primary_muscles LIKE '%竖脊肌%'"));
  assert.ok(!firstWhen.split("AND NOT")[1].includes("竖脊肌"));
});

test("goalMainZone and titleZone identify upper/lower/mixed training intents", () => {
  assert.equal(goalMainZone(["胸", "背"]), "upper");
  assert.equal(goalMainZone(["臀", "腿"]), "lower");
  assert.equal(goalMainZone(["胸", "腿"]), "mixed");
  assert.equal(goalMainZone(["腹核心"]), "core");

  assert.equal(titleZone("胸背", "增肌：胸背-超级组"), "upper");
  assert.equal(titleZone("臀腿", "塑形：臀腿"), "lower");
  assert.equal(titleZone("臀胸", "全身混合"), "mixed");
  assert.equal(titleZone(null, null), "unknown");
});

test("parseInterval and parsePlanTitle parse raw supermonkey formats", () => {
  assert.deepEqual(parseInterval("60-90"), [60, 90]);
  assert.deepEqual(parseInterval("45s"), [45, 45]);
  assert.deepEqual(parseInterval(null), [null, null]);

  assert.deepEqual(parsePlanTitle("增肌：胸-双杠臂屈伸-复合组"), ["增肌", "增肌", "胸", "双杠臂屈伸/复合组"]);
  assert.deepEqual(parsePlanTitle(null), [null, null, null, null]);
});

test("extractText and extractJson handle plain JSON, markdown fences, and wrapped responses", () => {
  assert.equal(extractText("hello"), "hello");
  assert.equal(extractText({ response: '{"a":1}' }), '{"a":1}');
  assert.equal(extractText({ choices: [{ message: { content: '{"b":2}' } }] }), '{"b":2}');

  assert.deepEqual(extractJson('{"ok":true}'), { ok: true });
  assert.deepEqual(extractJson('Here is result:\n```json\n{"stage":"P3"}\n```'), { stage: "P3" });
  assert.deepEqual(extractJson('prefix {"x": 42} suffix'), { x: 42 });
  assert.equal(extractJson("not json"), null);
});
