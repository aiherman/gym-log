/**
 * 16 解剖肌群融合容量加载 + @7watergotu 全量预填充 11 节 Prompt 生成服务
 * 零 Workers AI Neurons 消耗，融合超猩私教/团课与自训真实历史数据。
 */
import type { D1Database, Env } from "../env";
import { dateOffsetBjt, todayBjt } from "../lib/date";
import { VOLUME_POOL_MUSCLES, parseJsonArray } from "../lib/domain";
import {
  type GroupClassCardioSummary,
  type GroupClassSessionInput,
  type VolumePoolSummary,
  type VolumeSetRow,
  computeVolumePools,
  summarizeGroupClassCardio,
} from "../lib/volume-engine";
import {
  type RecoveryLogRecord,
  type TrainingProfileRecord,
  inflateRecoveryLog,
  loadUserTrainingProfile,
} from "../routes/profile";
import { calcEstimated1RM } from "../routes/stats";
import {
  addMinutesBjt,
  fetchHealthDailyMetrics,
  fetchHealthExercises,
  isGHealthConfigured,
  normalizeBjtTimestamp,
  parseBjtToEpochSec,
  type HealthDailyMetricItem,
  type HealthExerciseItem,
} from "./g-health";

export interface HeatmapDayRow {
  date: string;
  muscles: Record<string, number>;
  total_working_sets: number;
  group_class: string | null;
}

export interface FormattedGroupCardio extends GroupClassCardioSummary {
  weekly_avg: number;
  high_fatigue_count: number;
  moderate_fatigue_count: number;
  low_fatigue_count: number;
  by_class: {
    class_name: string;
    count: number;
    category: string;
    load_tier: "high" | "medium" | "low";
  }[];
  summary_text: string;
}

export interface FusedVolumeData {
  today: string;
  days: number;
  since: string;
  sessions_analyzed: number;
  pt_sessions: number;
  self_sessions: number;
  group_classes_window: number;
  group_classes_28d: number;
  volume: VolumePoolSummary;
  group_cardio: FormattedGroupCardio;
  group_sessions_28d: GroupClassSessionInput[];
  heatmap: HeatmapDayRow[];
  raw_set_rows: VolumeSetRow[];
}

export function formatGroupCardio(gc: GroupClassCardioSummary): FormattedGroupCardio {
  return {
    ...gc,
    weekly_avg: gc.weekly_avg_sessions,
    high_fatigue_count: gc.high_fatigue_sessions,
    moderate_fatigue_count: gc.moderate_fatigue_sessions,
    low_fatigue_count: gc.low_fatigue_sessions,
    by_class: gc.by_class_name.map((c) => ({
      class_name: c.class_name,
      count: c.count,
      category: c.category,
      load_tier: c.fatigue_tier === "moderate" ? "medium" : c.fatigue_tier,
    })),
    summary_text: gc.prompt_summary,
  };
}

