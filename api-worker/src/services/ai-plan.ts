/**
 * AI 排训练：NASM OPT 模型 + 超猩私教风格
 */
import type { Ai, D1Database, Env } from "../env";
import { dateOffsetBjt, todayBjt } from "../lib/date";
import {
  NASM_STAGES,
  PART_TO_MUSCLES,
  SORENESS_TO_MUSCLES,
  Stage,
  extractJson,
  extractText,
  parseJsonArray,
} from "../lib/domain";
import { errorJson, json } from "../lib/http";
import { fetchDailyReadiness, isGHealthConfigured, type ReadinessResponse } from "./g-health";

export interface PlanReq {
  goal_parts: string[];
  duration_min: number;
  equipment: string[];
  stage?: Stage;
  state?: { energy?: number; soreness?: string[]; injuries?: string[] };
  avoid_recent_days?: number;
}

interface Candidate {
  id: number;
  name: string;
  image: string | null;
  primary_muscles: string[];
  secondary_muscles: string[];
  equipment: string[];
  movement_pattern: string;
  category: string;
  difficulty: number;
  unilateral: number;
  total_occurrences: number;
  max_load_kg: number | null;
  unit: string | null;
}

const CATEGORY_QUOTA = {
  warmup: ["mobility", "activation"],
  main: ["strength", "hypertrophy"],
  aux: ["stability", "hypertrophy", "activation"],
  recovery: ["mobility", "recovery"],
};

function combinationHint(parts: string[]): string {
  const set = new Set(parts);
  const has = (a: string) => set.has(a);
  if (has("胸") && has("背")) return "胸+背 → 拮抗组（推拉交替，胸大肌 A × 背阔肌 A，间歇 60-90s）";
  if (has("臀") && has("腿")) return "臀+腿 → 经典组（深蹲→硬拉→臀推 顺序，间歇 60-90s）";
  if ((has("肩") && has("背")) || (has("腿") && has("肩"))) return "肩+背 或 腿+肩 → 复合组（先大肌群后小肌群）";
  if (has("全身")) return "全身 → 推 / 拉 / 蹲 大循环，每类各 1-2 个复合动作";
  return "";
}

