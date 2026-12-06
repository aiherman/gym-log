/**
 * 领域常量、肌群/部位映射、打标白名单与通用纯函数（单一事实来源）
 */
import { safeJson } from "./http";

// ==================== 部位 & 肌群映射 ====================

/** 战况室 7 部位雷达 & 推荐映射 */
export const PART_KEYWORDS = {
  chest:    ["胸大肌"],
  back:     ["背阔肌", "大圆肌", "菱形肌", "斜方肌", "竖脊肌"],
  shoulder: ["三角肌"],
  arm:      ["肱二头肌", "肱三头肌", "前臂"],
  core:     ["腹直肌", "腹内外斜肌", "腹横肌", "深层肌群", "髂腰肌"],
  glutes:   ["臀大肌", "臀中肌", "臀小肌"],
  legs:     ["股四头肌", "腘绳肌", "小腿", "内收肌"],
} as const;

export type PartKey = keyof typeof PART_KEYWORDS;

export const PART_LABEL: Record<PartKey, string> = {
  chest: "胸",
  back: "背",
  shoulder: "肩",
  arm: "臂",
  core: "腹核心",
  glutes: "臀",
  legs: "腿",
};

export const ALL_PART_KEYS: PartKey[] = ["chest", "back", "shoulder", "arm", "core", "glutes", "legs"];

/** AI 排训目标部位 → 肌群列表 */
export const PART_TO_MUSCLES: Record<string, string[]> = {
  "胸": ["胸大肌", "三角肌前束", "肱三头肌"],
  "背": ["背阔肌", "大圆肌", "菱形肌", "斜方肌下束", "斜方肌上束", "竖脊肌"],
  "肩": ["三角肌前束", "三角肌中束", "三角肌后束", "斜方肌上束"],
  "手臂": ["肱二头肌", "肱三头肌", "前臂肌群"],
  "腹核心": ["腹直肌", "腹内外斜肌", "深层肌群"],
  "臀": ["臀大肌", "臀中肌"],
  "腿": ["股四头肌", "腘绳肌", "臀大肌", "小腿后侧肌群", "内收肌群", "髂腰肌"],
  "全身": ["胸大肌", "背阔肌", "股四头肌", "臀大肌", "三角肌前束", "腹直肌"],
};

/** 酸痛/伤病关键词 → 对应肌群 */
export const SORENESS_TO_MUSCLES: Record<string, string[]> = {
  "胸": ["胸大肌"],
  "背": ["背阔肌", "大圆肌", "菱形肌", "斜方肌上束", "斜方肌下束"],
  "肩": ["三角肌前束", "三角肌中束", "三角肌后束"],
  "手臂": ["肱二头肌", "肱三头肌"],
  "腿": ["股四头肌", "腘绳肌", "小腿后侧肌群"],
  "臀": ["臀大肌", "臀中肌"],
  "腰": ["竖脊肌", "深层肌群"],
  "腘绳肌": ["腘绳肌"],
  "股四头肌": ["股四头肌"],
};

/** 教练课匹配：目标部位 → 精确 body_part 白名单 */
export const PART_ALIAS: Record<string, string[]> = {
  "胸":     ["胸大肌", "胸部"],
  "背":     ["背阔肌", "大圆肌", "菱形肌", "斜方肌", "斜方肌上束", "斜方肌下束", "竖脊肌", "背部"],
  "肩":     ["三角肌", "三角肌前束", "三角肌中束", "三角肌后束", "肩部", "肩袖"],
  "手臂":   ["肱二头肌", "肱三头肌", "前臂", "前臂肌群"],
  "腹核心": ["腹直肌", "腹内外斜肌", "腹横肌", "腹部", "核心", "髂腰肌", "深层肌群"],
  "臀":     ["臀大肌", "臀中肌", "臀小肌", "臀部"],
  "腿":     ["股四头肌", "腘绳肌", "小腿后侧肌群", "小腿", "胫骨前肌", "胫骨", "内收肌群", "内收肌", "腿部"],
  "全身":   ["全身"],
};

// 上下肢判定关键词（统一口径：竖脊肌归入背部/上肢，与 PART_KEYWORDS.back / PART_ALIAS["背"] 一致）
export const UPPER_KEYWORDS = ["胸大肌", "背阔肌", "大圆肌", "菱形肌", "斜方肌", "三角肌", "肱二头肌", "肱三头肌", "前臂", "竖脊肌"];
export const LOWER_KEYWORDS = ["股四头肌", "腘绳肌", "臀大肌", "臀中肌", "臀小肌", "小腿", "内收肌", "胫骨"];

