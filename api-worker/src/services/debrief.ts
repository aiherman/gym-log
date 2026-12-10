/**
 * 练后自动复盘（Debrief）服务：
 * 汇总单场训练明细 + 近 7 天肌群负荷，调用 Workers AI (Qwen3) 生成简短点评，
 * 并生成可直接复制到外部 AI Agent（Claude/ChatGPT/Gemini 等）的深度复盘 Markdown Prompt。
 */
import type { Env } from "../env";
import { dateOffsetBjt } from "../lib/date";
import {
  ALL_PART_KEYS,
  PART_LABEL,
  PartKey,
  bodyPartToKey,
  extractText,
  parseJsonArray,
} from "../lib/domain";
import { errorJson, json } from "../lib/http";
import { normalizeActionWorkingSets } from "../lib/volume-engine";
import { calcEstimated1RM } from "../routes/stats";
import {
  type DebriefHeartRateSummary,
  addMinutesBjt,
  fetchWorkoutHr,
  isGHealthConfigured,
  normalizeBjtTimestamp,
} from "./g-health";

const DEBRIEF_MODEL = "@cf/qwen/qwen3-30b-a3b-fp8";

export interface DebriefExercise {
  motion_id: number;
  name: string;
  sets_count: number;
  working_sets: number;
  warmup_sets: number;
  avg_rir: number | null;
  total_reps: number;
  max_kg: number;
  e1rm_kg: number;
  volume_kg: number;
  sets_summary: string;
  primary_muscles: string[];
}

export interface SessionDebriefResult {
  training_id: number;
  date: string;
  title: string;
  training_type_label: string;
  trainer: string | null;
  box_name: string | null;
  metrics: {
    exercise_count: number;
    total_sets: number;
    working_sets: number;
    warmup_sets: number;
    avg_rir: number | null;
    diminishing_returns_warning: boolean;
    total_reps: number;
    total_volume_kg: number;
  };
  rir_summary: {
    recorded_sets: number;
    avg_rir: number | null;
    near_failure_sets: number;
  };
  active_cycle: {
    id: number;
    name: string;
    split_label: string | null;
    round_count: number;
    target_weekly_sets: number | null;
    session_day_index: number | null;
    session_round: number | null;
  } | null;
  hit_parts: string[];
  weekly_balance: { key: string; label: string; value: number }[];
  exercises: DebriefExercise[];
  heart_rate?: DebriefHeartRateSummary | null;
  ai_comment: string;
  ai_model: string;
  export_prompt: string;
}

function stripThinkTags(text: string): string {
  return text.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
}

