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
import { calcEstimated1RM } from "../routes/stats";

const DEBRIEF_MODEL = "@cf/qwen/qwen3-30b-a3b-fp8";

export interface DebriefExercise {
  motion_id: number;
  name: string;
  sets_count: number;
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
    total_reps: number;
    total_volume_kg: number;
  };
  hit_parts: string[];
  weekly_balance: { key: string; label: string; value: number }[];
  exercises: DebriefExercise[];
  ai_comment: string;
  ai_model: string;
  export_prompt: string;
}

function stripThinkTags(text: string): string {
  return text.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
}

export async function generateSessionDebrief(
  env: { DB: Env["DB"]; AI: Env["AI"] },
  userId: string,
  trainingId: number,
): Promise<Response> {
  const s = await env.DB.prepare(
    `SELECT training_id, date, start_time, class_name, plan_title, plan_part,
            training_type_label, trainer, box_name
     FROM sessions WHERE user_id=? AND training_id=?`,
  ).bind(userId, trainingId).first<any>();
  if (!s) return errorJson("not_found", 404);

  const weekStart = dateOffsetBjt(-6);
  const [bodyRows, actionRows, weekBLRows, weekAMRows] = await Promise.all([
    env.DB.prepare(
      "SELECT body_part, level FROM session_body_load WHERE user_id=? AND training_id=?",
    ).bind(userId, trainingId).all<{ body_part: string; level: string }>(),
    env.DB.prepare(
      `SELECT am.id, am.motion_id, e.name AS motion_name, e.primary_muscles
       FROM action_motions am
       JOIN exercises e ON e.motion_id = am.motion_id
       WHERE am.user_id=? AND am.training_id=?
       ORDER BY am.data_order`,
    ).bind(userId, trainingId).all<{ id: number; motion_id: number; motion_name: string; primary_muscles: string | null }>(),
    env.DB.prepare(
      `SELECT bl.body_part, bl.level, COUNT(*) AS n
       FROM session_body_load bl
       JOIN sessions s ON s.user_id=bl.user_id AND s.training_id=bl.training_id
       WHERE bl.user_id=? AND s.date >= ?
       GROUP BY bl.body_part, bl.level`,
    ).bind(userId, weekStart).all<{ body_part: string; level: string; n: number }>(),
    env.DB.prepare(
      `SELECT e.primary_muscles, COUNT(*) AS n
       FROM action_motions am
       JOIN sessions s ON s.user_id=am.user_id AND s.training_id=am.training_id
       JOIN exercises e ON e.motion_id=am.motion_id
       WHERE am.user_id=? AND s.date >= ?
         AND e.primary_muscles IS NOT NULL AND e.primary_muscles != '[]'
       GROUP BY e.primary_muscles`,
    ).bind(userId, weekStart).all<{ primary_muscles: string; n: number }>(),
  ]);

  const actionsList = actionRows.results || [];
  const amIdSet = new Set<number>(actionsList.map((a) => a.id));
  const motionIds = [...new Set<number>(actionsList.map((a) => Number(a.motion_id)).filter((n) => Number.isFinite(n)))];

  const setsByAM = new Map<number, { rm_kg: number | null; times: number | null; second: number | null }[]>();
  if (motionIds.length > 0 && s.date) {
    const placeholders = motionIds.map(() => "?").join(",");
    const setRows = await env.DB.prepare(
      `SELECT action_motion_id, rm_kg, times, second
       FROM action_sets
       WHERE user_id=? AND motion_id IN (${placeholders}) AND date=?
       ORDER BY action_motion_id, data_order`,
    ).bind(userId, ...motionIds, s.date).all<{ action_motion_id: number; rm_kg: number | null; times: number | null; second: number | null }>();

    for (const r of setRows.results || []) {
      if (!amIdSet.has(r.action_motion_id)) continue;
      if (!setsByAM.has(r.action_motion_id)) setsByAM.set(r.action_motion_id, []);
      setsByAM.get(r.action_motion_id)!.push(r);
    }
  }

  let totalSets = 0;
  let totalReps = 0;
  let totalVolumeKg = 0;
  const hitPartKeys = new Set<PartKey>();

  for (const b of bodyRows.results || []) {
    const k = bodyPartToKey(b.body_part);
    if (k) hitPartKeys.add(k);
  }

  const exercises: DebriefExercise[] = (actionRows.results || []).map((a) => {
    const list = setsByAM.get(a.id) || [];
    const muscles = parseJsonArray(a.primary_muscles);
    for (const m of muscles) {
      const k = bodyPartToKey(m);
      if (k) hitPartKeys.add(k);
    }

    let maxKg = 0;
    let best1RM = 0;
    let vol = 0;
    let repsSum = 0;
    const parts: string[] = [];

    for (const st of list) {
      const kg = Number(st.rm_kg) || 0;
      const reps = Number(st.times) || 0;
      const sec = Number(st.second) || 0;
      if (kg > maxKg) maxKg = kg;
      if (kg > 0) {
        const e1rm = calcEstimated1RM(kg, reps || 1);
        if (e1rm > best1RM) best1RM = e1rm;
      }
      if (kg > 0 && reps > 0) vol += kg * reps;
      repsSum += reps;

      if (kg > 0 && reps > 0) parts.push(`${kg}kg×${reps}`);
      else if (reps > 0) parts.push(`自重×${reps}`);
      else if (sec > 0) parts.push(`${sec}s`);
    }

    totalSets += list.length;
    totalReps += repsSum;
    totalVolumeKg += vol;

    return {
      motion_id: a.motion_id,
      name: a.motion_name,
      sets_count: list.length,
      total_reps: repsSum,
      max_kg: Math.round(maxKg * 10) / 10,
      e1rm_kg: Math.round(best1RM * 10) / 10,
      volume_kg: Math.round(vol),
      sets_summary: parts.join(" / ") || `${list.length} 组`,
      primary_muscles: muscles,
    };
  });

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
    ? exercises.map((e, i) =>
        `${i + 1}. **${e.name}**（${e.sets_count}组${e.volume_kg > 0 ? ` · 容量 ${e.volume_kg}kg` : ""}${e.e1rm_kg > 0 ? ` · 估算1RM ${e.e1rm_kg}kg` : ""}）：${e.sets_summary}`,
      ).join("\n")
    : "（本次为团课或无逐组明细记录）";

  const weekLine = weeklyBalance.map((w) => `${w.label}:${w.value}`).join(" / ");
  const exportPrompt = [
    `请作为专业力量与体能教练，对我的本次健身训练做一次深度复盘，并给出下次训练的渐进超负荷与肌群平衡建议：`,
    ``,
    `## 本次训练概览`,
    `- **日期**：${s.date}`,
    `- **课程/计划**：${title}（${typeLabel}${s.trainer ? ` · 教练 ${s.trainer}` : ""}${s.box_name ? ` · ${s.box_name}` : ""}）`,
    `- **核心数据**：共 ${exercises.length} 个动作 / ${totalSets} 组 / ${totalReps} 次 / 总容量 ${(totalVolumeKg / 1000).toFixed(2)} 吨（${Math.round(totalVolumeKg)} kg）`,
    `- **主要命中部位**：${hitParts.length ? hitParts.join("、") : (s.plan_part || "综合")}`,
    ``,
    `## 逐动作明细`,
    exLines,
    ``,
    `## 近 7 天部位负荷分布`,
    `- ${weekLine}`,
    ``,
    `## 请帮我分析`,
    `1. **容量与强度评估**：本次训练量、动作顺序和负重区间是否合理？`,
    `2. **肌群平衡**：结合近 7 天负荷，哪些部位偏弱或存在过度疲劳风险？`,
    `3. **渐进超负荷建议**：针对核心动作，下一次训练建议如何调整重量或次数？`,
    `4. **恢复与下次课建议**：未来 48-72 小时建议重点练什么部位、注意哪些恢复事项？`,
  ].join("\n");

  // 调用 Workers AI (Qwen3) 生成简短练后点评（失败时自动降级为规则点评）
  let aiComment = "";
  try {
    const sys = "你是专业健身教练。请根据用户的单次训练数据和近7天肌群负荷，用简洁中文输出3条简短复盘点评（每条1句话，总字数不超过180字）：1) 容量与强度亮点；2) 肌群平衡观察；3) 恢复与下次建议。不要输出思考过程。";
    const userMsg = `日期:${s.date} 课型:${typeLabel} 标题:${title}\n总计:${exercises.length}动作/${totalSets}组/容量${Math.round(totalVolumeKg)}kg\n命中部位:${hitParts.join("、") || "综合"}\n近7天负荷:${weekLine}\n动作:\n${exLines.slice(0, 1200)}`;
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
    aiComment = [
      `• **容量汇总**：本次完成 ${exercises.length} 个动作、${totalSets} 组，总容量 ${(totalVolumeKg / 1000).toFixed(2)}t，重点刺激了 ${hitParts.join("、") || "综合肌群"}。`,
      `• **肌群平衡**：近 7 天中 **${weak.join("、")}** 负荷相对偏低，下次排训可优先补齐。`,
      `• **恢复建议**：目标肌群建议预留 48 小时恢复，下一次同类动作可尝试在保持标准轨迹前提下小幅加重或加 1-2 次。`,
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
      total_reps: totalReps,
      total_volume_kg: Math.round(totalVolumeKg),
    },
    hit_parts: hitParts,
    weekly_balance: weeklyBalance,
    exercises,
    ai_comment: aiComment,
    ai_model: DEBRIEF_MODEL,
    export_prompt: exportPrompt,
  };

  return json(result);
}
