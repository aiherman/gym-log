/**
 * 细粒度 3D 肌肉映射与状态聚合（对接 body-model-contract.json 的 67 个解剖肌群 ID）
 */
import { parseJsonArray } from "./domain";

export const CN_MUSCLE_TO_3D_IDS: Record<string, readonly string[]> = {
  // 胸部
  "胸大肌上部": ["pec_major_upper"],
  "上胸": ["pec_major_upper"],
  "胸大肌中部": ["pec_major_mid"],
  "中胸": ["pec_major_mid"],
  "胸大肌下部": ["pec_major_lower"],
  "下胸": ["pec_major_lower"],
  "胸大肌": ["pec_major_upper", "pec_major_mid", "pec_major_lower"],
  "胸部": ["pec_major_upper", "pec_major_mid", "pec_major_lower"],
  "胸": ["pec_major_upper", "pec_major_mid", "pec_major_lower"],

  // 肩部 & 肩袖
  "三角肌前束": ["deltoid_anterior"],
  "三角肌中束": ["deltoid_lateral"],
  "三角肌后束": ["deltoid_posterior"],
  "三角肌": ["deltoid_anterior", "deltoid_lateral", "deltoid_posterior"],
  "肩部": ["deltoid_anterior", "deltoid_lateral", "deltoid_posterior"],
  "肩": ["deltoid_anterior", "deltoid_lateral", "deltoid_posterior"],
  "肩袖": ["supraspinatus", "infraspinatus", "teres_minor", "subscapularis"],

  // 背部 & 肩胛带
  "背阔肌": ["latissimus_dorsi"],
  "大圆肌": ["teres_major"],
  "菱形肌": ["rhomboid_major"],
  "斜方肌上束": ["trapezius_upper"],
  "斜方肌中束": ["trapezius_middle"],
  "斜方肌下束": ["trapezius_lower", "trapezius_middle"],
  "斜方肌": ["trapezius_upper", "trapezius_middle", "trapezius_lower"],
  "竖脊肌": ["erector_spinae_upper", "erector_spinae_lower"],
  "下背": ["erector_spinae_upper", "erector_spinae_lower"],
  "腰": ["erector_spinae_upper", "erector_spinae_lower"],
  "前锯肌": ["serratus_anterior"],
  "背部": ["latissimus_dorsi", "trapezius_middle", "trapezius_lower", "rhomboid_major", "teres_major", "erector_spinae_upper", "erector_spinae_lower"],
  "背": ["latissimus_dorsi", "trapezius_middle", "trapezius_lower", "rhomboid_major", "teres_major", "erector_spinae_upper", "erector_spinae_lower"],

  // 手臂
  "肱二头肌": ["biceps_long_head", "biceps_short_head", "brachialis"],
  "肱三头肌": ["triceps_long_head", "triceps_lateral_head", "triceps_medial_head"],
  "前臂肌群": ["forearm_flexors", "forearm_extensors", "brachioradialis"],
  "前臂": ["forearm_flexors", "forearm_extensors", "brachioradialis"],
  "手臂": ["biceps_long_head", "biceps_short_head", "triceps_long_head", "triceps_lateral_head", "forearm_flexors", "forearm_extensors"],
  "臂": ["biceps_long_head", "biceps_short_head", "triceps_long_head", "triceps_lateral_head", "forearm_flexors", "forearm_extensors"],

  // 腹核心
  "腹直肌": ["rectus_abdominis_upper", "rectus_abdominis_lower"],
  "腹内外斜肌": ["external_oblique", "internal_oblique"],
  "腹外斜肌": ["external_oblique", "internal_oblique"],
  "腹斜肌": ["external_oblique", "internal_oblique"],
  "腹横肌": ["transversus_abdominis", "quadratus_lumborum", "rectus_abdominis_lower"],
  "深层肌群": ["transversus_abdominis", "quadratus_lumborum", "rectus_abdominis_lower"],
  "髂腰肌": ["iliopsoas"],
  "腹部": ["rectus_abdominis_upper", "rectus_abdominis_lower", "external_oblique", "transversus_abdominis"],
  "核心": ["rectus_abdominis_upper", "rectus_abdominis_lower", "external_oblique", "transversus_abdominis"],
  "腹核心": ["rectus_abdominis_upper", "rectus_abdominis_lower", "external_oblique", "transversus_abdominis"],

  // 臀部
  "臀大肌": ["gluteus_maximus"],
  "臀中肌": ["gluteus_medius"],
  "臀小肌": ["gluteus_minimus"],
  "臀部": ["gluteus_maximus", "gluteus_medius", "gluteus_minimus"],
  "臀": ["gluteus_maximus", "gluteus_medius", "gluteus_minimus"],

  // 腿部
  "股四头肌": ["rectus_femoris", "vastus_lateralis", "vastus_medialis", "vastus_intermedius"],
  "腘绳肌": ["biceps_femoris_long_head", "biceps_femoris_short_head", "semitendinosus", "semimembranosus"],
  "内收肌群": ["adductor_longus", "adductor_magnus", "adductor_brevis", "gracilis", "pectineus"],
  "内收肌": ["adductor_longus", "adductor_magnus", "adductor_brevis", "gracilis", "pectineus"],
  "小腿后侧肌群": ["gastrocnemius_medial", "gastrocnemius_lateral", "soleus"],
  "小腿": ["gastrocnemius_medial", "gastrocnemius_lateral", "soleus"],
  "腓肠肌": ["gastrocnemius_medial", "gastrocnemius_lateral", "soleus"],
  "比目鱼肌": ["gastrocnemius_medial", "gastrocnemius_lateral", "soleus"],
  "胫骨前肌": ["tibialis_anterior", "extensor_digitorum_longus"],
  "胫骨": ["tibialis_anterior", "extensor_digitorum_longus"],
  "腿部": ["rectus_femoris", "vastus_lateralis", "vastus_medialis", "biceps_femoris_long_head", "semitendinosus", "gastrocnemius_medial", "gastrocnemius_lateral", "soleus"],
  "腿": ["rectus_femoris", "vastus_lateralis", "vastus_medialis", "biceps_femoris_long_head", "semitendinosus", "gastrocnemius_medial", "gastrocnemius_lateral", "soleus"],

  // 颈部
  "颈部肌群": ["sternocleidomastoid"],
  "颈部": ["sternocleidomastoid"],
};