export async function planWorkout(
  env: Pick<Env, "DB" | "AI"> & Partial<Pick<Env, "G_HEALTH" | "G_HEALTH_API_KEY" | "G_HEALTH_BASE_URL">>,
  userId: string,
  req: PlanReq,
  options: { canUseHealth?: boolean } = {},
): Promise<Response> {
  const targetMuscles = new Set<string>();
  for (const p of req.goal_parts || []) {
    for (const m of PART_TO_MUSCLES[p] || []) targetMuscles.add(m);
  }
  if (targetMuscles.size === 0) return errorJson("no_target", 400);

  const healthEnv = {
    G_HEALTH: env.G_HEALTH,
    G_HEALTH_API_KEY: env.G_HEALTH_API_KEY,
    G_HEALTH_BASE_URL: env.G_HEALTH_BASE_URL,
  };
  let physReadiness: ReadinessResponse | null = null;
  let physIsFallbackYesterday = false;
  if (options.canUseHealth && isGHealthConfigured(healthEnv)) {
    const todayReport = await fetchDailyReadiness(healthEnv, { date: todayBjt(), baselineDays: 14 });
    if (todayReport && todayReport.dataCompleteness !== "missing") {
      physReadiness = todayReport;
    } else {
      const yesterdayReport = await fetchDailyReadiness(healthEnv, { date: dateOffsetBjt(-1), baselineDays: 14 });
      if (yesterdayReport && yesterdayReport.dataCompleteness !== "missing") {
        physReadiness = yesterdayReport;
        physIsFallbackYesterday = true;
      }
    }
  }

  const bannedMuscles = new Set<string>();
  for (const inj of req.state?.injuries || []) {
    for (const m of SORENESS_TO_MUSCLES[inj] || [inj]) bannedMuscles.add(m);
  }
  const softAvoid = new Set<string>();
  for (const s of req.state?.soreness || []) {
    for (const m of SORENESS_TO_MUSCLES[s] || [s]) softAvoid.add(m);
  }
  const equipSet = new Set(req.equipment || []);

  const avoidDays = req.avoid_recent_days ?? 3;
  const recentIds = new Set<number>();

  const allRowsStmt = env.DB.prepare(
    `WITH pr AS (
       SELECT motion_id, MAX(rm_kg) AS max_rm_kg
       FROM action_sets
       WHERE user_id=? AND rm_kg IS NOT NULL
       GROUP BY motion_id
     )
     SELECT e.motion_id AS id, e.name, e.image, e.unit,
            e.primary_muscles, e.secondary_muscles, e.equipment,
            e.movement_pattern, e.category, e.difficulty, e.unilateral, e.total_occurrences,
            pr.max_rm_kg AS max_load_kg
     FROM exercises e
     LEFT JOIN pr ON pr.motion_id=e.motion_id
     WHERE e.primary_muscles IS NOT NULL`,
  ).bind(userId);

  const coachFavStmt = env.DB.prepare(
    `SELECT e.name
     FROM action_motions am
     JOIN modules m ON m.id = am.module_id AND m.module_name='主要练习'
     JOIN exercises e ON e.motion_id = am.motion_id
     WHERE am.user_id=?
     GROUP BY e.motion_id, e.name
     ORDER BY COUNT(*) DESC LIMIT 15`,
  ).bind(userId);

  const stmts = avoidDays > 0
    ? [
        env.DB.prepare("SELECT DISTINCT motion_id FROM action_motions WHERE user_id=? AND date >= ?")
          .bind(userId, dateOffsetBjt(-avoidDays)),
        allRowsStmt,
        coachFavStmt,
      ]
    : [allRowsStmt, coachFavStmt];

  const batchRes = await env.DB.batch<any>(stmts);
  let idx = 0;
  if (avoidDays > 0) {
    for (const r of (batchRes[idx++].results || []) as { motion_id: number }[]) {
      recentIds.add(r.motion_id);
    }
  }
  const allRows = batchRes[idx++];
  const coachFavMain = batchRes[idx++];
  const coachFavNames = ((coachFavMain.results || []) as { name: string }[]).map((r) => r.name);

  const all: Candidate[] = (allRows.results || []).map((r) => ({
    ...r,
    primary_muscles: parseJsonArray(r.primary_muscles),
    secondary_muscles: parseJsonArray(r.secondary_muscles),
    equipment: parseJsonArray(r.equipment),
  }));

  const hitsTargetPrimary = (ex: Candidate) => ex.primary_muscles.some((m) => targetMuscles.has(m));
  const hitsAnyTarget = (ex: Candidate) =>
    ex.primary_muscles.some((m) => targetMuscles.has(m)) ||
    ex.secondary_muscles.some((m) => targetMuscles.has(m));
  const hasBanned = (ex: Candidate) =>
    ex.primary_muscles.some((m) => bannedMuscles.has(m)) ||
    ex.secondary_muscles.some((m) => bannedMuscles.has(m));
  const equipOk = (ex: Candidate) =>
    ex.equipment.length === 0 || ex.equipment.every((e) => e === "自重" || equipSet.has(e));
  const notRecent = (ex: Candidate) => !recentIds.has(ex.id);

  const base = all.filter((ex) => !hasBanned(ex) && equipOk(ex) && notRecent(ex));

  const nameTargetScore = (ex: Candidate): number => {
    let s = ex.total_occurrences;
    for (const p of req.goal_parts || []) {
      if (ex.name.includes(p)) s += 100;
    }
    if (ex.primary_muscles.some((m) => targetMuscles.has(m))) s += 50;
    return s;
  };

  const smrPool = base
    .filter((ex) => ex.name.includes("SMR"))
    .sort((a, b) => nameTargetScore(b) - nameTargetScore(a))
    .slice(0, 15);
  const activationPool = base
    .filter((ex) => ex.category === "activation" && !ex.name.includes("SMR"))
    .sort((a, b) => b.total_occurrences - a.total_occurrences)
    .slice(0, 12);
  const dynamicPool = base
    .filter((ex) => ex.category === "mobility" && ex.name.includes("动态拉伸"))
    .sort((a, b) => b.total_occurrences - a.total_occurrences)
    .slice(0, 8);
  const mainPool = base
    .filter((ex) => CATEGORY_QUOTA.main.includes(ex.category) && hitsTargetPrimary(ex))
    .sort((a, b) => b.total_occurrences - a.total_occurrences)
    .slice(0, 20);
  const auxPool = base
    .filter((ex) => CATEGORY_QUOTA.aux.includes(ex.category) && hitsAnyTarget(ex) && !mainPool.some((m) => m.id === ex.id))
    .sort((a, b) => b.total_occurrences - a.total_occurrences)
    .slice(0, 15);
  const recoveryPool = base
    .filter((ex) => ex.name.includes("静态拉伸"))
    .sort((a, b) => nameTargetScore(b) - nameTargetScore(a))
    .slice(0, 15);

  if (mainPool.length < 3) {
    return errorJson("candidates_too_few", 400, {
      message: "主要动作候选不足，请扩大器械或去掉伤病限制",
      counts: {
        smr: smrPool.length,
        activation: activationPool.length,
        main: mainPool.length,
        aux: auxPool.length,
        recovery: recoveryPool.length,
      },
    });
  }

  const stage: Stage = req.stage && NASM_STAGES[req.stage] ? req.stage : "P3";
  const cfg = NASM_STAGES[stage];
  const physScore = physReadiness?.readiness?.score ?? null;
  const physStatus = physReadiness?.readiness?.status ?? null;
  const isStrained = Boolean(physReadiness && (physStatus === "strained" || (physScore !== null && physScore < 55)));
  const isCaution = Boolean(physReadiness && !isStrained && (physStatus === "caution" || (physScore !== null && physScore < 75)));

  const rawEnergy = req.state?.energy ?? 3;
  const energy = isStrained ? Math.min(rawEnergy, 2) : rawEnergy;
  const loadFactor = isStrained ? 0.9 : 1;

  const physiologicalReadiness = physReadiness
    ? {
        date: physReadiness.date,
        is_fallback_yesterday: physIsFallbackYesterday,
        score: physReadiness.readiness?.score ?? null,
        status: physReadiness.readiness?.status ?? "unknown",
        label: physReadiness.readiness?.label ?? null,
        summary: physReadiness.readiness?.summary ?? null,
        resting_hr: physReadiness.metrics?.restingHr ?? null,
        resting_hr_delta: physReadiness.deltas?.restingHrDelta ?? null,
        hrv_rmssd_ms: physReadiness.metrics?.hrvRmssdMs ?? null,
        hrv_delta_pct: physReadiness.deltas?.hrvDeltaPct ?? null,
        sleep_total_min: physReadiness.metrics?.sleep?.totalMin ?? null,
        alerts: (physReadiness.alerts ?? []).filter((a) => a.level !== "info").slice(0, 3),
        adjusted_for_strain: isStrained,
      }
    : null;

  const D = req.duration_min || 60;
  const targetCounts = D <= 30
    ? { activation_total: 4, smr_min: 3, core_min: 1, main: 3, aux: 0, recovery: 1 }
    : D <= 45
    ? { activation_total: 5, smr_min: 3, core_min: 1, main: 4, aux: 1, recovery: 2 }
    : D <= 60
    ? { activation_total: 6, smr_min: 3, core_min: 1, main: 5, aux: 1, recovery: 2 }
    : D <= 90
    ? { activation_total: 7, smr_min: 4, core_min: 1, main: 5, aux: 2, recovery: 2 }
    : { activation_total: 8, smr_min: 4, core_min: 2, main: 6, aux: 2, recovery: 3 };
  if (isStrained && targetCounts.main > 2) {
    targetCounts.main -= 1;
  }

  const enrich = (arr: Candidate[]) =>
    arr.map((ex) => {
      const isBw = ex.equipment.includes("自重") && !ex.equipment.some((e) => e !== "自重");
      return {
        id: ex.id,
        name: ex.name,
        primary: ex.primary_muscles.slice(0, 2).join("+"),
        equipment: ex.equipment.join(","),
        movement: ex.movement_pattern,
        difficulty: ex.difficulty,
        unilateral: ex.unilateral,
        unit: ex.unit,
        historical_max_kg: ex.max_load_kg,
        suggested_load_kg: isBw
          ? null
          : (ex.max_load_kg ? Math.round(ex.max_load_kg * cfg.load_pct_of_max * loadFactor) : null),
        frequency: ex.total_occurrences,
        is_coach_fav: coachFavNames.includes(ex.name) ? 1 : 0,
      };
    });

  const pools = {
    smr: enrich(smrPool),
    activation: enrich(activationPool),
    dynamic_stretch: enrich(dynamicPool),
    main: enrich(mainPool),
    aux: enrich(auxPool),
    static_stretch: enrich(recoveryPool),
  };

  const comboHint = combinationHint(req.goal_parts);
  const physPromptLines = physiologicalReadiness
    ? [
        `- **今日客观生理就绪度（Fitbit Air${physiologicalReadiness.is_fallback_yesterday ? "·昨日回退" : ""}）**：${physiologicalReadiness.score != null ? `${physiologicalReadiness.score}/100` : "-"} (${physiologicalReadiness.label || physiologicalReadiness.status})，RHR ${physiologicalReadiness.resting_hr ?? "-"} bpm${physiologicalReadiness.resting_hr_delta != null ? `(${physiologicalReadiness.resting_hr_delta >= 0 ? "+" : ""}${physiologicalReadiness.resting_hr_delta})` : ""}，HRV ${physiologicalReadiness.hrv_rmssd_ms ?? "-"} ms${physiologicalReadiness.hrv_delta_pct != null ? `(${physiologicalReadiness.hrv_delta_pct >= 0 ? "+" : ""}${physiologicalReadiness.hrv_delta_pct}%)` : ""}，睡眠 ${physiologicalReadiness.sleep_total_min != null ? `${(physiologicalReadiness.sleep_total_min / 60).toFixed(1)}h` : "-"}${physiologicalReadiness.summary ? `；${physiologicalReadiness.summary}` : ""}`,
        ...(isStrained
          ? [`- **高疲劳保护已自动触发**：精力封顶 ≤2/5，主要动作数已适度下调，负重系数已下调 10%（已反映在 suggested_load_kg），严禁强行冲 PR。`]
          : isCaution
            ? [`- **轻度警惕状态**：注意组间心率回落，保持 RIR 1-2，不建议额外加量。`]
            : []),
      ]
    : [];

  const sys = `你是超级猩猩（SUPERMONKEY）私教教练。你正在为一位老会员编排单次训练课，风格要贴合他熟悉的教练节奏：专业、简洁、直接给动作要领。

# 训练固定 4 个模块（顺序不可颠倒）
1. 神经肌肉激活
2. 主要练习
3. 辅助练习
4. 训练恢复

# 当前 OPT 阶段：${stage} · ${cfg.name}
- 主要练习：默认 **${cfg.main.default_sets} 组**（范围 ${cfg.main.sets[0]}-${cfg.main.sets[1]}）× ${cfg.main.reps[0]}-${cfg.main.reps[1]} 次，节奏 ${cfg.main.tempo}，间歇 ${cfg.main.rest_s[0]}-${cfg.main.rest_s[1]} 秒
- 辅助练习：默认 **${cfg.aux.default_sets} 组**（范围 ${cfg.aux.sets[0]}-${cfg.aux.sets[1]}）× ${cfg.aux.reps[0]}-${cfg.aux.reps[1]} 次，节奏 ${cfg.aux.tempo}，间歇 ${cfg.aux.rest_s[0]}-${cfg.aux.rest_s[1]} 秒
- 训练负重：历史最大重量的 ${Math.round(cfg.load_pct_of_max * loadFactor * 100)}%（已在 suggested_load_kg 里给出，直接采用）

# 各模块组成硬性要求（必须严格遵守）
1. **神经肌肉激活**：共 ${targetCounts.activation_total} 个动作
   - 至少 ${targetCounts.smr_min} 个 SMR（从 pools.smr 挑，尽量覆盖今日主训肌群）
   - 至少 ${targetCounts.core_min} 个核心/关节激活（从 pools.activation 挑）
   - 剩余名额可从 pools.dynamic_stretch 补动态拉伸
   - 全部 ${cfg.warmup.duration_s} 秒 × ${cfg.warmup.sets} 组
2. **主要练习**：${targetCounts.main} 个动作，全部从 pools.main 选。**优先选 is_coach_fav=1 的**（这是老会员熟悉的动作）。用 cfg 的默认组数=${cfg.main.default_sets}。
3. **辅助练习**：${targetCounts.aux} 个动作，全部从 pools.aux 选。默认组数=${cfg.aux.default_sets}。
4. **训练恢复**：${targetCounts.recovery} 个静态拉伸，从 pools.static_stretch 选，覆盖今日主训肌群。30 秒 × 1 组。

# 编排风格（基于历史课程数据）
- **主要练习优先自由重量复合动作**：杠铃深蹲、卧推、硬拉、划船、臀推、推举是教练的最爱。
- **辅助练习是单关节精修**：飞鸟、侧平举、弯举、臂屈伸，1 组即可。
- **部位组合套路**：${comboHint || "按大→小、复合→孤立顺序排"}
- **大重量动作间歇拉长**（硬拉、深蹲 100kg+）：间歇取 120-300s。
- **单侧动作 unilateral=1**：sets 字段按单肌群有效工作组数 1:1 填写（左右各完成一轮计为 1 组，如需 3 组 → 填 3，不要×2），reps 填每侧次数；排课时注意单侧耗时约为双侧的 1.8 倍。
- **酸痛部位 [${[...softAvoid].join(",") || "无"}]**：涉及肌群降 1 组、负重 × 0.7-0.8。
- **精力 ${energy}/5**：${energy >= 4 ? "取组数上限、负重取推荐值 100%" : energy <= 2 ? "取组数下限、负重降 15-20%、恢复动作补足到上限" : "取默认值"}。${physPromptLines.length ? `\n${physPromptLines.join("\n")}` : ""}

# 输出格式（严格 JSON，无 markdown 包裹）
{
  "stage": "${stage}",
  "modules": [
    {
      "name": "神经肌肉激活" | "主要练习" | "辅助练习" | "训练恢复",
      "items": [
        {
          "id": <候选池里的整数 id>,
          "sets": <组数>,
          "reps": <次数，保持类动作填 null>,
          "duration_s": <保持秒数，次数类填 null>,
          "load_kg": <建议负重kg，自重/无器械填 null>,
          "rest_s": <间歇秒数>,
          "tempo": "<节奏，如 2-0-2>",
          "cue": "<教练一句要领，中文，≤20 字，例：'膝盖对齐脚尖'、'核心收紧'>"
        }
      ]
    }
  ],
  "reasoning": "本次训练思路，中文 120-180 字，说明部位组合逻辑、动作选择理由、强度调节依据"
}

# 铁律
- 只能使用 pools 里出现的 id，别的一律不许出现。
- items 数量严格等于本模块的 target 值。
- 主要练习里 primary 肌群尽量不重复（除非部位组合就是要练同一肌群）。
- 教练语气：直接、专业、不啰嗦，不用"建议你"这种客气话。`;

  const user = JSON.stringify({
    goal_parts: req.goal_parts,
    duration_min: D,
    energy_1to5: energy,
    soreness: [...softAvoid],
    physiological_readiness: physiologicalReadiness,
    target_counts: targetCounts,
    stage_config: {
      main_sets_range: cfg.main.sets,
      main_reps_range: cfg.main.reps,
      main_rest_s_range: cfg.main.rest_s,
      main_tempo: cfg.main.tempo,
      aux_sets_range: cfg.aux.sets,
      aux_reps_range: cfg.aux.reps,
      aux_rest_s_range: cfg.aux.rest_s,
      aux_tempo: cfg.aux.tempo,
    },
    pools,
  });

  let aiResp: unknown;
  try {
    aiResp = await env.AI.run("@cf/qwen/qwen3-30b-a3b-fp8", {
      messages: [
        { role: "system", content: sys },
        { role: "user", content: user },
      ],
      max_tokens: 4000,
      temperature: 0.4,
    });
  } catch (e: unknown) {
    const raw = e instanceof Error ? e.message : String(e);
    if (raw.includes("4006") || /neurons/i.test(raw) || /free allocation/i.test(raw)) {
      return errorJson("ai_quota_exhausted", 429, {
        message: "今日小普的 AI 额度已用完，等待明天重置后使用",
      });
    }
    return errorJson("ai_error", 500, {
      message: "AI 教练暂时抽风，稍后再试一次吧",
    });
  }

  const text = extractText(aiResp);
  const plan = extractJson(text);
  if (!plan || !plan.modules) {
    return errorJson("parse_fail", 502, { raw: text.slice(0, 1000) });
  }

  const idToEx = new Map<number, Candidate>(all.map((e) => [e.id, e]));
  const validModules: any[] = [];
  const dropped: any[] = [];
  const usedIds = new Set<number>();

  for (const mod of plan.modules || []) {
    const items: any[] = [];
    for (const it of mod.items || []) {
      const nid = Number(it.id);
      const ex = idToEx.get(nid);
      if (!ex) {
        dropped.push({ id: it.id, reason: "not_in_pool" });
        continue;
      }
      if (usedIds.has(nid)) {
        dropped.push({ id: it.id, reason: "duplicate" });
        continue;
      }
      usedIds.add(nid);

      const isMain = mod.name === "主要练习";
      const isAux = mod.name === "辅助练习";
      const isActivation = mod.name === "神经肌肉激活";
      const isRecovery = mod.name === "训练恢复";
      const defaults = isMain ? cfg.main : isAux ? cfg.aux : null;
      const defaultSets = isMain ? cfg.main.default_sets : isAux ? cfg.aux.default_sets : 1;
      const midReps = defaults ? Math.round((defaults.reps[0] + defaults.reps[1]) / 2) : 12;
      const midRest = defaults ? Math.round((defaults.rest_s[0] + defaults.rest_s[1]) / 2) : 60;
      const fallbackDurationS = isActivation || isRecovery ? 30 : null;

      items.push({
        id: ex.id,
        name: ex.name,
        image: ex.image,
        primary_muscles: ex.primary_muscles,
        equipment: ex.equipment,
        difficulty: ex.difficulty,
        unilateral: ex.unilateral,
        unit: ex.unit,
        historical_max_kg: ex.max_load_kg,
        sets: it.sets ?? defaultSets,
        reps: it.reps ?? (isActivation || isRecovery ? null : midReps),
        duration_s: it.duration_s ?? fallbackDurationS,
        load_kg: it.load_kg ?? (isMain && ex.max_load_kg ? Math.round(ex.max_load_kg * cfg.load_pct_of_max * loadFactor) : null),
        rest_s: it.rest_s ?? (isActivation || isRecovery ? 30 : midRest),
        tempo: it.tempo ?? (defaults?.tempo ?? null),
        cue: it.cue ?? "",
      });
    }
    if (items.length > 0) validModules.push({ name: mod.name || "训练", items });
  }

  return json({
    ok: true,
    stage,
    stage_name: cfg.name,
    duration_min: D,
    goal_parts: req.goal_parts,
    modules: validModules,
    reasoning: plan.reasoning || "",
    physiological_readiness: physiologicalReadiness,
    dropped,
    candidate_counts: {
      smr: pools.smr.length,
      activation: pools.activation.length,
      dynamic_stretch: pools.dynamic_stretch.length,
      main: pools.main.length,
      aux: pools.aux.length,
      static_stretch: pools.static_stretch.length,
    },
  });
}