export async function loadFusedVolumeData(
  db: D1Database,
  userId: string,
  days = 90,
): Promise<FusedVolumeData> {
  const safeDays = Math.max(1, Math.min(365, Math.round(days)));
  const today = todayBjt();
  const since = dateOffsetBjt(-(safeDays - 1));
  const since28 = dateOffsetBjt(-27);
  const querySince = since < since28 ? since : since28;

  let sessRows: Record<string, unknown>[] = [];
  let setRowsRaw: Record<string, unknown>[] = [];

  try {
    const [sRes, aRes] = await db.batch<Record<string, unknown>>([
      db.prepare(
        `SELECT training_id, date, start_time, end_time, class_name, training_type,
                training_type_label, has_detail, source, plan_title
         FROM sessions
         WHERE user_id=? AND date >= ? AND date <= ?
         ORDER BY date DESC`,
      ).bind(userId, querySince, today),
      db.prepare(
        `SELECT act.id AS set_id, act.action_motion_id, am.training_id, act.date,
                s.source, m.module_name, lg.group_name, lg.disabled AS load_group_disabled,
                act.motion_id, e.name AS exercise_name, e.category, e.unilateral,
                e.primary_muscles, e.secondary_muscles, e.indirect_weights_json,
                act.data_order, act.required, act.alternate, act.set_type, act.rir, act.technique_tag,
                act.rm_kg, act.times, act.second
         FROM action_sets act
         JOIN action_motions am ON am.id = act.action_motion_id
         JOIN sessions s ON s.user_id = am.user_id AND s.training_id = am.training_id
         LEFT JOIN modules m ON m.id = am.module_id
         LEFT JOIN load_groups lg ON lg.id = am.load_group_id
         LEFT JOIN exercises e ON e.motion_id = act.motion_id
         WHERE act.user_id = ? AND act.date >= ? AND act.date <= ?
         ORDER BY act.date DESC, act.action_motion_id, act.data_order`,
      ).bind(userId, querySince, today),
    ]);
    sessRows = sRes.results || [];
    setRowsRaw = aRes.results || [];
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e);
    if (!/no such column/i.test(msg)) throw e;
    const [sRes, aRes] = await db.batch<Record<string, unknown>>([
      db.prepare(
        `SELECT training_id, date, start_time, end_time, class_name, training_type,
                training_type_label, has_detail, source, plan_title
         FROM sessions
         WHERE user_id=? AND date >= ? AND date <= ?
         ORDER BY date DESC`,
      ).bind(userId, querySince, today),
      db.prepare(
        `SELECT act.id AS set_id, act.action_motion_id, am.training_id, act.date,
                s.source, m.module_name, lg.group_name, lg.disabled AS load_group_disabled,
                act.motion_id, e.name AS exercise_name, e.category, e.unilateral,
                e.primary_muscles, e.secondary_muscles,
                act.data_order, act.required, act.alternate,
                act.rm_kg, act.times, act.second
         FROM action_sets act
         JOIN action_motions am ON am.id = act.action_motion_id
         JOIN sessions s ON s.user_id = am.user_id AND s.training_id = am.training_id
         LEFT JOIN modules m ON m.id = am.module_id
         LEFT JOIN load_groups lg ON lg.id = am.load_group_id
         LEFT JOIN exercises e ON e.motion_id = act.motion_id
         WHERE act.user_id = ? AND act.date >= ? AND act.date <= ?
         ORDER BY act.date DESC, act.action_motion_id, act.data_order`,
      ).bind(userId, querySince, today),
    ]);
    sessRows = sRes.results || [];
    setRowsRaw = aRes.results || [];
  }

  const allSetRows: VolumeSetRow[] = setRowsRaw.map((r) => ({
    set_id: r.set_id as number,
    action_motion_id: r.action_motion_id as number,
    training_id: r.training_id as number,
    date: String(r.date || ""),
    source: (r.source as string | null) ?? null,
    module_name: (r.module_name as string | null) ?? null,
    group_name: (r.group_name as string | null) ?? null,
    load_group_disabled: r.load_group_disabled as number | null,
    motion_id: r.motion_id as number | null,
    exercise_name: (r.exercise_name as string | null) ?? null,
    category: (r.category as string | null) ?? null,
    unilateral: r.unilateral as number | null,
    primary_muscles: r.primary_muscles as string | null,
    secondary_muscles: r.secondary_muscles as string | null,
    indirect_weights_json: (r.indirect_weights_json as string | null) ?? null,
    data_order: r.data_order as number | null,
    required: r.required as number | null,
    alternate: r.alternate as number | null,
    set_type: (r.set_type as string | null) ?? null,
    rir: r.rir !== null && r.rir !== undefined ? Number(r.rir) : null,
    technique_tag: (r.technique_tag as string | null) ?? null,
    rm_kg: r.rm_kg !== null && r.rm_kg !== undefined ? Number(r.rm_kg) : null,
    times: r.times !== null && r.times !== undefined ? Number(r.times) : null,
    second: r.second !== null && r.second !== undefined ? Number(r.second) : null,
  }));

  const windowSetRows = allSetRows.filter((r) => r.date >= since && r.date <= today);
  const windowSessions = sessRows.filter((s) => String(s.date) >= since && String(s.date) <= today);
  const sessions28d = sessRows.filter((s) => String(s.date) >= since28 && String(s.date) <= today);
  const groupSessions28d = sessions28d.filter((s) => {
    const isGroup = s.training_type === 1 || s.training_type === "1" || s.training_type_label === "团体课";
    return isGroup && !Boolean(s.has_detail);
  }) as unknown as GroupClassSessionInput[];

  let ptSessions = 0;
  let selfSessions = 0;
  let groupClassesWindow = 0;
  for (const s of windowSessions) {
    const isGroup = s.training_type === 1 || s.training_type === "1" || s.training_type_label === "团体课";
    const hasDetail = Boolean(s.has_detail);
    const src = String(s.source || "");
    if (isGroup && !hasDetail) {
      groupClassesWindow++;
    } else if (src.startsWith("self") || src === "manual" || s.training_type === "self") {
      selfSessions++;
    } else if (hasDetail) {
      ptSessions++;
    }
  }

  const volume = computeVolumePools(windowSetRows, { days: safeDays });
  const rawCardio28 = summarizeGroupClassCardio(
    sessions28d as unknown as GroupClassSessionInput[],
    { days: 28 },
  );
  const groupCardio = formatGroupCardio(rawCardio28);

  // Build 28-day daily heatmap (every day in [since28, today])
  const rowsByDate28 = new Map<string, VolumeSetRow[]>();
  for (const r of allSetRows) {
    if (r.date < since28 || r.date > today) continue;
    let list = rowsByDate28.get(r.date);
    if (!list) {
      list = [];
      rowsByDate28.set(r.date, list);
    }
    list.push(r);
  }
  const groupClassByDate = new Map<string, string>();
  for (const gc of rawCardio28.sessions) {
    const prev = groupClassByDate.get(gc.date);
    groupClassByDate.set(gc.date, prev ? `${prev} / ${gc.class_name}` : gc.class_name);
  }

  const heatmap: HeatmapDayRow[] = [];
  for (let offset = -27; offset <= 0; offset++) {
    const d = dateOffsetBjt(offset);
    const dayRows = rowsByDate28.get(d);
    if (!dayRows || dayRows.length === 0) {
      heatmap.push({
        date: d,
        muscles: {},
        total_working_sets: 0,
        group_class: groupClassByDate.get(d) ?? null,
      });
      continue;
    }
    const dayVol = computeVolumePools(dayRows, { days: 1 });
    const muscles: Record<string, number> = {};
    for (const p of dayVol.pools) {
      if (p.direct_sets > 0) muscles[p.muscle] = p.direct_sets;
    }
    heatmap.push({
      date: d,
      muscles,
      total_working_sets: dayVol.total_working_sets,
      group_class: groupClassByDate.get(d) ?? null,
    });
  }

  return {
    today,
    days: safeDays,
    since,
    sessions_analyzed: windowSessions.length,
    pt_sessions: ptSessions,
    self_sessions: selfSessions,
    group_classes_window: groupClassesWindow,
    group_classes_28d: rawCardio28.total_sessions,
    volume,
    group_cardio: groupCardio,
    group_sessions_28d: groupSessions28d,
    heatmap,
    raw_set_rows: windowSetRows,
  };
}

interface FamiliarExerciseStat {
  motion_id: number;
  name: string;
  primary_muscles: string[];
  equipment: string[];
  sessions_count: number;
  pt_count: number;
  self_count: number;
  best_kg: number;
  best_reps: number;
  best_e1rm: number;
  pref_status: string | null;
  caution_joints: string[];
  pref_note: string | null;
}

function priorityLabel(p: number): string {
  if (p === 1) return "一级（重点发展）";
  if (p === 2) return "二级（持续发展）";
  if (p === 3) return "三级（补充/维持）";
  return "放弃直接训练";
}

function phaseLabel(phase: string): string {
  const m: Record<string, string> = {
    bulk: "增肌",
    cut: "减脂",
    recomp: "身体重组",
    maintain: "维持",
  };
  return m[phase] || phase || "未指定";
}