const UPPER_ZONE = new Set<string>([
  ...PART_ALIAS["胸"], ...PART_ALIAS["背"], ...PART_ALIAS["肩"], ...PART_ALIAS["手臂"],
]);
const CORE_ZONE = new Set<string>([...PART_ALIAS["腹核心"]]);
const LOWER_ZONE = new Set<string>([...PART_ALIAS["臀"], ...PART_ALIAS["腿"]]);
const UPPER_PARTS = new Set(["胸", "背", "肩", "手臂"]);
const LOWER_PARTS = new Set(["臀", "腿"]);
const UPPER_TITLE_KW = ["胸", "背", "肩", "臂", "上肢"];
const LOWER_TITLE_KW = ["腿", "臀", "下肢", "深蹲", "硬拉"];

export function bodyPartToKey(bodyPart: string): PartKey | null {
  for (const k of ALL_PART_KEYS) {
    for (const kw of PART_KEYWORDS[k]) {
      if (bodyPart.includes(kw)) return k;
    }
  }
  return null;
}

export function zoneOfBodyPart(bp: string): "upper" | "core" | "lower" | "other" {
  if (UPPER_ZONE.has(bp)) return "upper";
  if (LOWER_ZONE.has(bp)) return "lower";
  if (CORE_ZONE.has(bp)) return "core";
  for (const kw of UPPER_ZONE) if (bp.includes(kw)) return "upper";
  for (const kw of LOWER_ZONE) if (bp.includes(kw)) return "lower";
  for (const kw of CORE_ZONE) if (bp.includes(kw)) return "core";
  return "other";
}

export function goalMainZone(goals: string[]): "upper" | "lower" | "mixed" | "core" {
  const hasUpper = goals.some((g) => UPPER_PARTS.has(g));
  const hasLower = goals.some((g) => LOWER_PARTS.has(g));
  const hasCore = goals.some((g) => g === "腹核心");
  if (hasUpper && !hasLower) return "upper";
  if (hasLower && !hasUpper) return "lower";
  if (hasCore && !hasUpper && !hasLower) return "core";
  return "mixed";
}

export function titleZone(planPart: string | null, planTitle: string | null): "upper" | "lower" | "mixed" | "unknown" {
  const text = [planPart, planTitle].filter(Boolean).join(" ");
  if (!text) return "unknown";
  const hitUpper = UPPER_TITLE_KW.some((kw) => text.includes(kw));
  const hitLower = LOWER_TITLE_KW.some((kw) => text.includes(kw));
  if (hitUpper && hitLower) return "mixed";
  if (hitUpper) return "upper";
  if (hitLower) return "lower";
  return "unknown";
}

/** 生成用于统计 SQL 的 upper/lower/other 归属表达式 */
export function zoneSqlExpr(eAlias = "e"): string {
  const upperLike = UPPER_KEYWORDS.map((k) => `${eAlias}.primary_muscles LIKE '%${k}%'`).join(" OR ");
  const lowerLike = LOWER_KEYWORDS.map((k) => `${eAlias}.primary_muscles LIKE '%${k}%'`).join(" OR ");
  return `CASE
    WHEN (${upperLike}) AND NOT (${lowerLike}) THEN 'upper'
    WHEN (${lowerLike}) AND NOT (${upperLike}) THEN 'lower'
    WHEN (${upperLike}) AND (${lowerLike}) THEN
      CASE WHEN INSTR(${eAlias}.primary_muscles, '股四头肌') > 0
              OR INSTR(${eAlias}.primary_muscles, '臀大肌') > 0
              OR INSTR(${eAlias}.primary_muscles, '腘绳肌') > 0
        THEN 'lower' ELSE 'upper' END
    ELSE 'other' END`;
}

/** JS 侧上下肢归属判定（与 zoneSqlExpr 完全同口径，避免 SQL 逐行 54x LIKE 扫描） */
export function classifyPrimaryMusclesZone(
  primaryMuscles: string | null | undefined,
): "upper" | "lower" | "other" {
  if (!primaryMuscles) return "other";
  const hasUpper = UPPER_KEYWORDS.some((k) => primaryMuscles.includes(k));
  const hasLower = LOWER_KEYWORDS.some((k) => primaryMuscles.includes(k));
  if (hasUpper && !hasLower) return "upper";
  if (hasLower && !hasUpper) return "lower";
  if (hasUpper && hasLower) {
    return primaryMuscles.includes("股四头肌") ||
      primaryMuscles.includes("臀大肌") ||
      primaryMuscles.includes("腘绳肌")
      ? "lower"
      : "upper";
  }
  return "other";
}