const SORTED_MUSCLE_KEYS = Object.keys(CN_MUSCLE_TO_3D_IDS).sort((a, b) => b.length - a.length);

export function resolveMuscle3DIds(rawName: string): string[] {
  const name = rawName.trim();
  if (!name) return [];
  const exact = CN_MUSCLE_TO_3D_IDS[name];
  if (exact) return [...exact];

  for (const key of SORTED_MUSCLE_KEYS) {
    if (name.includes(key)) {
      return [...CN_MUSCLE_TO_3D_IDS[key]];
    }
  }
  return [];
}

export interface Muscle3DStat {
  volume_7d: number;
  days_since: number;
  last_date: string | null;
  recent_exercises: string[];
}

export interface AggregateMuscle3DInput {
  today: string;
  weekActionRows: { primary_muscles: string | null; secondary_muscles: string | null; n: number }[];
  weekBodyLoadRows: { body_part: string; level: string; n: number }[];
  histActionRows: { primary_muscles: string | null; last_date: string }[];
  histBodyLoadRows: { body_part: string; last_date: string }[];
  recentExerciseRows: { motion_name: string; primary_muscles: string | null; last_date: string }[];
}

function diffDays(today: string, dt: string): number {
  const days = Math.floor((Date.parse(today + "T00:00:00Z") - Date.parse(dt + "T00:00:00Z")) / 86400_000);
  return Math.max(0, Number.isFinite(days) ? days : 999);
}