function formatProfileBasicsLines(profile: TrainingProfileRecord): string[] {
  const b = profile.basics;
  const parts: string[] = [];
  parts.push(`- 年龄：${b.age != null ? `${b.age} 岁` : "未填"} ｜ 性别：${b.sex || "未填"} ｜ 身高：${b.height_cm != null ? `${b.height_cm} cm` : "未填"} ｜ 体重：${b.weight_kg != null ? `${b.weight_kg} kg` : "未填"} ｜ 估计体脂率：${b.bodyfat_pct != null ? `${b.bodyfat_pct}%` : "未填"}`);
  parts.push(`- 健身年限：${b.training_years != null ? `${b.training_years} 年` : "未填"} ｜ 训练水平：${b.level || "intermediate"} ｜ 是否自然训练者：${b.is_natural ? "是（自然健身者）" : "否"}`);
  parts.push(`- 伤病 / 慢性问题 / 恢复影响因素：${b.injury_notes || "无特殊备注"}`);
  return parts;
}

function formatStageLines(profile: TrainingProfileRecord): string[] {
  const st = profile.stage;
  return [
    `- 目标阶段：${phaseLabel(st.phase)}`,
    `- 热量摄入：${st.calories_kcal != null ? `${st.calories_kcal} kcal/天` : "未填"} ｜ 体重变化趋势：${st.weight_trend || "未填"}`,
    `- 宏量营养：蛋白质 ${st.protein_g != null ? `${st.protein_g} g/天` : "未填"} ｜ 碳水 ${st.carbs_g != null ? `${st.carbs_g} g/天` : "未填"}`,
    `- 预计阶段持续时间：${st.duration_weeks != null ? `${st.duration_weeks} 周` : "未填"}${st.note ? `（${st.note}）` : ""}`,
  ];
}

function formatRecoverySection(logs: RecoveryLogRecord[]): string[] {
  if (logs.length === 0) {
    return ["- 近 14 天暂无恢复打卡记录（规划时请按普通上班族中等恢复能力保守起量，并询问我近况）"];
  }
  const avg = (vals: (number | null)[]) => {
    const valid = vals.filter((v): v is number => v !== null && Number.isFinite(v));
    if (!valid.length) return null;
    return Math.round((valid.reduce((a, b) => a + b, 0) / valid.length) * 10) / 10;
  };
  const sleepH = avg(logs.map((l) => l.sleep_hours));
  const sleepQ = avg(logs.map((l) => l.sleep_quality));
  const stress = avg(logs.map((l) => l.stress_level));
  const fatigue = avg(logs.map((l) => l.fatigue_level));
  const weights = logs.filter((l) => l.bodyweight_kg != null).map((l) => ({ date: l.date, w: l.bodyweight_kg! }));
  const weightLine = weights.length >= 2
    ? `近期体重：${weights[weights.length - 1].w}kg → ${weights[0].w}kg`
    : weights.length === 1
      ? `近期体重：${weights[0].w}kg`
      : null;

  const sorenessCount = new Map<string, number>();
  const jointAlerts: string[] = [];
  for (const l of logs) {
    for (const s of l.soreness) sorenessCount.set(s, (sorenessCount.get(s) || 0) + 1);
    for (const j of l.joint_discomfort) {
      if (j.severity && j.severity !== "none") {
        jointAlerts.push(`${l.date} ${j.joint}(${j.severity}${j.note ? `:${j.note}` : ""})`);
      }
    }
  }
  const topSore = [...sorenessCount.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([k, n]) => `${k}(${n}次)`);

  const lines = [
    `- 近 14 天共打卡 ${logs.length} 天：平均睡眠 ${sleepH != null ? `${sleepH} 小时` : "未填"}（质量 ${sleepQ != null ? `${sleepQ}/5` : "未填"}），生活/工作压力 ${stress != null ? `${stress}/5` : "未填"}，全身疲劳感 ${fatigue != null ? `${fatigue}/5` : "未填"}`,
  ];
  if (weightLine) lines.push(`- ${weightLine}`);
  if (topSore.length) lines.push(`- 高频酸痛部位：${topSore.join("、")}`);
  if (jointAlerts.length) {
    lines.push(`- **关节/肌腱不适记录（高优先级避险）**：${jointAlerts.slice(0, 8).join("；")}`);
  } else {
    lines.push("- 关节/肌腱状态：近 14 天无明显持续不适记录");
  }
  return lines;
}

const JSON_OUTPUT_CONTRACT_BLOCK = `\`\`\`json
{
  "schema_version": "1.0",
  "cycle": {
    "name": "自然增肌4练1休 · 容量切割试运行v1",
    "split_label": "4练1休",
    "train_days": 4,
    "rest_days": 1,
    "target_weekly_working_sets": 68,
    "target_daily_avg_sets": 17,
    "notes": "试运行起始容量，执行3-4个周期后按A-E反馈动态微调"
  },
  "muscle_pools": [
    {
      "muscle": "三角肌中束",
      "priority": 1,
      "weekly_direct_sets": 12,
      "explore_range": [10, 14],
      "indirect_sources": ["推举类复合动作(约0.5组/组)"],
      "suggested_freq": 3,
      "rationale": "一级重点发展，12组拆分为4+4+4减少单次后半程疲劳"
    }
  ],
  "days": [
    {
      "day_index": 1,
      "day_type": "train",
      "title": "D1 · 背阔肌+中束+三头",
      "priority_muscles": ["背阔肌", "三角肌中束", "肱三头肌"],
      "estimated_duration_min": 60,
      "modules": [
        {
          "name": "热身与激活",
          "items": [
            {
              "name": "胸椎灵活性动态拉伸",
              "motion_id": null,
              "set_type": "warmup",
              "sets": 1,
              "duration_s": 45,
              "rest_s": 30
            }
          ]
        },
        {
          "name": "主要练习",
          "items": [
            {
              "name": "高位下拉",
              "motion_id": 1024,
              "set_type": "working",
              "target_muscle": "背阔肌",
              "sets": 4,
              "reps_range": [8, 12],
              "rir": "1-2",
              "rest_s": 120,
              "muscle_length_bias": "lengthened",
              "resistance_profile": "descending",
              "recovery_cost": "medium",
              "alternatives": ["单臂绳索高位下拉", "辅助引体向上"],
              "cue": "沉肩启动，小臂沿绳索方向下拉至上胸"
            }
          ]
        }
      ]
    },
    {
      "day_index": 5,
      "day_type": "rest",
      "title": "D5 · 主动恢复与休息日",
      "priority_muscles": [],
      "modules": []
    }
  ]
}
\`\`\``;