// ==================== NASM OPT 阶段 ====================

export type Stage = "P1" | "P2" | "P3" | "P4" | "P5";

export interface StageConfig {
  name: string;
  main: { default_sets: number; sets: [number, number]; reps: [number, number]; rest_s: [number, number]; tempo: string };
  aux: { default_sets: number; sets: [number, number]; reps: [number, number]; rest_s: [number, number]; tempo: string };
  warmup: { sets: number; duration_s: number; rest_s: number };
  recovery: { sets: number; duration_s: number };
  load_pct_of_max: number;
}

export const NASM_STAGES: Record<Stage, StageConfig> = {
  P1: {
    name: "稳定耐力",
    main:     { default_sets: 2, sets: [1, 3], reps: [12, 20], rest_s: [30, 60], tempo: "4-2-1" },
    aux:      { default_sets: 1, sets: [1, 2], reps: [12, 20], rest_s: [30, 60], tempo: "4-2-1" },
    warmup:   { sets: 1, duration_s: 30, rest_s: 30 },
    recovery: { sets: 1, duration_s: 30 },
    load_pct_of_max: 0.50,
  },
  P2: {
    name: "力量耐力",
    main:     { default_sets: 3, sets: [2, 3], reps: [8, 12],  rest_s: [60, 90],  tempo: "2-0-2" },
    aux:      { default_sets: 1, sets: [1, 2], reps: [10, 12], rest_s: [30, 60],  tempo: "2-0-2" },
    warmup:   { sets: 1, duration_s: 30, rest_s: 30 },
    recovery: { sets: 1, duration_s: 30 },
    load_pct_of_max: 0.70,
  },
  P3: {
    name: "肌肉发展",
    main:     { default_sets: 3, sets: [2, 4], reps: [10, 12], rest_s: [60, 90],  tempo: "2-0-2" },
    aux:      { default_sets: 1, sets: [1, 2], reps: [10, 12], rest_s: [45, 90],  tempo: "2-0-2" },
    warmup:   { sets: 1, duration_s: 30, rest_s: 30 },
    recovery: { sets: 1, duration_s: 30 },
    load_pct_of_max: 0.85,
  },
  P4: {
    name: "最大力量",
    main:     { default_sets: 4, sets: [3, 5], reps: [3, 5],   rest_s: [120, 300], tempo: "X-0-X" },
    aux:      { default_sets: 2, sets: [1, 3], reps: [6, 8],   rest_s: [60, 120],  tempo: "2-0-X" },
    warmup:   { sets: 2, duration_s: 30, rest_s: 30 },
    recovery: { sets: 1, duration_s: 30 },
    load_pct_of_max: 0.95,
  },
  P5: {
    name: "爆发力",
    main:     { default_sets: 3, sets: [3, 5], reps: [3, 5],   rest_s: [120, 180], tempo: "X-0-X" },
    aux:      { default_sets: 1, sets: [1, 2], reps: [8, 10],  rest_s: [30, 60],   tempo: "X-0-X" },
    warmup:   { sets: 2, duration_s: 30, rest_s: 30 },
    recovery: { sets: 1, duration_s: 30 },
    load_pct_of_max: 0.85,
  },
};

export const STAGE_KEYWORDS: Record<string, string[]> = {
  P1: ["稳定", "耐力", "康复"],
  P2: ["力量耐力", "基础"],
  P3: ["肌肉发展", "增肌", "塑形", "肌肥大"],
  P4: ["最大力量", "力量"],
  P5: ["爆发", "运动表现"],
};

// ==================== 打标枚举白名单 ====================

export const MUSCLE_ENUM = [
  "胸大肌", "肱三头肌", "肱二头肌", "前臂肌群",
  "三角肌前束", "三角肌中束", "三角肌后束",
  "斜方肌上束", "斜方肌下束", "背阔肌", "大圆肌", "菱形肌", "竖脊肌",
  "腹直肌", "腹内外斜肌", "深层肌群", "髂腰肌",
  "臀大肌", "臀中肌", "股四头肌", "腘绳肌", "小腿后侧肌群", "胫骨前肌",
  "内收肌群", "颈部肌群", "全身",
];

export const EQUIPMENT_ENUM = [
  "自重", "哑铃", "杠铃", "壶铃", "史密斯", "龙门架", "绳索", "TRX", "悬挂带", "弹力带",
  "药球", "平衡软垫", "泡沫轴", "按摩球", "瑜伽垫", "跳箱", "单杠", "双杠",
  "腿举机", "坐姿推胸机", "坐姿划船机", "高位下拉机", "罗马椅", "滑轮", "地雷管",
];