export function aggregateMuscle3DStates(input: AggregateMuscle3DInput): Record<string, Muscle3DStat> {
  const map = new Map<string, Muscle3DStat>();
  const ensure = (id: string): Muscle3DStat => {
    let entry = map.get(id);
    if (!entry) {
      entry = { volume_7d: 0, days_since: 999, last_date: null, recent_exercises: [] };
      map.set(id, entry);
    }
    return entry;
  };

  const addVolume = (rawName: string, weight: number) => {
    for (const id of resolveMuscle3DIds(rawName)) {
      ensure(id).volume_7d += weight;
    }
  };

  const updateLastDate = (rawName: string, dt: string) => {
    if (!dt) return;
    const days = diffDays(input.today, dt);
    for (const id of resolveMuscle3DIds(rawName)) {
      const entry = ensure(id);
      if (days < entry.days_since) {
        entry.days_since = days;
        entry.last_date = dt;
      }
    }
  };

  for (const r of input.weekActionRows) {
    const n = Number(r.n) || 1;
    for (const m of parseJsonArray(r.primary_muscles)) addVolume(m, 2 * n);
    for (const m of parseJsonArray(r.secondary_muscles)) addVolume(m, 0.6 * n);
  }

  const levelW: Record<string, number> = { high: 3, mid: 2, low: 1 };
  for (const r of input.weekBodyLoadRows) {
    const w = levelW[r.level] ?? 1;
    addVolume(r.body_part, w * (Number(r.n) || 1));
  }

  for (const r of input.histActionRows) {
    for (const m of parseJsonArray(r.primary_muscles)) updateLastDate(m, r.last_date);
  }

  for (const r of input.histBodyLoadRows) {
    updateLastDate(r.body_part, r.last_date);
  }

  const sortedRecent = [...input.recentExerciseRows].sort((a, b) =>
    b.last_date.localeCompare(a.last_date),
  );
  for (const r of sortedRecent) {
    const name = (r.motion_name || "").trim();
    if (!name) continue;
    for (const m of parseJsonArray(r.primary_muscles)) {
      for (const id of resolveMuscle3DIds(m)) {
        const entry = ensure(id);
        if (entry.recent_exercises.length < 4 && !entry.recent_exercises.includes(name)) {
          entry.recent_exercises.push(name);
        }
      }
    }
  }

  const out: Record<string, Muscle3DStat> = {};
  for (const [id, stat] of map.entries()) {
    out[id] = {
      ...stat,
      volume_7d: Math.round(stat.volume_7d * 10) / 10,
    };
  }
  return out;
}

export interface BuildSessionMuscles3DInput {
  date: string;
  actionRows: Array<{
    primary_muscles: string | null;
    secondary_muscles: string | null;
    motion_name?: string | null;
    working_sets: number;
  }>;
  bodyLoadRows: Array<{ body_part: string; level: string }>;
  planPart?: string | null;
}

/**
 * 聚合作单场训练的 3D 肌肉激活状态：
 * - 主练肌群标记 days_since = 0（海报/3D 图亮红高亮）
 * - 辅助肌群标记 days_since = 2（海报/3D 图橙色次高亮）
 * - 若动作无细粒度标签（如团体课 has_detail = 0），回退到 session_body_load 与 plan_part。
 */
export function buildSessionMuscles3D(input: BuildSessionMuscles3DInput): Record<string, Muscle3DStat> {
  const map = new Map<string, Muscle3DStat>();
  const ensure = (id: string): Muscle3DStat => {
    let entry = map.get(id);
    if (!entry) {
      entry = { volume_7d: 0, days_since: 999, last_date: input.date || null, recent_exercises: [] };
      map.set(id, entry);
    }
    return entry;
  };

  const pushExercise = (entry: Muscle3DStat, name?: string | null) => {
    const clean = (name || "").trim();
    if (clean && entry.recent_exercises.length < 4 && !entry.recent_exercises.includes(clean)) {
      entry.recent_exercises.push(clean);
    }
  };

  for (const row of input.actionRows) {
    const w = Math.max(1, Number(row.working_sets) || 1);
    for (const m of parseJsonArray(row.primary_muscles)) {
      for (const id of resolveMuscle3DIds(m)) {
        const entry = ensure(id);
        entry.days_since = 0;
        entry.volume_7d += 2 * w;
        pushExercise(entry, row.motion_name);
      }
    }
    for (const m of parseJsonArray(row.secondary_muscles)) {
      for (const id of resolveMuscle3DIds(m)) {
        const entry = ensure(id);
        if (entry.days_since > 2) {
          entry.days_since = 2;
        }
        entry.volume_7d += 0.6 * w;
        pushExercise(entry, row.motion_name);
      }
    }
  }

  if (map.size === 0) {
    for (const row of input.bodyLoadRows) {
      const isHigh = row.level === "high";
      const targetDays = isHigh ? 0 : 2;
      const weight = isHigh ? 3 : 1.5;
      for (const id of resolveMuscle3DIds(row.body_part)) {
        const entry = ensure(id);
        entry.days_since = Math.min(entry.days_since, targetDays);
        entry.volume_7d += weight;
      }
    }
  }

  if (map.size === 0 && input.planPart) {
    for (const part of String(input.planPart).split(/[,，、/·\s]+/)) {
      const clean = part.trim();
      if (!clean) continue;
      for (const id of resolveMuscle3DIds(clean)) {
        const entry = ensure(id);
        entry.days_since = 0;
        entry.volume_7d += 2;
      }
    }
  }

  const out: Record<string, Muscle3DStat> = {};
  for (const [id, stat] of map.entries()) {
    out[id] = {
      ...stat,
      volume_7d: Math.round(stat.volume_7d * 10) / 10,
    };
  }
  return out;
}
