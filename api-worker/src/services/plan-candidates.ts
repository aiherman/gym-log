/**
 * 训练计划候选：从近 2 个月私教课里挑选最匹配用户请求的 top 3。
 */
import type { D1Database } from "../env";
import { dateOffsetBjt } from "../lib/date";
import {
  PART_ALIAS,
  STAGE_KEYWORDS,
  goalMainZone,
  parseJsonArray,
  titleZone,
  zoneOfBodyPart,
} from "../lib/domain";
import { errorJson, json, readJsonBody } from "../lib/http";
import { loadSessionPlanData } from "../lib/session-plan";

export interface CandReq {
  goal_parts?: string[];
  duration_min?: number;
  equipment?: string[];
  stage?: string;
  state?: { soreness?: string[]; injuries?: string[] };
}

export async function planCandidatesRoute(request: Request, env: { DB: D1Database }, userId: string): Promise<Response> {
  const req = await readJsonBody<CandReq>(request);
  const goalParts = req.goal_parts || [];
  const stage = req.stage;
  const equipment = new Set((req.equipment || []).map((s) => s.trim()));
  const injuries = new Set((req.state?.injuries || []).map((s) => s.trim()));

  const twoMonthsAgo = dateOffsetBjt(-60);
  const rows = await env.DB.prepare(
    `SELECT training_id, start_time, end_time, date, class_name, trainer,
            plan_id, plan_title, plan_image, plan_series, plan_goal, plan_part, plan_load_type,
            plan_training_stage, plan_training_total, plan_finish_count
     FROM sessions
     WHERE user_id=?
       AND (training_type_label='私教' OR order_type=20)
       AND has_detail=1
       AND date >= ?
     ORDER BY date DESC
     LIMIT 40`,
  ).bind(userId, twoMonthsAgo).all<any>();

  const sessions = rows.results || [];
  if (sessions.length === 0) return json({ items: [] });

  const tidList = sessions.map((s) => s.training_id);
  const tidPh = tidList.map(() => "?").join(",");
  const [blRows, exRows] = await Promise.all([
    env.DB.prepare(
      `SELECT training_id, body_part, level
       FROM session_body_load
       WHERE user_id=? AND training_id IN (${tidPh})`,
    ).bind(userId, ...tidList).all<{ training_id: number; body_part: string; level: string }>(),
    env.DB.prepare(
      `SELECT am.training_id, e.equipment, e.primary_muscles
       FROM action_motions am
       LEFT JOIN exercises e ON e.motion_id = am.motion_id
       WHERE am.user_id=? AND am.training_id IN (${tidPh})`,
    ).bind(userId, ...tidList).all<{ training_id: number; equipment: string | null; primary_muscles: string | null }>(),
  ]);

  const blByTid = new Map<number, { body_part: string; level: string }[]>();
  for (const r of blRows.results || []) {
    if (!blByTid.has(r.training_id)) blByTid.set(r.training_id, []);
    blByTid.get(r.training_id)!.push({ body_part: r.body_part, level: r.level });
  }

  const equipByTid = new Map<number, Set<string>>();
  const musclesByTid = new Map<number, Set<string>>();
  for (const r of exRows.results || []) {
    const eqs = parseJsonArray(r.equipment);
    if (eqs.length > 0) {
      if (!equipByTid.has(r.training_id)) equipByTid.set(r.training_id, new Set());
      for (const eq of eqs) equipByTid.get(r.training_id)!.add(eq);
    }
    const mus = parseJsonArray(r.primary_muscles);
    if (mus.length > 0) {
      if (!musclesByTid.has(r.training_id)) musclesByTid.set(r.training_id, new Set());
      for (const m of mus) musclesByTid.get(r.training_id)!.add(m);
    }
  }

  const now = Date.now();
  const targetParts = new Set<string>();
  for (const g of goalParts) for (const a of PART_ALIAS[g] || [g]) targetParts.add(a);

  const mainZone = goalMainZone(goalParts);
  const stageKw = stage ? STAGE_KEYWORDS[stage] || [] : [];

  const scored = sessions.map((s) => {
    let score = 0;
    const reasons: string[] = [];

    const bls = blByTid.get(s.training_id) || [];
    const zoneWeight = { upper: 0, core: 0, lower: 0, other: 0 };
    const hitParts = new Set<string>();
    let hitWeight = 0;

    for (const bl of bls) {
      const w = bl.level === "high" ? 3 : bl.level === "mid" ? 2 : 1;
      const zone = zoneOfBodyPart(bl.body_part);
      zoneWeight[zone] += w;
      if (targetParts.has(bl.body_part)) {
        hitParts.add(bl.body_part);
        hitWeight += w;
      }
    }
    score += hitWeight;

    const totalWeight = zoneWeight.upper + zoneWeight.core + zoneWeight.lower + zoneWeight.other;
    const upperRatio = totalWeight > 0 ? zoneWeight.upper / totalWeight : 0;
    const lowerRatio = totalWeight > 0 ? zoneWeight.lower / totalWeight : 0;
    const tz = titleZone(s.plan_part, s.plan_title);

    let dominanceOk = true;
    if (mainZone === "upper") {
      const loadOk = upperRatio >= 0.45 && zoneWeight.upper > zoneWeight.lower;
      const titleOk = tz !== "lower";
      dominanceOk = loadOk && titleOk;
      if (!loadOk) reasons.push(`下肢占比过高 (${Math.round(lowerRatio * 100)}%)`);
      else if (!titleOk) reasons.push(`教练标注为下肢课 (${s.plan_part || s.plan_title || ""})`);
    } else if (mainZone === "lower") {
      const loadOk = lowerRatio >= 0.45 && zoneWeight.lower > zoneWeight.upper;
      const titleOk = tz !== "upper";
      dominanceOk = loadOk && titleOk;
      if (!loadOk) reasons.push(`上肢占比过高 (${Math.round(upperRatio * 100)}%)`);
      else if (!titleOk) reasons.push(`教练标注为上肢课 (${s.plan_part || s.plan_title || ""})`);
    }

    if (s.plan_part) {
      for (const g of goalParts) {
        for (const a of PART_ALIAS[g] || []) {
          if (s.plan_part.includes(a) || a.includes(s.plan_part)) {
            score += 1;
            break;
          }
        }
      }
    }
    if (bls.length === 0 && s.plan_part) {
      for (const g of goalParts) {
        for (const a of PART_ALIAS[g] || []) {
          if (s.plan_part.includes(a)) {
            score += 2;
            hitParts.add(s.plan_part);
            break;
          }
        }
      }
    }
    if (hitParts.size > 0) reasons.unshift(`部位命中 ${[...hitParts].join("/")}`);

    let durMin = 0;
    if (s.start_time && s.end_time) {
      durMin = Math.round(
        (new Date(s.end_time.replace(" ", "T") + "Z").getTime() -
          new Date(s.start_time.replace(" ", "T") + "Z").getTime()) / 60000,
      );
    }

    if (stageKw.length > 0) {
      const stageText = `${s.plan_training_stage || ""} ${s.plan_goal || ""} ${s.plan_load_type || ""} ${s.plan_title || ""}`;
      for (const kw of stageKw) {
        if (stageText.includes(kw)) {
          score += 2;
          reasons.push(`阶段 ${stage} · ${kw}`);
          break;
        }
      }
    }

    const sessionEq = equipByTid.get(s.training_id) || new Set();
    if (equipment.size > 0 && sessionEq.size > 0) {
      let covered = 0;
      let uncovered = 0;
      for (const eq of sessionEq) {
        if (equipment.has(eq)) covered++;
        else if (eq !== "自重") uncovered++;
      }
      if (uncovered === 0 && covered > 0) {
        score += 2;
        reasons.push("所需器械齐全");
      } else if (covered > uncovered) {
        score += 1;
      } else if (uncovered > 0) {
        score -= uncovered * 0.5;
      }
    }

    if (injuries.size > 0) {
      const musc = musclesByTid.get(s.training_id) || new Set();
      for (const inj of injuries) {
        for (const m of musc) {
          if (m.includes(inj) || inj.includes(m)) {
            score -= 3;
            reasons.push(`⚠︎ 含 ${inj} 相关`);
            break;
          }
        }
      }
    }

    if (s.date) {
      const days = Math.floor((now - new Date(s.date + "T00:00:00Z").getTime()) / 86400_000);
      if (days <= 15) score += 1;
    }

    return {
      training_id: s.training_id,
      date: s.date,
      duration_min: durMin,
      class_name: s.class_name,
      trainer: s.trainer,
      plan_title: s.plan_title,
      plan_image: s.plan_image,
      plan_series: s.plan_series,
      plan_goal: s.plan_goal,
      plan_part: s.plan_part,
      plan_training_stage: s.plan_training_stage,
      hit_parts: [...hitParts],
      score: Math.round(score * 10) / 10,
      reasons,
      _dominanceOk: dominanceOk,
    };
  });

  const filtered = scored
    .filter((x) => x.hit_parts.length > 0 && x._dominanceOk && x.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 3)
    .map(({ _dominanceOk, ...rest }) => rest);

  return json({ items: filtered });
}