export async function generateSessionDebrief(
  env: {
    DB: Env["DB"];
    AI: Env["AI"];
    G_HEALTH?: Env["G_HEALTH"];
    G_HEALTH_API_KEY?: Env["G_HEALTH_API_KEY"];
    G_HEALTH_BASE_URL?: Env["G_HEALTH_BASE_URL"];
  },
  userId: string,
  trainingId: number,
  options?: { canUseHealth?: boolean },
): Promise<Response> {
  const weekStart = dateOffsetBjt(-6);

  const commonWeekStmts = [
    env.DB.prepare(
      `SELECT bl.body_part, bl.level, COUNT(*) AS n
       FROM session_body_load bl
       JOIN sessions s ON s.user_id=bl.user_id AND s.training_id=bl.training_id
       WHERE bl.user_id=? AND s.date >= ?
       GROUP BY bl.body_part, bl.level`,
    ).bind(userId, weekStart),
    env.DB.prepare(
      `SELECT e.primary_muscles, COUNT(*) AS n
       FROM action_motions am
       JOIN sessions s ON s.user_id=am.user_id AND s.training_id=am.training_id
       JOIN exercises e ON e.motion_id=am.motion_id
       WHERE am.user_id=? AND s.date >= ?
         AND e.primary_muscles IS NOT NULL AND e.primary_muscles != '[]'
       GROUP BY e.primary_muscles`,
    ).bind(userId, weekStart),
  ];

  let batchRes: any[];
  try {
    batchRes = await env.DB.batch<any>([
      env.DB.prepare(
        `SELECT training_id, date, start_time, end_time, class_name, plan_title, plan_part,
                training_type_label, trainer, box_name, source,
                cycle_id, cycle_day_index, cycle_round, post_feedback_json
         FROM sessions WHERE user_id=? AND training_id=?`,
      ).bind(userId, trainingId),
      env.DB.prepare(
        "SELECT body_part, level FROM session_body_load WHERE user_id=? AND training_id=?",
      ).bind(userId, trainingId),
      env.DB.prepare(
        `SELECT am.id, am.motion_id, e.name AS motion_name, e.primary_muscles, e.category, e.unilateral,
                m.module_name, lg.group_name, lg.disabled
         FROM action_motions am
         JOIN exercises e ON e.motion_id = am.motion_id
         LEFT JOIN modules m ON m.id = am.module_id
         LEFT JOIN load_groups lg ON lg.id = am.load_group_id
         WHERE am.user_id=? AND am.training_id=?
         ORDER BY am.data_order`,
      ).bind(userId, trainingId),
      env.DB.prepare(
        `SELECT act.action_motion_id, act.data_order, act.required, act.alternate,
                act.rm_kg, act.times, act.second, act.set_type, act.rir, act.technique_tag
         FROM action_motions am
         JOIN action_sets act ON act.action_motion_id = am.id
         WHERE am.user_id=? AND am.training_id=?
         ORDER BY act.action_motion_id, act.data_order`,
      ).bind(userId, trainingId),
      ...commonWeekStmts,
      env.DB.prepare(
        `SELECT id, name, split_label, train_days, rest_days, target_weekly_sets, round_count
         FROM training_cycles
         WHERE user_id=? AND status='active'
         ORDER BY updated_at DESC LIMIT 1`,
      ).bind(userId),
    ]);
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e);
    if (!/no such (table|column)/i.test(msg)) throw e;
    batchRes = await env.DB.batch<any>([
      env.DB.prepare(
        `SELECT training_id, date, start_time, end_time, class_name, plan_title, plan_part,
                training_type_label, trainer, box_name, source
         FROM sessions WHERE user_id=? AND training_id=?`,
      ).bind(userId, trainingId),
      env.DB.prepare(
        "SELECT body_part, level FROM session_body_load WHERE user_id=? AND training_id=?",
      ).bind(userId, trainingId),
      env.DB.prepare(
        `SELECT am.id, am.motion_id, e.name AS motion_name, e.primary_muscles, e.category, e.unilateral,
                m.module_name, lg.group_name, lg.disabled
         FROM action_motions am
         JOIN exercises e ON e.motion_id = am.motion_id
         LEFT JOIN modules m ON m.id = am.module_id
         LEFT JOIN load_groups lg ON lg.id = am.load_group_id
         WHERE am.user_id=? AND am.training_id=?
         ORDER BY am.data_order`,
      ).bind(userId, trainingId),
      env.DB.prepare(
        `SELECT act.action_motion_id, act.data_order, act.required, act.alternate,
                act.rm_kg, act.times, act.second
         FROM action_motions am
         JOIN action_sets act ON act.action_motion_id = am.id
         WHERE am.user_id=? AND am.training_id=?
         ORDER BY act.action_motion_id, act.data_order`,
      ).bind(userId, trainingId),
      ...commonWeekStmts,
    ]);
  }

  const [sessRes, bodyRows, actionRows, setRows, weekBLRows, weekAMRows, activeCycleRes] = batchRes;

  const s = sessRes.results?.[0];
  if (!s) return errorJson("not_found", 404);

  const setsByAM = new Map<number, any[]>();
  for (const r of (setRows.results || []) as any[]) {
    if (!setsByAM.has(r.action_motion_id)) setsByAM.set(r.action_motion_id, []);
    setsByAM.get(r.action_motion_id)!.push(r);
  }

  let totalSets = 0;
  let totalWorkingSets = 0;
  let totalWarmupSets = 0;
  let totalReps = 0;
  let totalVolumeKg = 0;
  const allWorkingRirs: number[] = [];
  let nearFailureSets = 0;
  const hitPartKeys = new Set<PartKey>();

  for (const b of bodyRows.results || []) {
    const k = bodyPartToKey(b.body_part);
    if (k) hitPartKeys.add(k);
  }

  const exercises: DebriefExercise[] = (actionRows.results || []).map((a: any) => {
    const list = setsByAM.get(a.id) || [];
    const muscles = parseJsonArray(a.primary_muscles);
    for (const m of muscles) {
      const k = bodyPartToKey(m);
      if (k) hitPartKeys.add(k);
    }

    const norm = normalizeActionWorkingSets(list, {
      unilateral: a.unilateral,
      loadGroupDisabled: a.disabled,
      source: s.source,
      moduleName: a.module_name,
      groupName: a.group_name,
      exerciseName: a.motion_name,
      category: a.category,
    });

    const exRirs: number[] = [];
    for (const w of norm.workingRows) {
      if (w.rir != null && Number.isFinite(Number(w.rir))) {
        const rv = Number(w.rir);
        exRirs.push(rv);
        allWorkingRirs.push(rv);
        if (rv <= 1) nearFailureSets++;
      }
    }
    const exAvgRir = exRirs.length
      ? Math.round((exRirs.reduce((acc, v) => acc + v, 0) / exRirs.length) * 10) / 10
      : null;

    let maxKg = 0;
    let best1RM = 0;
    let vol = 0;
    let repsSum = 0;
    const parts: string[] = [];

    for (const st of list) {
      const kg = Number(st.rm_kg) || 0;
      const reps = Number(st.times) || 0;
      const sec = Number(st.second) || 0;
      const rirTag = st.rir != null && Number.isFinite(Number(st.rir)) ? `@RIR${st.rir}` : "";
      if (kg > maxKg) maxKg = kg;
      if (kg > 0) {
        const e1rm = calcEstimated1RM(kg, reps || 1);
        if (e1rm > best1RM) best1RM = e1rm;
      }
      if (kg > 0 && reps > 0) vol += kg * reps;
      repsSum += reps;

      if (kg > 0 && reps > 0) parts.push(`${kg}kg×${reps}${rirTag}`);
      else if (reps > 0) parts.push(`自重×${reps}${rirTag}`);
      else if (sec > 0) parts.push(`${sec}s`);
    }

    totalSets += list.length;
    totalWorkingSets += norm.effectiveWorkingSets;
    totalWarmupSets += norm.warmupSets;
    totalReps += repsSum;
    totalVolumeKg += vol;

    return {
      motion_id: a.motion_id,
      name: a.motion_name,
      sets_count: list.length,
      working_sets: norm.effectiveWorkingSets,
      warmup_sets: norm.warmupSets,
      avg_rir: exAvgRir,
      total_reps: repsSum,
      max_kg: Math.round(maxKg * 10) / 10,
      e1rm_kg: Math.round(best1RM * 10) / 10,
      volume_kg: Math.round(vol),
      sets_summary: parts.join(" / ") || `${list.length} 组`,
      primary_muscles: muscles,
    };
  });

  const avgRir = allWorkingRirs.length
    ? Math.round((allWorkingRirs.reduce((acc, v) => acc + v, 0) / allWorkingRirs.length) * 10) / 10
    : null;
  const diminishingReturnsWarning = totalWorkingSets > 18;

  const activeCycleRow = activeCycleRes?.results?.[0] ?? null;
  const activeCycle = activeCycleRow
    ? {
        id: Number(activeCycleRow.id),
        name: String(activeCycleRow.name),
        split_label: typeof activeCycleRow.split_label === "string"
          ? activeCycleRow.split_label
          : `${activeCycleRow.train_days}练${activeCycleRow.rest_days}休`,
        round_count: Number(activeCycleRow.round_count) || 0,
        target_weekly_sets: activeCycleRow.target_weekly_sets != null ? Number(activeCycleRow.target_weekly_sets) : null,
        session_day_index: s.cycle_day_index != null ? Number(s.cycle_day_index) : null,
        session_round: s.cycle_round != null ? Number(s.cycle_round) : null,
      }
    : null;

  // 近 7 天部位负荷汇总
  const weekScore: Record<PartKey, number> = {
    chest: 0, back: 0, shoulder: 0, arm: 0, core: 0, glutes: 0, legs: 0,
  };
  const levelW: Record<string, number> = { high: 3, mid: 2, low: 1 };
  for (const r of weekBLRows.results || []) {
    const k = bodyPartToKey(r.body_part);
    if (k) weekScore[k] += (levelW[r.level] || 1) * Number(r.n || 1);
  }
  for (const r of weekAMRows.results || []) {
    for (const m of parseJsonArray(r.primary_muscles)) {
      const k = bodyPartToKey(m);
      if (k) weekScore[k] += Number(r.n || 1);
    }
  }
  const weeklyBalance = ALL_PART_KEYS.map((k) => ({
    key: k,
    label: PART_LABEL[k],
    value: weekScore[k],
  }));

  const title = s.plan_title || s.class_name || "自主训练";
  const typeLabel = s.training_type_label || "训练";
  const hitParts = [...hitPartKeys].map((k) => PART_LABEL[k]);

  // 组装给外部 Agent 深度复盘的完整 Markdown Prompt
  const exLines = exercises.length
    ? exercises.map((e, i) => {
        const typeStr = e.working_sets > 0
          ? `正式 ${e.working_sets} 组${e.warmup_sets > 0 ? ` + 热身 ${e.warmup_sets} 组` : ""}`
          : `热身/激活 ${e.warmup_sets || e.sets_count} 组`;
        const rirStr = e.avg_rir !== null ? ` · 均RIR ${e.avg_rir}` : "";
        return `${i + 1}. **${e.name}**（${typeStr}${rirStr}${e.volume_kg > 0 ? ` · 容量 ${e.volume_kg}kg` : ""}${e.e1rm_kg > 0 ? ` · 估算1RM ${e.e1rm_kg}kg` : ""}）：${e.sets_summary}`;
      }).join("\n")
    : "（本次为团课或无逐组明细记录）";

  const weekLine = weeklyBalance.map((w) => `${w.label}:${w.value}`).join(" / ");
  const rirLine = avgRir !== null
    ? `记录 ${allWorkingRirs.length} 组 RIR，均值 ${avgRir}（其中 RIR ≤ 1 接近力竭 ${nearFailureSets} 组）`
    : "本次未记录逐组 RIR";
  const cycleContextLines = activeCycle
    ? [
        ``,
        `## 当前活跃训练周期上下文`,
        `- **周期名称**：${activeCycle.name}（${activeCycle.split_label || "自定义分化"}，当前第 ${activeCycle.session_round ?? (activeCycle.round_count + 1)} 轮${activeCycle.session_day_index ? ` · D${activeCycle.session_day_index}` : ""}）`,
        `- **周期周目标正式组数**：${activeCycle.target_weekly_sets != null ? `${activeCycle.target_weekly_sets} 组/周` : "未设置"}`,
      ]
    : [];

  let heartRateSummary: DebriefHeartRateSummary | null = null;
  if (options?.canUseHealth && isGHealthConfigured(env) && s.start_time) {
    const hrStart = normalizeBjtTimestamp(String(s.date), String(s.start_time));
    const hrEnd = s.end_time
      ? normalizeBjtTimestamp(String(s.date), String(s.end_time))
      : addMinutesBjt(hrStart, 60);
    if (hrStart && hrEnd && hrEnd > hrStart) {
      const hrReport = await fetchWorkoutHr(env, {
        start: hrStart,
        end: hrEnd,
        resolution: "60s",
        includeExercise: true,
      });
      if (hrReport && hrReport.summary.sampleCount > 0) {
        const hasCal = hrReport.matchedExercises.some((ex) => ex.caloriesKcal != null);
        const hasAzm = hrReport.matchedExercises.some((ex) => ex.azm != null);
        heartRateSummary = {
          data_source: hrReport.dataSource,
          sample_count: hrReport.summary.sampleCount,
          avg_bpm: hrReport.summary.avgBpm,
          min_bpm: hrReport.summary.minBpm,
          max_bpm: hrReport.summary.maxBpm,
          p95_bpm: hrReport.summary.p95Bpm,
          coverage_ratio: hrReport.summary.coverageRatio,
          zones: hrReport.zones,
          matched_calories_kcal: hasCal
            ? Math.round(
                hrReport.matchedExercises.reduce((sum, ex) => sum + (ex.caloriesKcal ?? 0), 0),
              )
            : null,
          matched_azm: hasAzm
            ? Math.round(
                hrReport.matchedExercises.reduce((sum, ex) => sum + (ex.azm ?? 0), 0),
              )
            : null,
        };
      }
    }
  }

  const hrZonesText = heartRateSummary
    ? heartRateSummary.zones
        .filter((z) => z.seconds > 0)
        .map((z) => `${z.zone}(${z.label}) ${Math.round(z.seconds / 60)}m/${Math.round(z.pct)}%`)
        .join(" · ")
    : "";

  const hrPromptLines = heartRateSummary
    ? [
        `- **心率负荷（Fitbit Air）**：均值 ${heartRateSummary.avg_bpm ?? "-"} bpm · 峰值 ${heartRateSummary.max_bpm ?? "-"} bpm · P95 ${heartRateSummary.p95_bpm ?? "-"} bpm（采样 ${heartRateSummary.sample_count} 点，覆盖率 ${Math.round(heartRateSummary.coverage_ratio * 100)}%，数据源 ${heartRateSummary.data_source}）`,
        ...(hrZonesText ? [`- **心率区间分布**：${hrZonesText}`] : []),
        ...(heartRateSummary.matched_calories_kcal != null || heartRateSummary.matched_azm != null
          ? [
              `- **设备消耗 / AZM**：${heartRateSummary.matched_calories_kcal ?? "-"} kcal / ${heartRateSummary.matched_azm ?? "-"} 活跃分钟`,
            ]
          : []),
      ]
    : [];

  const exportPrompt = [
    `请作为循证力量与自然健身教练，对我的本次训练做一次聚焦「有效正式组质量、RIR、边际收益与恢复」的深度复盘：`,
    ``,
    `## 本次训练概览`,
    `- **日期**：${s.date}`,
    `- **课程/计划**：${title}（${typeLabel}${s.trainer ? ` · 教练 ${s.trainer}` : ""}${s.box_name ? ` · ${s.box_name}` : ""}）`,
    `- **核心数据**：共 ${exercises.length} 个动作 / **有效正式组 ${totalWorkingSets} 组**（剥离热身/恢复组 ${totalWarmupSets} 组，总计 ${totalSets} 组）/ ${totalReps} 次 / 总吨位 ${(totalVolumeKg / 1000).toFixed(2)} 吨（${Math.round(totalVolumeKg)} kg）`,
    `- **强度与 RIR**：${rirLine}${diminishingReturnsWarning ? " ⚠️ 本次正式组 > 18 组，注意单次边际收益递减与后半程疲劳" : ""}`,
    `- **主要命中部位**：${hitParts.length ? hitParts.join("、") : (s.plan_part || "综合")}`,
    ...hrPromptLines,
    ...cycleContextLines,
    ``,
    `## 逐动作明细`,
    exLines,
    ``,
    `## 近 7 天部位负荷分布`,
    `- ${weekLine}`,
    ``,
    `## 请帮我分析`,
    `1. **有效正式组与单次容量上限**：剥离热身组后，本次有效刺激是否落在高质量区间（≤18组）？后半程是否存在垃圾容量风险？`,
    `2. **RIR 与机械张力质量**：结合 RIR 分布与估算 1RM，哪些核心动作下次已具备双进展（加次或加重）条件？`,
    `3. **周期衔接与肌群平衡**：结合当前周期分化与近 7 天负荷，未来 48–72 小时如何衔接下一训练日并保护肌腱关节恢复？`,
  ].join("\n");

  // 调用 Workers AI (Qwen3) 生成简短练后点评（失败时自动降级为规则点评）
  let aiComment = "";
  try {
    const sys = "你是自然健身循证教练。请根据本次有效正式组数（已剥离热身组）、RIR、心率负荷（如有）、当前周期上下文与近7天负荷，用简洁中文输出3条简短复盘点评（每条1句话，总字数不超过200字）：1) 有效容量与RIR/心率质量；2) 周期/肌群平衡观察；3) 恢复与下次双进展建议。不要输出思考过程。";
    const cycleSnippet = activeCycle
      ? `\n当前周期:${activeCycle.name}(${activeCycle.split_label},周目标${activeCycle.target_weekly_sets ?? "-"}组,第${activeCycle.session_round ?? (activeCycle.round_count + 1)}轮)`
      : "";
    const hrSnippet = heartRateSummary
      ? `\n心率(Fitbit):均值${heartRateSummary.avg_bpm ?? "-"}bpm 峰值${heartRateSummary.max_bpm ?? "-"}bpm P95=${heartRateSummary.p95_bpm ?? "-"}bpm${hrZonesText ? ` 区间:${hrZonesText}` : ""}`
      : "";
    const userMsg = `日期:${s.date} 课型:${typeLabel} 标题:${title}\n有效正式组:${totalWorkingSets}组(热身${totalWarmupSets}组)/容量${Math.round(totalVolumeKg)}kg\nRIR:${rirLine}\n命中部位:${hitParts.join("、") || "综合"}${cycleSnippet}${hrSnippet}\n近7天负荷:${weekLine}\n动作:\n${exLines.slice(0, 1200)}`;
    const resp = await env.AI.run(DEBRIEF_MODEL, {
      messages: [
        { role: "system", content: sys },
        { role: "user", content: userMsg },
      ],
      max_tokens: 350,
      temperature: 0.4,
    });
    aiComment = stripThinkTags(extractText(resp));
  } catch {
    aiComment = "";
  }

  if (!aiComment) {
    const weak = [...weeklyBalance].sort((a, b) => a.value - b.value).slice(0, 2).map((x) => x.label);
    const rirSnippet = avgRir !== null ? `，平均 RIR ${avgRir}` : "";
    const capWarn = diminishingReturnsWarning ? "（已超 18 组软上限，留意后半程收益递减）" : "（落在高质量容量区间）";
    const cycleSnippet = activeCycle
      ? ` 当前周期「${activeCycle.name}」（${activeCycle.split_label}）稳步推进中。`
      : "";
    aiComment = [
      `• **容量汇总**：本次完成 ${exercises.length} 个动作，**有效正式组 ${totalWorkingSets} 组**（另含热身 ${totalWarmupSets} 组，总计 ${totalSets} 组${rirSnippet}）${capWarn}，总容量 ${(totalVolumeKg / 1000).toFixed(2)}t。`,
      `• **肌群平衡**：重点刺激了 ${hitParts.join("、") || "综合肌群"}；近 7 天中 **${weak.join("、")}** 负荷相对偏低，后续可按周期矩阵补齐。${cycleSnippet}`,
      `• **恢复与双进展**：休息与恢复同样是增肌的一部分，目标肌群建议预留 48 小时恢复，下次同类核心动作达目标次数上限且 RIR 稳定后再小幅加重。`,
    ].join("\n");
  }

  const result: SessionDebriefResult = {
    training_id: trainingId,
    date: s.date,
    title,
    training_type_label: typeLabel,
    trainer: s.trainer || null,
    box_name: s.box_name || null,
    metrics: {
      exercise_count: exercises.length,
      total_sets: totalSets,
      working_sets: totalWorkingSets,
      warmup_sets: totalWarmupSets,
      avg_rir: avgRir,
      diminishing_returns_warning: diminishingReturnsWarning,
      total_reps: totalReps,
      total_volume_kg: Math.round(totalVolumeKg),
    },
    rir_summary: {
      recorded_sets: allWorkingRirs.length,
      avg_rir: avgRir,
      near_failure_sets: nearFailureSets,
    },
    active_cycle: activeCycle,
    hit_parts: hitParts,
    weekly_balance: weeklyBalance,
    exercises,
    ...(heartRateSummary ? { heart_rate: heartRateSummary } : {}),
    ai_comment: aiComment,
    ai_model: DEBRIEF_MODEL,
    export_prompt: exportPrompt,
  };

  return json(result);
}