interface MatchedGroupHrInfo {
  date: string;
  className: string;
  avgHr: number | null;
  kcal: number | null;
  azm: number | null;
}

function buildHealthBaselineAndGroupLines(
  healthDaily: HealthDailyMetricItem[],
  healthExercises: HealthExerciseItem[],
  groupSessions28d: GroupClassSessionInput[],
): { lines: string[]; healthDaysAnalyzed: number; matchedGroupSessions: MatchedGroupHrInfo[] } {
  const avgVal = (vals: (number | null | undefined)[], digits = 1): number | null => {
    const valid = vals.filter((v): v is number => typeof v === "number" && Number.isFinite(v));
    if (valid.length === 0) return null;
    const raw = valid.reduce((a, b) => a + b, 0) / valid.length;
    const factor = 10 ** digits;
    return Math.round(raw * factor) / factor;
  };

  const matchedGroupSessions: MatchedGroupHrInfo[] = [];
  if (healthExercises.length > 0 && groupSessions28d.length > 0) {
    for (const gc of groupSessions28d) {
      if (!gc.start_time) continue;
      const startStr = normalizeBjtTimestamp(gc.date, String(gc.start_time));
      const endStr = gc.end_time
        ? normalizeBjtTimestamp(gc.date, String(gc.end_time))
        : addMinutesBjt(startStr, 60);
      const startTs = parseBjtToEpochSec(startStr);
      const endTs = endStr ? parseBjtToEpochSec(endStr) : null;
      if (startTs == null || endTs == null || endTs <= startTs) continue;

      let bestEx: HealthExerciseItem | null = null;
      let bestOverlap = -1;
      const winStart = startTs - 1800;
      const winEnd = endTs + 1800;
      for (const ex of healthExercises) {
        if (!Number.isFinite(ex.start_ts) || !Number.isFinite(ex.end_ts) || ex.end_ts <= ex.start_ts) continue;
        if (ex.end_ts < winStart || ex.start_ts > winEnd) continue;
        const overlap = Math.min(ex.end_ts, winEnd) - Math.max(ex.start_ts, winStart);
        if (overlap > bestOverlap) {
          bestOverlap = overlap;
          bestEx = ex;
        }
      }

      if (bestEx) {
        matchedGroupSessions.push({
          date: gc.date,
          className: String(gc.class_name || bestEx.display_name || bestEx.exercise_type || "团体课"),
          avgHr: bestEx.avg_hr_bpm,
          kcal: bestEx.calories_kcal,
          azm: bestEx.azm,
        });
      }
    }
  }

  const lines: string[] = [];
  if (healthDaily.length > 0) {
    const avgRhr = avgVal(healthDaily.map((d) => d.resting_hr), 1);
    const avgHrv = avgVal(healthDaily.map((d) => d.hrv_rmssd_ms), 1);
    const avgSleepMin = avgVal(healthDaily.map((d) => d.sleep_total_min), 0);
    const avgDeepMin = avgVal(healthDaily.map((d) => d.sleep_deep_min), 0);
    const avgRemMin = avgVal(healthDaily.map((d) => d.sleep_rem_min), 0);
    const avgSteps = avgVal(healthDaily.map((d) => d.steps_total), 0);
    const avgAzm = avgVal(healthDaily.map((d) => d.azm_total), 0);
    const avgTotalKcal = avgVal(healthDaily.map((d) => d.total_kcal), 0);
    const avgActiveKcal = avgVal(healthDaily.map((d) => d.active_kcal), 0);

    lines.push(
      `- **客观生理与能量基线（Fitbit Air 近 ${healthDaily.length} 天实测）**：平均静息心率 ${avgRhr ?? "-"} bpm，HRV(RMSSD) ${avgHrv ?? "-"} ms，夜间睡眠 ${avgSleepMin != null ? (avgSleepMin / 60).toFixed(1) : "-"} 小时（深睡 ${avgDeepMin ?? "-"}m / REM ${avgRemMin ?? "-"}m），日均步数 ${avgSteps ?? "-"} 步，日均 AZM ${avgAzm ?? "-"} 分钟，日均总消耗(TDEE) ${avgTotalKcal ?? "-"} kcal（活跃消耗 ${avgActiveKcal ?? "-"} kcal）`,
    );
  }

  if (matchedGroupSessions.length > 0) {
    const avgHr = avgVal(matchedGroupSessions.map((m) => m.avgHr), 0);
    const avgKcal = avgVal(matchedGroupSessions.map((m) => m.kcal), 0);
    const avgAzm = avgVal(matchedGroupSessions.map((m) => m.azm), 0);
    const details = matchedGroupSessions
      .slice(0, 6)
      .map(
        (m) =>
          `${m.date} ${m.className}(${m.avgHr != null ? `${Math.round(m.avgHr)}bpm` : "-"}/${m.kcal != null ? `${Math.round(m.kcal)}kcal` : "-"}/AZM ${m.azm != null ? Math.round(m.azm) : "-"})`,
      )
      .join("；");
    lines.push(
      `- **超猩团课真实心率与消耗（Fitbit Air 匹配 ${matchedGroupSessions.length}/${groupSessions28d.length} 场）**：场均心率 ${avgHr ?? "-"} bpm，场均消耗 ${avgKcal ?? "-"} kcal，场均 AZM ${avgAzm ?? "-"} 分钟；近期明细：${details}`,
    );
  }

  return {
    lines,
    healthDaysAnalyzed: healthDaily.length,
    matchedGroupSessions,
  };
}