export async function planReuseRoute(
  env: { DB: D1Database },
  userId: string,
  trainingId: number,
  req: CandReq,
): Promise<Response> {
  const built = await loadSessionPlanData(env, userId, trainingId, {
    includeHistoricalMax: true,
    includeCue: true,
  });
  if (!built.ok) {
    const code = built.error === "session_not_found" ? "not_found" : "no_detail";
    return errorJson(code, 404);
  }

  const s = built.meta;
  return json({
    ok: true,
    source: "coach",
    training_id: s.training_id,
    duration_min: Number(req.duration_min) || 60,
    stage: req.stage,
    stage_name: s.plan_training_stage || null,
    goal_parts: req.goal_parts || [],
    reasoning: buildReuseNote(s),
    modules: built.modules,
    coach_info: {
      trainer: s.trainer,
      date: s.date,
      plan_title: s.plan_title,
      plan_image: s.plan_image,
    },
  });
}

function buildReuseNote(s: { date: string | null; trainer: string | null; plan_title: string | null; plan_training_stage: number | null }): string {
  const parts: string[] = [];
  parts.push(`本节课复用你 ${s.date} 由教练 ${s.trainer || "?"} 排的课`);
  if (s.plan_title) parts.push(`原课程：${s.plan_title}`);
  if (s.plan_training_stage) parts.push(`阶段：${s.plan_training_stage}`);
  parts.push("教练已经根据你的状态和目标精心设计过，直接按此执行即可。");
  return parts.join("。");
}
