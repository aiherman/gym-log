/**
 * 统一的 Session → Plan 转换模块（供保存为计划、广场抄课、教练课复用共用）
 */
import type { D1Database } from "../env";
import { parseInterval, parseJsonArray } from "./domain";

export interface SessionPlanItem {
  id: number;
  name: string;
  image: string | null;
  primary_muscles: string[];
  equipment: string[];
  difficulty: number | null;
  unilateral: number | null;
  unit: string | null;
  historical_max_kg: number | null;
  sets: number;
  reps: number | null;
  duration_s: number | null;
  load_kg: number | null;
  rest_s: number | null;
  tempo: string | null;
  cue: string;
}

export interface SessionPlanModule {
  name: string;
  items: SessionPlanItem[];
}

export interface SessionPlanMeta {
  training_id: number;
  date: string | null;
  trainer: string | null;
  plan_title: string | null;
  plan_image: string | null;
  plan_series: string | null;
  plan_part: string | null;
  plan_training_stage: number | null;
}

export type LoadSessionPlanResult =
  | { ok: true; modules: SessionPlanModule[]; goalParts: string[]; meta: SessionPlanMeta }
  | { ok: false; error: string; message?: string };

export interface LoadSessionPlanOptions {
  /** 是否保留原作者的 historical_max_kg（抄课=false，本人复用/转计划=true） */
  includeHistoricalMax?: boolean;
  /** 是否保留动作 cue（description） */
  includeCue?: boolean;
}

export async function loadSessionPlanData(
  env: { DB: D1Database },
  ownerId: string,
  tid: number,
  opts: LoadSessionPlanOptions = {},
): Promise<LoadSessionPlanResult> {
  const includeMax = opts.includeHistoricalMax ?? false;
  const includeCue = opts.includeCue ?? false;

  const [sessRes, modRows, actions, sets] = await env.DB.batch<any>([
    env.DB.prepare(
      `SELECT training_id, date, trainer, plan_title, plan_image, plan_series, plan_part, plan_training_stage
       FROM sessions WHERE user_id=? AND training_id=?`,
    ).bind(ownerId, tid),
    env.DB.prepare(
      "SELECT id, data_order, module_name FROM modules WHERE user_id=? AND training_id=? ORDER BY data_order",
    ).bind(ownerId, tid),
    env.DB.prepare(
      `SELECT am.id, am.module_id, am.data_order, am.motion_id, am.max_rm_kg, am.description,
              e.name AS motion_name, e.image AS motion_image, e.unit, e.unilateral,
              e.primary_muscles, e.equipment, e.difficulty
       FROM action_motions am
       LEFT JOIN exercises e ON e.motion_id = am.motion_id
       WHERE am.user_id=? AND am.training_id=?
       ORDER BY am.data_order`,
    ).bind(ownerId, tid),
    env.DB.prepare(
      `SELECT act.action_motion_id, act.required, act.rm_kg, act.times, act.second, act.interval_raw
       FROM action_motions am
       JOIN action_sets act ON act.action_motion_id = am.id
       WHERE am.user_id=? AND am.training_id=?
       ORDER BY act.action_motion_id, act.data_order`,
    ).bind(ownerId, tid),
  ]);

  const s = (sessRes.results?.[0] as SessionPlanMeta | undefined) ?? null;
  if (!s) return { ok: false, error: "session_not_found" };

  const modules = (modRows.results || []) as { id: number; data_order: number; module_name: string }[];
  if (modules.length === 0) {
    return { ok: false, error: "session_has_no_actions", message: "该场次无详细动作数据（可能是团课）" };
  }

  const setsByAM = new Map<number, any[]>();
  for (const st of sets.results || []) {
    if (!setsByAM.has(st.action_motion_id)) setsByAM.set(st.action_motion_id, []);
    setsByAM.get(st.action_motion_id)!.push(st);
  }

  const actionsByMod = new Map<number, any[]>();
  for (const a of actions.results || []) {
    if (!actionsByMod.has(a.module_id)) actionsByMod.set(a.module_id, []);
    actionsByMod.get(a.module_id)!.push(a);
  }

  const modulesOut: SessionPlanModule[] = [];
  for (const m of modules) {
    const items: SessionPlanItem[] = [];
    for (const a of actionsByMod.get(m.id) || []) {
      const acts = setsByAM.get(a.id) || [];
      const req = acts.filter((x) => x.required);
      const active = req.length > 0 ? req : acts;
      const setCount = active.length || 1;
      const first = active[0] || {};
      const [restS] = parseInterval(first.interval_raw);

      const maxRm = active.reduce((acc, x) => Math.max(acc, Number(x.rm_kg) || 0), 0);
      const maxTimes = active.reduce((acc, x) => Math.max(acc, Number(x.times) || 0), 0);
      const maxSec = active.reduce((acc, x) => Math.max(acc, Number(x.second) || 0), 0);

      items.push({
        id: a.motion_id,
        name: a.motion_name || `#${a.motion_id}`,
        image: a.motion_image ?? null,
        primary_muscles: includeMax ? parseJsonArray(a.primary_muscles) : [],
        equipment: includeMax ? parseJsonArray(a.equipment) : [],
        difficulty: a.difficulty ?? null,
        unilateral: a.unilateral ?? null,
        unit: a.unit ?? null,
        historical_max_kg: includeMax ? (a.max_rm_kg ?? null) : null,
        sets: setCount,
        reps: first.times ?? (maxTimes > 0 ? maxTimes : null),
        duration_s: first.second ?? (maxSec > 0 && !first.times ? maxSec : null),
        load_kg: first.rm_kg ?? (maxRm > 0 ? maxRm : null),
        rest_s: restS ?? 60,
        tempo: null,
        cue: includeCue ? (a.description || "") : "",
      });
    }
    if (items.length > 0) {
      modulesOut.push({ name: m.module_name || "训练模块", items });
    }
  }

  if (modulesOut.length === 0) {
    return { ok: false, error: "session_has_no_actions", message: "该场次无详细动作数据（可能是团课）" };
  }

  return {
    ok: true,
    modules: modulesOut,
    goalParts: s.plan_part ? [s.plan_part] : [],
    meta: s,
  };
}