export async function buildCycleExportPrompt(
  db: D1Database,
  userId: string,
  options: {
    mode?: "json" | "discuss";
    days?: number;
    env?: Partial<Pick<Env, "G_HEALTH" | "G_HEALTH_API_KEY" | "G_HEALTH_BASE_URL">>;
    canUseHealth?: boolean;
  } = {},
) {
  const mode: "json" | "discuss" = options.mode === "discuss" ? "discuss" : "json";
  const days = Math.max(7, Math.min(365, Math.round(options.days || 90)));

  const healthEnv = options.env
    ? {
        G_HEALTH: options.env.G_HEALTH,
        G_HEALTH_API_KEY: options.env.G_HEALTH_API_KEY,
        G_HEALTH_BASE_URL: options.env.G_HEALTH_BASE_URL,
      }
    : null;
  const shouldFetchHealth = Boolean(options.canUseHealth && healthEnv && isGHealthConfigured(healthEnv));
  const healthSince = dateOffsetBjt(-27);
  const healthToday = todayBjt();

  const [profile, fused, prefsAndRecovery, healthData] = await Promise.all([
    loadUserTrainingProfile(db, userId),
    loadFusedVolumeData(db, userId, days),
    (async () => {
      const since14 = dateOffsetBjt(-13);
      try {
        const [prefsRes, recRes, histExRes] = await db.batch<Record<string, unknown>>([
          db.prepare(
            `SELECT p.motion_id, p.pref_status, p.exclude_variants, p.caution_joints_json, p.note,
                    e.name, e.primary_muscles, e.equipment
             FROM user_exercise_prefs p
             JOIN exercises e ON e.motion_id = p.motion_id
             WHERE p.user_id = ?`,
          ).bind(userId),
          db.prepare(
            `SELECT date, sleep_hours, sleep_quality, stress_level, fatigue_level,
                    bodyweight_kg, soreness_json, joint_discomfort_json, cardio_note, updated_at
             FROM recovery_logs
             WHERE user_id = ? AND date >= ?
             ORDER BY date DESC`,
          ).bind(userId, since14),
          db.prepare(
            `SELECT am.motion_id, e.name, e.primary_muscles, e.equipment, e.category,
                    s.source, COUNT(DISTINCT am.training_id) AS sess_cnt,
                    MAX(am.max_rm_kg) AS best_kg, MAX(am.max_reps) AS best_reps
             FROM action_motions am
             JOIN sessions s ON s.user_id = am.user_id AND s.training_id = am.training_id
             JOIN exercises e ON e.motion_id = am.motion_id
             WHERE am.user_id = ? AND am.date >= ?
             GROUP BY am.motion_id, s.source
             ORDER BY sess_cnt DESC`,
          ).bind(userId, dateOffsetBjt(-180)),
        ]);
        return {
          prefs: prefsRes.results || [],
          recovery: (recRes.results || []).map(inflateRecoveryLog),
          histEx: histExRes.results || [],
        };
      } catch {
        return { prefs: [], recovery: [], histEx: [] };
      }
    })(),
    (async () => {
      if (!shouldFetchHealth || !healthEnv) {
        return { daily: [] as HealthDailyMetricItem[], exercises: [] as HealthExerciseItem[] };
      }
      try {
        const [dailyRes, exRes] = await Promise.all([
          fetchHealthDailyMetrics(healthEnv, { from: healthSince, to: healthToday, limit: 30 }),
          fetchHealthExercises(healthEnv, { from: healthSince, to: healthToday, limit: 80 }),
        ]);
        return {
          daily: dailyRes || [],
          exercises: exRes || [],
        };
      } catch {
        return { daily: [] as HealthDailyMetricItem[], exercises: [] as HealthExerciseItem[] };
      }
    })(),
  ]);

  // Aggregate familiar exercises + best e1RM from raw_set_rows and 180d history
  const bestE1rmByMotion = new Map<number, { e1rm: number; kg: number; reps: number }>();
  const rirValues: number[] = [];
  for (const r of fused.raw_set_rows) {
    if (r.rir != null && Number.isFinite(r.rir)) rirValues.push(r.rir);
    const mid = r.motion_id;
    const kg = Number(r.rm_kg) || 0;
    const reps = Number(r.times) || 0;
    if (mid != null && kg > 0) {
      const e1 = calcEstimated1RM(kg, reps || 1);
      const prev = bestE1rmByMotion.get(mid);
      if (!prev || e1 > prev.e1rm) {
        bestE1rmByMotion.set(mid, { e1rm: e1, kg, reps });
      }
    }
  }

  const prefMap = new Map<number, Record<string, unknown>>();
  const excludedList: { motion_id: number; name: string; exclude_variants: boolean; note: string | null }[] = [];
  const cautionList: { motion_id: number; name: string; joints: string[]; note: string | null }[] = [];

  for (const p of prefsAndRecovery.prefs) {
    const mid = Number(p.motion_id);
    prefMap.set(mid, p);
    const status = String(p.pref_status);
    if (status === "excluded") {
      excludedList.push({
        motion_id: mid,
        name: String(p.name),
        exclude_variants: Boolean(Number(p.exclude_variants ?? 1)),
        note: typeof p.note === "string" ? p.note : null,
      });
    } else if (status === "caution") {
      cautionList.push({
        motion_id: mid,
        name: String(p.name),
        joints: parseJsonArray(p.caution_joints_json),
        note: typeof p.note === "string" ? p.note : null,
      });
    }
  }

  const exStats = new Map<number, FamiliarExerciseStat>();
  const inferredEquipment = new Set<string>();

  for (const row of prefsAndRecovery.histEx) {
    const cat = String(row.category || "");
    if (["mobility", "recovery", "activation", "assessment"].includes(cat)) continue;
    const mid = Number(row.motion_id);
    const pref = prefMap.get(mid);
    if (pref && String(pref.pref_status) === "excluded") continue;

    const eq = parseJsonArray(row.equipment);
    for (const item of eq) inferredEquipment.add(item);

    const src = String(row.source || "");
    const cnt = Number(row.sess_cnt) || 0;
    const bestKg = Number(row.best_kg) || 0;
    const bestReps = Number(row.best_reps) || 0;
    const setE1 = bestE1rmByMotion.get(mid);
    const e1rm = setE1?.e1rm ?? (bestKg > 0 ? calcEstimated1RM(bestKg, bestReps || 1) : 0);

    let cur = exStats.get(mid);
    if (!cur) {
      cur = {
        motion_id: mid,
        name: String(row.name),
        primary_muscles: parseJsonArray(row.primary_muscles),
        equipment: eq,
        sessions_count: 0,
        pt_count: 0,
        self_count: 0,
        best_kg: bestKg,
        best_reps: bestReps,
        best_e1rm: e1rm,
        pref_status: pref ? String(pref.pref_status) : null,
        caution_joints: pref ? parseJsonArray(pref.caution_joints_json) : [],
        pref_note: pref && typeof pref.note === "string" ? pref.note : null,
      };
      exStats.set(mid, cur);
    }
    cur.sessions_count += cnt;
    if (src === "smc-api") cur.pt_count += cnt;
    else cur.self_count += cnt;
    if (bestKg > cur.best_kg) cur.best_kg = bestKg;
    if (bestReps > cur.best_reps) cur.best_reps = bestReps;
    if (e1rm > cur.best_e1rm) cur.best_e1rm = e1rm;
  }

  // Ensure marked core/favorite exercises appear even if not practiced in last 180d
  for (const p of prefsAndRecovery.prefs) {
    const status = String(p.pref_status);
    if (status !== "core" && status !== "favorite") continue;
    const mid = Number(p.motion_id);
    if (!exStats.has(mid)) {
      const eq = parseJsonArray(p.equipment);
      for (const item of eq) inferredEquipment.add(item);
      exStats.set(mid, {
        motion_id: mid,
        name: String(p.name),
        primary_muscles: parseJsonArray(p.primary_muscles),
        equipment: eq,
        sessions_count: 0,
        pt_count: 0,
        self_count: 0,
        best_kg: 0,
        best_reps: 0,
        best_e1rm: 0,
        pref_status: status,
        caution_joints: [],
        pref_note: typeof p.note === "string" ? p.note : null,
      });
    }
  }

  const allFamiliar = [...exStats.values()];
  const coreAndFav = allFamiliar
    .filter((e) => e.pref_status === "core" || e.pref_status === "favorite")
    .sort((a, b) => (a.pref_status === "core" ? -1 : 1) - (b.pref_status === "core" ? -1 : 1) || b.sessions_count - a.sessions_count);
  const ptTop = allFamiliar
    .filter((e) => e.pt_count > 0 && e.pref_status !== "core" && e.pref_status !== "favorite")
    .sort((a, b) => b.pt_count - a.pt_count)
    .slice(0, 18);
  const selfTop = allFamiliar
    .filter((e) => e.self_count > 0 && e.pref_status !== "core" && e.pref_status !== "favorite")
    .sort((a, b) => b.self_count - a.self_count)
    .slice(0, 12);

  const fmtEx = (e: FamiliarExerciseStat) => {
    const tag = e.pref_status === "core" ? "[核心追踪]" : e.pref_status === "favorite" ? "[高SFR常用]" : "";
    const load = e.best_kg > 0
      ? ` · 近期峰值 ${e.best_kg}kg×${e.best_reps || "-"}（e1RM≈${e.best_e1rm}kg）`
      : "";
    const muscles = e.primary_muscles.length ? `（主练：${e.primary_muscles.join("/")}）` : "";
    return `  - ${tag} ${e.name} [motion_id=${e.motion_id}]${muscles}${load}（近半年 ${e.sessions_count} 次）`;
  };

  const equipmentList = profile.basics.available_equipment.length > 0
    ? profile.basics.available_equipment
    : [...inferredEquipment];

  const avgRir = rirValues.length > 0
    ? Math.round((rirValues.reduce((a, b) => a + b, 0) / rirValues.length) * 10) / 10
    : null;

  const avgSessionWorkingSets = fused.volume.training_days > 0
    ? Math.round((fused.volume.total_working_sets / fused.volume.training_days) * 10) / 10
    : 0;

  const historyTableLines = [
    `| 解剖肌群 | 发展优先级 | 目标区间(试运行) | 近${days}天周均直接组 | 近${days}天周均间接组(0.5×) | 单次最高直接组 |`,
    "|---|---|---|---|---|---|",
    ...VOLUME_POOL_MUSCLES.map((m) => {
      const pConf = profile.muscle_priorities.find((x) => x.muscle === m);
      const v = fused.volume.by_muscle[m];
      const pri = pConf ? priorityLabel(pConf.priority) : "二级（持续发展）";
      const rng = pConf && pConf.priority !== 0
        ? `${pConf.target_weekly_sets}组 [${pConf.explore_range[0]}–${pConf.explore_range[1]}]`
        : "0组（放弃直接训练）";
      return `| ${m} | ${pri} | ${rng} | ${v.weekly_avg_direct} | ${v.weekly_avg_indirect} | ${v.max_single_session_direct} |`;
    }),
  ];

  const modeInstructions = mode === "json"
    ? [
        `### 12｜输出格式与可导入 JSON 契约（必须遵守）`,
        ``,
        `请先按第 03–11 节给出清晰可读的分析、16 肌群容量池表格、容量切割矩阵、每日训练动作表、渐进超负荷与 3–4 周期动态调整说明；`,
        `随后在回复的**最末尾**，严格附带一个 \`\`\`json ... \`\`\` 代码块，使其可被我的训练系统 \`gym-log\` 一键解析导入与自动跑 6 项确定性核查。`,
        ``,
        `JSON 硬性约束：`,
        `1. \`schema_version\` 固定为 \`"1.0"\`。`,
        `2. \`muscle_pools\` 中每个肌群的 \`weekly_direct_sets\` 必须精确等于 \`days\` 中对应 \`set_type="working"\` 动作组数之和。`,
        `3. \`cycle.target_weekly_working_sets\` 必须等于所有训练日唯一正式工作组总和（热身组 \`set_type="warmup"\` 不计入，且双主肌群动作不重复计数）。`,
        `4. 优先复用上面动作库中带 \`motion_id\` 的熟悉动作并准确填入 \`motion_id\`；若引入新动作可将 \`motion_id\` 置为 \`null\` 并说明加入理由。`,
        `5. 严禁包含任何「明确排除动作」及其高相似变式；单侧动作左右各一轮仅记 \`1\` 组（不要翻倍）。`,
        `6. \`muscle_length_bias\` 仅用 \`"lengthened" | "mid" | "shortened" | "mixed"\`，\`resistance_profile\` 仅用 \`"descending" | "constant" | "ascending" | "nonlinear"\`，\`recovery_cost\` 仅用 \`"low" | "medium" | "high"\`。`,
        ``,
        `标准 JSON 契约示例：`,
        JSON_OUTPUT_CONTRACT_BLOCK,
      ]
    : [
        `### 12｜协作模式：先核查信息缺口并讨论容量分配`,
        ``,
        `请先核查上面已自动填充的个人画像、${days} 天融合训练数据和恢复基线是否存在关键信息缺口（如体脂、具体器械阻力结构、近期睡眠或伤病细节）；`,
        `如存在需要补充的关键问题，请先列出并允许我分批回答，与我对齐 16 肌群容量池与分化节奏后，再生成最终可导入计划。`,
      ];

  const healthSummary = buildHealthBaselineAndGroupLines(
    healthData.daily,
    healthData.exercises,
    fused.group_sessions_28d,
  );

  const prompt = [
    `# 自然健身高频训练与容量切割 AI Prompt（已预填充真实历史数据）`,
    ``,
    `### 01｜角色与任务`,
    `你是一名循证健身教练、肌肥大研究者和训练周期规划专家。`,
    `你熟悉机械张力、肌肥大剂量反应关系、高频训练、容量切割、刺激疲劳比（SFR）、肌肉长度、阻力曲线、软组织恢复、渐进超负荷及自然健身者的长期训练规划。`,
    `你的任务是帮助我寻找可持续的**肌肥大综合净收益最大化区间**，并制定能够根据个人反馈持续迭代的训练计划。核心优先级：**休息与恢复 ＞ 高质量训练 ＞ 饮食优化**。`,
    ``,
    `### 02｜已预填充的个人训练档案与真实历史数据（融合超猩与自训）`,
    ``,
    `**基础信息**`,
    ...formatProfileBasicsLines(profile),
    ``,
    `**当前训练阶段与营养**`,
    ...formatStageLines(profile),
    ``,
    `**既往训练情况（近 ${days} 天超猩私教 + 自训融合统计，已剥离热身/恢复组并修正单侧 1:1 组数口径）**`,
    `- 历史场次：共 ${fused.sessions_analyzed} 场（超猩私教 ${fused.pt_sessions} 场、自训 ${fused.self_sessions} 场、超猩团课 ${fused.group_classes_window} 场）`,
    `- 正式工作组：近 ${days} 天共 ${fused.volume.total_working_sets} 组（周均 ${fused.volume.weekly_avg_working_sets} 组，单次训练日均 ${avgSessionWorkingSets} 组；另含已剥离热身/激活组 ${fused.volume.total_warmup_sets} 组）`,
    `- 常用 RIR 与特殊技术：${avgRir != null ? `近期记录平均 RIR ≈ ${avgRir}` : `偏好 RIR ${profile.schedule.preferred_rir || "1-2"}（历史暂缺逐组 RIR）`}；递减组 ${fused.volume.total_dropset_sets} 组、超级组 ${fused.volume.total_superset_sets} 组`,
    ``,
    `**16 解剖肌群发展需求与历史基线**（当前目标区间仅作试运行参考，需 3–4 周期后验证）`,
    ...historyTableLines,
    ``,
    `**个人动作库与偏好约束**`,
    `- **核心追踪 / 高 SFR 熟悉动作**（核心动作请长期稳定保留用于追踪双进展）：`,
    ...(coreAndFav.length ? coreAndFav.slice(0, 20).map(fmtEx) : ["  - （暂未手动标记，请参考下方高频历史动作）"]),
    `- **超猩私教常用带练动作（已有神经肌肉适应与负重基准）**：`,
    ...(ptTop.length ? ptTop.map(fmtEx) : ["  - （近半年无超猩私教动作明细）"]),
    ...(selfTop.length
      ? [`- **自主训练高频动作**：`, ...selfTop.map(fmtEx)]
      : []),
    `- **可用器械清单**：${equipmentList.length ? equipmentList.join("、") : "商业健身房常规自由重量与固定器械（未显式限制）"}`,
    `- **明确排除动作（硬约束：严禁安排，且默认禁止使用高相似变式替代）**：`,
    ...(excludedList.length
      ? excludedList.map((e) => `  - **${e.name}** [motion_id=${e.motion_id}]${e.exclude_variants ? "（含禁止高相似变式）" : ""}${e.note ? ` — ${e.note}` : ""}`)
      : ["  - 暂无明确排除动作"]),
    ...(cautionList.length
      ? [
          `- **关节/肌腱警示动作（需控制负荷与频次）**：`,
          ...cautionList.map((c) => `  - ${c.name} [motion_id=${c.motion_id}]${c.joints.length ? `（关注关节：${c.joints.join("、")}）` : ""}${c.note ? ` — ${c.note}` : ""}`),
        ]
      : []),
    ``,
    `**时间主权、日常活动量、有氧与恢复条件**`,
    `- 每周可练天数：${profile.schedule.days_per_week} 天 ｜ 期望分化节奏：${profile.schedule.split_label}（${profile.schedule.train_days}练${profile.schedule.rest_days}休）`,
    `- 单次训练时长上限：${profile.schedule.session_duration_cap_min} 分钟 ｜ 单次正式工作组软上限：${profile.schedule.session_working_sets_cap} 组`,
    `- 日常有氧与超猩团课负荷：${fused.group_cardio.prompt_summary}${profile.schedule.cardio_routine ? `；另补充有氧安排：${profile.schedule.cardio_routine}` : ""}`,
    ...formatRecoverySection(prefsAndRecovery.recovery),
    ...healthSummary.lines,
    ``,
    `### 03｜确定初始训练容量`,
    `根据我的训练历史、训练水平、肌群优先级、营养条件和恢复能力，评估合理的初始周容量。`,
    `参考 MV、MEV、MAV、MRV 等实践框架，考虑训练容量增加所带来的边际收益递减与疲劳成本变化（综合净收益＝预期肌肥大收益－恢复与疲劳成本）。`,
    `请输出：建议初始周总容量、建议日均训练容量、各肌群直接周容量、动态容量探索区间及容量分配理由。`,
    `禁止直接套用统一的每周 10–20 组模板，禁止直接照搬职业健美运动员容量；初始容量属于待验证的个人规划估计，不得将理论曲线峰值描述为已证实的个人最佳容量。`,
    ``,
    `### 04｜建立解剖学肌群容量池`,
    `严格按上述 16 个标准解剖肌群建立容量池（背阔肌/上背肌群/竖脊肌分开，三角肌前/中/后束分开，臀大肌/臀中小肌/大腿内收肌/股四头肌/腘绳肌/小腿/腹肌分开）。`,
    `容量统计 7 条规则：`,
    `1. 热身组单独记录，严禁计入正式容量池。`,
    `2. 正式工作组按照主要目标肌群归类。`,
    `3. 单侧动作左右各完成一轮按该肌群 1 组统计，同时按约 1.8× 考虑实际训练耗时。`,
    `4. 复合动作的间接刺激单独记录。`,
    `5. 可使用 0.5 组作为部分间接刺激的粗略估算，并根据实际动作调整。`,
    `6. 同一实际工作组只计入一次全身正式组总量，禁止重复累加。`,
    `7. 递减组、超级组等特殊训练技术单独标注并考虑额外恢复成本。`,
    `输出表格：肌群｜发展优先级｜直接周容量｜间接刺激来源｜建议频率｜分配理由。`,
    ``,
    `### 05｜执行高频容量切割`,
    `将各肌群周容量分散到不同训练日，遵守 10 条原则：优先保证重点肌群质量、减少后半程低质量容量堆积、允许小肌群穿插、大肌群按解剖区域切割、重点肌群尽量在前半程、兼顾直接与间接刺激恢复间隔、避免高疲劳动作相邻日重叠、保护肌腱关节软组织、每日容量均衡、避免过度碎片化。`,
    `在周容量相同的情况下，高频训练用于分散疲劳、提高单组质量，不要仅凭 mTOR 激活窗口推断高频必然带来更多肌肥大。`,
    `输出完整容量切割矩阵：肌群｜D1｜D2｜……｜周容量｜刺激频率，并明确每天优先肌群、正式组数和休息日。`,
    ``,
    `### 06｜动作库匹配与阻力曲线优化`,
    `优先使用我已熟悉的动作；严格尊重明确排除动作，不得将其变式作为默认替代；新增动作须说明理由、预期收益和替代方案。`,
    `为每个动作评估：肌肉长度侧重（偏拉长位/偏中间位/偏缩短位/混合）、阻力特性（下降/相对恒定/上升/非线性，缺具体器械结构时注明为估计）、恢复成本（较低/中等/较高，综合局部疲劳、肌肉损伤、肌腱关节负担、稳定性、轴向负荷、全身疲劳与熟悉度）。`,
    `同一肌群在不同训练日合理穿插不同长度侧重、阻力特性和恢复成本的动作；不要预设所有拉长位都高损伤，也不要预设上升阻力一定低疲劳；保留长期追踪的核心动作。`,
    ``,
    `### 07｜生成每日完整训练计划`,
    `输出每个训练日详细动作表：动作｜目标肌群｜正式组数｜次数范围｜RIR｜组间休息｜肌肉长度侧重｜阻力特性｜恢复成本｜替代动作。`,
    `排序综合考虑发展优先级、机械张力、协同肌预疲劳、稳定性、局部及全身疲劳与次日恢复需求；所有组数必须与容量切割矩阵严格一致。`,
    ``,
    `### 08｜建立渐进超负荷机制`,
    `设置合理的次数范围、RIR 与组间休息，优先通过双进展（增加有效次数、增加重量、提高稳定性与有效行程、在相同 RIR 下提升表现）推进；当正式工作组达到次数上限且技术与 RIR 稳定时逐步加片；避免频繁更换核心动作。`,
    ``,
    `### 09｜建立动态容量调整机制`,
    `先执行 3–4 个训练周期再评估：`,
    `- 情况 A（持续进步且恢复良好）：保持当前容量。`,
    `- 情况 B（进步停滞但恢复充分）：先检查饮食、睡眠、动作技术、RIR 与记录完整性，稳定后再为该肌群 +1–2 组/周。`,
    `- 情况 C（局部恢复不足）：减少该肌群容量，调整间隔、动作搭配或力竭程度。`,
    `- 情况 D（全身恢复不足）：降低整体负担，必要时安排 1 周减量周期（正式组降 40–50%）。`,
    `- 情况 E（肌腱或关节持续不适）：调整动作、负荷、幅度与频率，持续或明显疼痛应接受专业评估。`,
    `每次优先调整 1–2 个肌群，避免同时大幅改变多个变量。`,
    ``,
    `### 10｜可视化输出`,
    `请尽可能生成：1) 各肌群周容量柱状图；2) 每日训练容量分布图；3) 肌群刺激频率热力图；4) 完整容量切割矩阵；5) 每日训练动作表；6) 动作恢复成本分类表；7) 容量与净收益概念曲线（必须标注为概念示意）；8) 每周期训练反馈与容量调整记录表。`,
    ``,
    `### 11｜最终限制及质量检查`,
    `输出前必须逐项核查：各肌群周容量与每日分配一致、每日动作组数与矩阵一致、每日之和与周总容量一致、无重复容量统计、符合个人动作库/器械/排除偏好、满足单次时长预算、无不合理连续刺激或高疲劳重叠、兼顾肌腱关节恢复、包含可执行渐进超负荷与后续动态调整方案。引用研究优先系统综述/荟萃分析/高质量 RCT，禁止编造文献或精确个人最佳容量。`,
    ``,
    ...modeInstructions,
  ].join("\n");

  return {
    prompt,
    mode,
    summary: {
      sessions_analyzed: fused.sessions_analyzed,
      pt_sessions: fused.pt_sessions,
      group_classes: fused.group_classes_28d,
      self_sessions: fused.self_sessions,
      working_sets_90d: fused.volume.total_working_sets,
      familiar_exercises_count: allFamiliar.length,
      excluded_count: excludedList.length,
      recovery_logs_count: prefsAndRecovery.recovery.length,
      health_days_analyzed: healthSummary.healthDaysAnalyzed,
      matched_group_hr_sessions: healthSummary.matchedGroupSessions.length,
    },
  };
}