export const MOVEMENT_ENUM = [
  "squat", "hinge", "lunge", "push_horizontal", "push_vertical",
  "pull_horizontal", "pull_vertical", "carry", "rotation", "anti_rotation",
  "isolation", "mobility", "cardio", "other",
];

export const CATEGORY_ENUM = [
  "strength", "hypertrophy", "mobility", "activation", "stability", "cardio", "recovery", "assessment",
];

// ==================== 通用解析工具 ====================

/**
 * 解析字符串数组字段（支持 D1 中的 JSON 数组字符串，如 '["哑铃","杠铃"]'，
 * 并兼容历史逗号/斜杠分隔字符串）。
 */
export function parseJsonArray(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return raw.map((x) => String(x).trim()).filter(Boolean);
  }
  if (typeof raw !== "string") return [];
  const trimmed = raw.trim();
  if (!trimmed) return [];
  if (trimmed.startsWith("[")) {
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        return parsed.map((x) => String(x).trim()).filter(Boolean);
      }
    } catch {
      // 非合法 JSON 时降级按分隔符拆分
    }
  }
  return trimmed.split(/[,，、/]/).map((s) => s.trim()).filter(Boolean);
}

export function parseInterval(raw: string | null | undefined): [number | null, number | null] {
  if (!raw) return [null, null];
  const m = String(raw).match(/(\d+)(?:-(\d+))?/);
  if (!m) return [null, null];
  const minS = parseInt(m[1], 10);
  const maxS = m[2] ? parseInt(m[2], 10) : minS;
  return [minS, maxS];
}

const GOAL_KW = new Set(["增肌", "减脂", "塑形", "康复", "肌肉发展", "肌肉力量", "力量耐力", "速度力量", "稳定耐力", "复合塑形", "精准塑形", "综合塑形"]);
const PART_KW = new Set([
  "胸", "背", "肩", "腿", "臂", "臀", "腹", "核心", "全身", "上肢", "下肢",
  "胸部", "背部", "肩部", "腿部", "手臂", "臀部", "腹部",
  "胸背", "肩背", "腿肩", "腿背", "臀肩", "臀背", "臀胸", "臀腿", "肩胸",
  "上肢拉", "上肢推", "下肢拉", "下肢推", "上肢垂直推拉", "上肢混合推拉",
  "下拉上推", "下推上拉", "下肢推拉", "全身拉", "全身推",
]);

export function parsePlanTitle(title: string | null): [string | null, string | null, string | null, string | null] {
  if (!title) return [null, null, null, null];
  let series: string | null = null;
  let rest = title;
  const idx = title.indexOf("：") >= 0 ? title.indexOf("：") : title.indexOf(":");
  if (idx > 0) {
    series = title.slice(0, idx).trim();
    rest = title.slice(idx + 1).trim();
  }
  const parts = rest.split(/[-—・‧]/).map((s) => s.trim()).filter(Boolean);
  let goal: string | null = null;
  let part: string | null = null;
  let loadType: string | null = null;
  for (const p of parts) {
    if (GOAL_KW.has(p)) goal = p;
    else if (p.includes("负载") || p.includes("负荷") || p.includes("组")) loadType = loadType ? `${loadType}/${p}` : p;
    else if (PART_KW.has(p)) part = p;
    else loadType = loadType ? `${loadType}/${p}` : p;
  }
  if (!goal && series && GOAL_KW.has(series)) goal = series;
  return [series, goal, part, loadType];
}

export function extractText(resp: unknown): string {
  if (typeof resp === "string") return resp;
  const r = resp as Record<string, any> | null;
  if (typeof r?.response === "string") return r.response;
  if (typeof r?.choices?.[0]?.message?.content === "string") return r.choices[0].message.content;
  try {
    return JSON.stringify(resp);
  } catch {
    return String(resp);
  }
}

export function extractJson(text: unknown): any {
  if (typeof text !== "string") return null;
  try {
    return JSON.parse(text);
  } catch {}
  const fence = text.match(/```(?:json)?\s*([\s\S]+?)```/);
  if (fence) {
    try {
      return JSON.parse(fence[1]);
    } catch {}
  }
  const objMatch = text.match(/\{[\s\S]*\}/);
  if (objMatch) {
    try {
      return JSON.parse(objMatch[0]);
    } catch {}
  }
  return null;
}

export function inflateExercise(r: Record<string, any>) {
  return {
    ...r,
    primary_muscles: safeJson(r.primary_muscles),
    secondary_muscles: safeJson(r.secondary_muscles),
    equipment: safeJson(r.equipment),
  };
}
