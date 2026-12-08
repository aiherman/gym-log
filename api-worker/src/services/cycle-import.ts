/**
 * 外部 AI 周期方案 JSON 解析、动作库模糊对齐、6 项确定性校验与落库持久化服务
 */
import type { D1Database } from "../env";
import { invalidateUserAnalyticsCache } from "../lib/analytics-cache";
import {
  extractJson,
  parseJsonArray,
  resolveVolumePoolMuscles,
} from "../lib/domain";
import { safeJson } from "../lib/http";
import {
  type CatalogExerciseMeta,
  type CautionExerciseRule,
  type CycleDayInput,
  type CycleExerciseItemInput,
  type CycleImportPayload,
  type CycleModuleInput,
  type CycleMusclePoolInput,
  type CycleValidationContext,
  type CycleValidationReport,
  type ExcludedExerciseRule,
  classifyEffectiveSetType,
  isWorkingSetType,
  validateCyclePlan,
} from "../lib/volume-engine";
import { createCustomExercise } from "../routes/exercises";
import { loadUserTrainingProfile } from "../routes/profile";

export interface FormattedValidationCheck {
  id: string;
  rule: number;
  name: string;
  status: "pass" | "warn" | "error";
  message: string;
  details: string[];
  issues: CycleValidationReport["issues"];
}

export interface FormattedValidationReport extends Omit<CycleValidationReport, "checks"> {
  ok: boolean;
  errors: number;
  warnings: number;
  checks: FormattedValidationCheck[];
}

export interface UnmatchedCandidate {
  motion_id: number;
  name: string;
  primary_muscles: string[];
  equipment: string[];
  score: number;
}

export interface UnmatchedExerciseItem {
  name: string;
  day_index: number;
  target_muscle?: string;
  candidates: UnmatchedCandidate[];
}

export interface ResolvedExerciseMatch {
  name: string;
  motion_id: number;
  matched_name: string;
  strategy: "override" | "motion_id" | "exact" | "fuzzy";
  score: number;
}

export interface ImportCycleRequest {
  raw_text?: string;
  payload?: unknown;
  create_missing_exercises?: boolean;
  exercise_overrides?: Record<string, number>;
  activate?: boolean;
}

export function formatValidationReport(report: CycleValidationReport): FormattedValidationReport {
  return {
    ...report,
    ok: report.valid,
    errors: report.error_count,
    warnings: report.warning_count,
    checks: report.checks.map((c, idx) => ({
      id: c.id,
      rule: idx + 1,
      name: c.name,
      status: c.status === "warning" ? "warn" : c.status,
      message: c.issues.length === 0 ? "核查通过" : c.issues.map((i) => i.message).join("；"),
      details: c.issues.map((i) => i.message),
      issues: c.issues,
    })),
  };
}

function normalizeName(s: string): string {
  return s
    .trim()
    .toLowerCase()
    .replace(/[\s\-_·・()（）【】[\]「」『』,，.。/\\]+/g, "");
}

function bigrams(s: string): Set<string> {
  const out = new Set<string>();
  if (s.length < 2) {
    if (s.length === 1) out.add(s);
    return out;
  }
  for (let i = 0; i < s.length - 1; i++) {
    out.add(s.slice(i, i + 2));
  }
  return out;
}

function scoreNameMatch(
  queryName: string,
  targetMuscle: string | null | undefined,
  candidate: CatalogExerciseMeta,
): number {
  const a = normalizeName(queryName);
  const b = normalizeName(candidate.name);
  if (!a || !b) return 0;
  if (a === b) return 1.0;

  let textScore = 0;
  if (a.includes(b) || b.includes(a)) {
    const ratio = Math.min(a.length, b.length) / Math.max(a.length, b.length);
    textScore = 0.72 + 0.22 * ratio;
  } else {
    const bgA = bigrams(a);
    const bgB = bigrams(b);
    let bgHit = 0;
    for (const g of bgA) if (bgB.has(g)) bgHit++;
    const bgUnion = bgA.size + bgB.size - bgHit;
    const jaccard = bgUnion > 0 ? bgHit / bgUnion : 0;

    const charsA = new Set(a.split(""));
    const charsB = new Set(b.split(""));
    let chHit = 0;
    for (const c of charsA) if (charsB.has(c)) chHit++;
    const chRatio = charsA.size > 0 ? chHit / Math.max(charsA.size, charsB.size) : 0;
    textScore = jaccard * 0.65 + chRatio * 0.35;
  }

  let bonus = 0;
  if (targetMuscle) {
    const targetPools = new Set(resolveVolumePoolMuscles([targetMuscle]));
    const candPools = resolveVolumePoolMuscles(candidate.primary_muscles);
    if (candPools.some((m) => targetPools.has(m))) {
      bonus += 0.14;
    }
  }

  return Math.min(0.99, Math.round((textScore + bonus) * 1000) / 1000);
}

function parseRepsRange(raw: unknown): [number, number] | null {
  if (Array.isArray(raw) && raw.length >= 2) {
    const lo = Number(raw[0]);
    const hi = Number(raw[1]);
    if (Number.isFinite(lo) && Number.isFinite(hi) && lo > 0 && hi > 0) {
      return [Math.min(lo, hi), Math.max(lo, hi)];
    }
  }
  if (typeof raw === "string") {
    const m = raw.match(/(\d+)\s*[-~–—至]\s*(\d+)/);
    if (m) {
      const lo = parseInt(m[1], 10);
      const hi = parseInt(m[2], 10);
      if (lo > 0 && hi > 0) return [Math.min(lo, hi), Math.max(lo, hi)];
    }
    const single = raw.match(/(\d+)/);
    if (single) {
      const v = parseInt(single[1], 10);
      if (v > 0) return [v, v];
    }
  }
  return null;
}

function normalizeCyclePayload(raw: unknown): { ok: true; data: CycleImportPayload } | { ok: false; error: string; message: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: "invalid_json", message: "未能解析到有效的训练周期 JSON 对象" };
  }
  const obj = raw as Record<string, unknown>;
  const rawDays = Array.isArray(obj.days) ? obj.days : [];
  if (rawDays.length === 0) {
    return { ok: false, error: "days_required", message: "JSON 中缺少非空的 days 训练日数组" };
  }

  const days: CycleDayInput[] = rawDays.map((d: any, idx: number) => {
    const dayIndex = Number.isInteger(Number(d?.day_index)) && Number(d?.day_index) > 0
      ? Number(d.day_index)
      : idx + 1;

    let rawModules: any[] = [];
    if (Array.isArray(d?.modules)) {
      rawModules = d.modules;
    } else if (Array.isArray(d?.exercises)) {
      rawModules = [{ name: "主要练习", items: d.exercises }];
    } else if (Array.isArray(d?.items)) {
      rawModules = [{ name: "主要练习", items: d.items }];
    }

    const modules: CycleModuleInput[] = rawModules
      .filter((m) => m && typeof m === "object")
      .map((m: any) => ({
        name: String(m.name || "主要练习").trim(),
        items: (Array.isArray(m.items) ? m.items : Array.isArray(m.exercises) ? m.exercises : [])
          .filter((it: any) => it && typeof it === "object" && String(it.name || "").trim())
          .map((it: any): CycleExerciseItemInput => {
            const repsRange = parseRepsRange(it.reps_range);
            const rawReps = it.reps != null && Number.isFinite(Number(it.reps)) ? Number(it.reps) : null;
            const reps = rawReps ?? (repsRange ? repsRange[1] : null);
            const rawMotionId = it.motion_id ?? it.id;
            const motionId = rawMotionId != null && Number.isInteger(Number(rawMotionId)) && Number(rawMotionId) !== 0
              ? Number(rawMotionId)
              : null;
            return {
              name: String(it.name).trim(),
              motion_id: motionId,
              set_type: typeof it.set_type === "string" ? it.set_type.trim() : null,
              target_muscle: typeof it.target_muscle === "string" && it.target_muscle.trim()
                ? it.target_muscle.trim()
                : null,
              primary_muscles: Array.isArray(it.primary_muscles) ? parseJsonArray(it.primary_muscles) : undefined,
              secondary_muscles: Array.isArray(it.secondary_muscles) ? parseJsonArray(it.secondary_muscles) : undefined,
              sets: Number(it.sets) || 0,
              reps,
              reps_range: repsRange ?? (typeof it.reps_range === "string" ? it.reps_range : null),
              duration_s: it.duration_s != null && Number.isFinite(Number(it.duration_s)) ? Number(it.duration_s) : null,
              rir: it.rir ?? it.target_rir ?? null,
              rest_s: it.rest_s != null && Number.isFinite(Number(it.rest_s)) ? Number(it.rest_s) : null,
              unilateral: it.unilateral ?? null,
              equipment: Array.isArray(it.equipment) ? parseJsonArray(it.equipment) : undefined,
              muscle_length_bias: it.muscle_length_bias ?? null,
              resistance_profile: it.resistance_profile ?? null,
              recovery_cost: it.recovery_cost ?? it.recovery_cost_tier ?? null,
              recovery_cost_tier: it.recovery_cost_tier ?? it.recovery_cost ?? null,
              axial_load: it.axial_load ?? null,
              alternatives: Array.isArray(it.alternatives) ? parseJsonArray(it.alternatives) : [],
              cue: typeof it.cue === "string" ? it.cue.trim() : null,
            };
          }),
      }))
      .filter((m) => m.items.length > 0);

    const rawType = String(d?.day_type || "").trim().toLowerCase();
    const isRest = rawType === "rest" || rawType === "休息" || (modules.length === 0 && /休|rest|恢复/i.test(String(d?.title || "")));

    return {
      day_index: dayIndex,
      day_type: isRest ? "rest" : "train",
      title: String(d?.title || (isRest ? `D${dayIndex} · 主动恢复与休息日` : `D${dayIndex} · 训练日`)).trim(),
      priority_muscles: parseJsonArray(d?.priority_muscles),
      estimated_duration_min: d?.estimated_duration_min != null && Number.isFinite(Number(d.estimated_duration_min))
        ? Number(d.estimated_duration_min)
        : null,
      modules: isRest ? [] : modules,
    };
  });

  const computedTrainDays = days.filter((d) => d.day_type === "train").length;
  const computedRestDays = days.filter((d) => d.day_type === "rest").length;
  const rawCycle = (obj.cycle && typeof obj.cycle === "object" ? obj.cycle : {}) as Record<string, unknown>;
  const trainDays = Number.isInteger(Number(rawCycle.train_days)) && Number(rawCycle.train_days) >= 0
    ? Number(rawCycle.train_days)
    : computedTrainDays;
  const restDays = Number.isInteger(Number(rawCycle.rest_days)) && Number(rawCycle.rest_days) >= 0
    ? Number(rawCycle.rest_days)
    : computedRestDays;

  const musclePools: CycleMusclePoolInput[] = Array.isArray(obj.muscle_pools)
    ? obj.muscle_pools
        .filter((p: any) => p && typeof p === "object" && typeof p.muscle === "string" && p.muscle.trim())
        .map((p: any) => {
          let exploreRange: [number, number] | null = null;
          if (Array.isArray(p.explore_range) && p.explore_range.length >= 2) {
            const lo = Number(p.explore_range[0]);
            const hi = Number(p.explore_range[1]);
            if (Number.isFinite(lo) && Number.isFinite(hi)) exploreRange = [lo, hi];
          }
          return {
            muscle: String(p.muscle).trim(),
            priority: p.priority != null && Number.isFinite(Number(p.priority)) ? Number(p.priority) : null,
            weekly_direct_sets: Number(p.weekly_direct_sets) || 0,
            explore_range: exploreRange,
            indirect_sources: Array.isArray(p.indirect_sources) ? parseJsonArray(p.indirect_sources) : [],
            suggested_freq: p.suggested_freq != null && Number.isFinite(Number(p.suggested_freq)) ? Number(p.suggested_freq) : null,
            rationale: typeof p.rationale === "string" ? p.rationale.trim() : null,
          };
        })
    : [];

  let matrix: Record<string, Record<number, number>> | undefined;
  if (obj.matrix && typeof obj.matrix === "object" && !Array.isArray(obj.matrix)) {
    const rawMat = obj.matrix as Record<string, unknown>;
    const candidate = (rawMat.by_muscle && typeof rawMat.by_muscle === "object" ? rawMat.by_muscle : rawMat) as Record<string, unknown>;
    const cleanMat: Record<string, Record<number, number>> = {};
    for (const [m, dMap] of Object.entries(candidate)) {
      if (!dMap || typeof dMap !== "object" || Array.isArray(dMap)) continue;
      const inner: Record<number, number> = {};
      for (const [dk, dv] of Object.entries(dMap as Record<string, unknown>)) {
        const di = Number(String(dk).replace(/^D/i, ""));
        const val = Number(dv);
        if (Number.isInteger(di) && di > 0 && Number.isFinite(val)) inner[di] = val;
      }
      if (Object.keys(inner).length > 0) cleanMat[m] = inner;
    }
    if (Object.keys(cleanMat).length > 0) matrix = cleanMat;
  }

  const normalized: CycleImportPayload = {
    schema_version: typeof obj.schema_version === "string" ? obj.schema_version : "1.0",
    cycle: {
      name: typeof rawCycle.name === "string" && rawCycle.name.trim()
        ? rawCycle.name.trim()
        : `容量切割周期 (${trainDays}练${restDays}休)`,
      split_label: typeof rawCycle.split_label === "string" && rawCycle.split_label.trim()
        ? rawCycle.split_label.trim()
        : `${trainDays}练${restDays}休`,
      train_days: trainDays,
      rest_days: restDays,
      target_weekly_working_sets: rawCycle.target_weekly_working_sets != null && Number.isFinite(Number(rawCycle.target_weekly_working_sets))
        ? Number(rawCycle.target_weekly_working_sets)
        : rawCycle.target_weekly_sets != null && Number.isFinite(Number(rawCycle.target_weekly_sets))
          ? Number(rawCycle.target_weekly_sets)
          : null,
      target_daily_avg_sets: rawCycle.target_daily_avg_sets != null && Number.isFinite(Number(rawCycle.target_daily_avg_sets))
        ? Number(rawCycle.target_daily_avg_sets)
        : null,
      notes: typeof rawCycle.notes === "string" ? rawCycle.notes.trim() : null,
    },
    ...(musclePools.length > 0 ? { muscle_pools: musclePools } : {}),
    ...(matrix ? { matrix } : {}),
    days,
  };

  return { ok: true, data: normalized };
}

export function extractCyclePayload(
  rawText?: string,
  payload?: unknown,
): { ok: true; data: CycleImportPayload } | { ok: false; error: string; message: string } {
  if (payload && typeof payload === "object") {
    return normalizeCyclePayload(payload);
  }
  const text = typeof rawText === "string" ? rawText.trim() : "";
  if (!text) {
    return { ok: false, error: "empty_input", message: "请粘贴外部 AI 生成的 JSON 或包含 JSON 代码块的完整回复" };
  }

  // Prefer the last fenced json block containing days/cycle (LLMs often output prose + example + final JSON)
  const fenceRegex = /```(?:json)?\s*([\s\S]*?)```/gi;
  const fencedCandidates: unknown[] = [];
  let m: RegExpExecArray | null;
  while ((m = fenceRegex.exec(text)) !== null) {
    try {
      const parsed = JSON.parse(m[1].trim());
      if (parsed && typeof parsed === "object") fencedCandidates.push(parsed);
    } catch {
      // ignore malformed fence
    }
  }
  for (let i = fencedCandidates.length - 1; i >= 0; i--) {
    const c = fencedCandidates[i] as Record<string, unknown>;
    if (Array.isArray(c.days)) {
      return normalizeCyclePayload(c);
    }
  }
  if (fencedCandidates.length > 0) {
    return normalizeCyclePayload(fencedCandidates[fencedCandidates.length - 1]);
  }

  const parsed = extractJson(text);
  if (!parsed) {
    return { ok: false, error: "json_parse_failed", message: "未能在输入内容中提取到合法的 JSON，请确认包含完整大括号结构" };
  }
  return normalizeCyclePayload(parsed);
}

export interface UserValidationResources {
  catalogList: (CatalogExerciseMeta & { image?: string | null; unit?: string | null; difficulty?: number | null })[];
  catalogMap: Map<number, CatalogExerciseMeta & { image?: string | null; unit?: string | null; difficulty?: number | null }>;
  excludedExercises: ExcludedExerciseRule[];
  cautionExercises: CautionExerciseRule[];
  validationCtx: CycleValidationContext;
}

export async function loadUserValidationResources(
  db: D1Database,
  userId: string,
): Promise<UserValidationResources> {
  const [profile, batchRes] = await Promise.all([
    loadUserTrainingProfile(db, userId),
    (async () => {
      try {
        return await db.batch<Record<string, unknown>>([
          db.prepare(
            `SELECT motion_id, name, image, unit, difficulty,
                    primary_muscles, secondary_muscles, equipment, category, movement_pattern, unilateral,
                    muscle_length_bias, resistance_profile, recovery_cost_tier,
                    fatigue_factors_json, indirect_weights_json
             FROM exercises
             WHERE is_custom = 0 OR is_custom IS NULL OR created_by_user_id = ?
             ORDER BY total_occurrences DESC, name ASC`,
          ).bind(userId),
          db.prepare(
            `SELECT p.motion_id, p.pref_status, p.exclude_variants, p.caution_joints_json, p.note, e.name
             FROM user_exercise_prefs p
             JOIN exercises e ON e.motion_id = p.motion_id
             WHERE p.user_id = ?`,
          ).bind(userId),
        ]);
      } catch {
        const exRes = await db.prepare(
          `SELECT motion_id, name, image, unit, difficulty,
                  primary_muscles, secondary_muscles, equipment, category, movement_pattern, unilateral
           FROM exercises ORDER BY total_occurrences DESC, name ASC`,
        ).all<Record<string, unknown>>();
        return [exRes, { results: [] }];
      }
    })(),
  ]);

  const catalogList: (CatalogExerciseMeta & { image?: string | null; unit?: string | null; difficulty?: number | null })[] =
    (batchRes[0].results || []).map((r) => ({
      motion_id: Number(r.motion_id),
      name: String(r.name),
      image: typeof r.image === "string" ? r.image : null,
      unit: typeof r.unit === "string" ? r.unit : "TIMES",
      difficulty: r.difficulty != null ? Number(r.difficulty) : null,
      primary_muscles: parseJsonArray(r.primary_muscles),
      secondary_muscles: parseJsonArray(r.secondary_muscles),
      equipment: parseJsonArray(r.equipment),
      category: typeof r.category === "string" ? r.category : null,
      movement_pattern: typeof r.movement_pattern === "string" ? r.movement_pattern : null,
      unilateral: r.unilateral != null ? Number(r.unilateral) : 0,
      muscle_length_bias: typeof r.muscle_length_bias === "string" ? r.muscle_length_bias : null,
      resistance_profile: typeof r.resistance_profile === "string" ? r.resistance_profile : null,
      recovery_cost_tier: typeof r.recovery_cost_tier === "string" ? r.recovery_cost_tier : null,
      fatigue_factors_json: (r.fatigue_factors_json as string | null) ?? null,
      indirect_weights_json: (r.indirect_weights_json as string | null) ?? null,
    }));

  const catalogMap = new Map<number, CatalogExerciseMeta & { image?: string | null; unit?: string | null; difficulty?: number | null }>();
  for (const item of catalogList) catalogMap.set(item.motion_id, item);

  const excludedExercises: ExcludedExerciseRule[] = [];
  const cautionExercises: CautionExerciseRule[] = [];
  for (const p of batchRes[1].results || []) {
    const status = String(p.pref_status);
    if (status === "excluded") {
      excludedExercises.push({
        motion_id: Number(p.motion_id),
        name: String(p.name),
        exclude_variants: Boolean(Number(p.exclude_variants ?? 1)),
      });
    } else if (status === "caution") {
      cautionExercises.push({
        motion_id: Number(p.motion_id),
        name: String(p.name),
        caution_joints: parseJsonArray(p.caution_joints_json),
        note: typeof p.note === "string" ? p.note : null,
      });
    }
  }

  const validationCtx: CycleValidationContext = {
    excludedExercises,
    cautionExercises,
    availableEquipment: profile.basics.available_equipment.length > 0 ? profile.basics.available_equipment : undefined,
    maxSessionDurationMin: profile.schedule.session_duration_cap_min || 90,
    maxDailyWorkingSets: profile.schedule.session_working_sets_cap || 18,
    exerciseCatalog: catalogMap,
  };

  return {
    catalogList,
    catalogMap,
    excludedExercises,
    cautionExercises,
    validationCtx,
  };
}

export async function resolveAndValidateCycle(
  db: D1Database,
  userId: string,
  inputPayload: CycleImportPayload,
  overrides?: Record<string, number>,
) {
  const resources = await loadUserValidationResources(db, userId);
  const { catalogList, catalogMap, validationCtx } = resources;

  const exactByNorm = new Map<string, CatalogExerciseMeta>();
  for (const ex of catalogList) {
    const norm = normalizeName(ex.name);
    if (norm && !exactByNorm.has(norm)) exactByNorm.set(norm, ex);
  }

  const resolvedMatches: ResolvedExerciseMatch[] = [];
  const unmatched: UnmatchedExerciseItem[] = [];
  const seenUnmatchedKey = new Set<string>();

  const clonedPayload: CycleImportPayload = {
    ...inputPayload,
    cycle: { ...inputPayload.cycle },
    muscle_pools: inputPayload.muscle_pools ? inputPayload.muscle_pools.map((p) => ({ ...p })) : undefined,
    days: inputPayload.days.map((d) => ({
      ...d,
      priority_muscles: [...(d.priority_muscles || [])],
      modules: (d.modules || []).map((m) => ({
        ...m,
        items: (m.items || []).map((it) => ({ ...it })),
      })),
    })),
  };

  for (const day of clonedPayload.days) {
    for (const mod of day.modules || []) {
      for (const item of mod.items || []) {
        const effectiveType = classifyEffectiveSetType({
          explicitSetType: item.set_type,
          moduleName: mod.name,
          exerciseName: item.name,
        });
        const isWorking = isWorkingSetType(effectiveType);

        // 0. Explicit override from UI
        const overrideId = overrides && overrides[item.name] != null ? Number(overrides[item.name]) : null;
        if (overrideId && catalogMap.has(overrideId)) {
          const cat = catalogMap.get(overrideId)!;
          item.motion_id = overrideId;
          resolvedMatches.push({
            name: item.name,
            motion_id: overrideId,
            matched_name: cat.name,
            strategy: "override",
            score: 1,
          });
          continue;
        }

        // 1. Existing valid motion_id
        if (item.motion_id != null && catalogMap.has(item.motion_id)) {
          const cat = catalogMap.get(item.motion_id)!;
          resolvedMatches.push({
            name: item.name,
            motion_id: item.motion_id,
            matched_name: cat.name,
            strategy: "motion_id",
            score: 1,
          });
          continue;
        }

        // Reset unknown motion_id that wasn't found in DB
        item.motion_id = null;

        // 2. Exact normalized name match
        const norm = normalizeName(item.name);
        const exact = exactByNorm.get(norm);
        if (exact) {
          item.motion_id = exact.motion_id;
          resolvedMatches.push({
            name: item.name,
            motion_id: exact.motion_id,
            matched_name: exact.name,
            strategy: "exact",
            score: 1,
          });
          continue;
        }

        // 3. Score candidates
        const scored = catalogList
          .map((cand) => ({
            cand,
            score: scoreNameMatch(item.name, item.target_muscle, cand),
          }))
          .filter((x) => x.score >= 0.25)
          .sort((a, b) => b.score - a.score)
          .slice(0, 5);

        const top = scored[0];
        const second = scored[1];
        const topNorm = top ? normalizeName(top.cand.name) : "";
        const isStrongContainment =
          top &&
          (norm.includes(topNorm) || topNorm.includes(norm)) &&
          Math.min(norm.length, topNorm.length) >= 3 &&
          top.score >= 0.88 &&
          (!second || top.score - second.score >= 0.08);

        if (isStrongContainment && top) {
          item.motion_id = top.cand.motion_id;
          resolvedMatches.push({
            name: item.name,
            motion_id: top.cand.motion_id,
            matched_name: top.cand.name,
            strategy: "fuzzy",
            score: top.score,
          });
          continue;
        }

        // Unmatched: require interactive resolution for working exercises (warmups stay optional)
        if (isWorking) {
          const uKey = `${day.day_index}::${item.name}`;
          if (!seenUnmatchedKey.has(uKey)) {
            seenUnmatchedKey.add(uKey);
            unmatched.push({
              name: item.name,
              day_index: day.day_index,
              ...(item.target_muscle ? { target_muscle: item.target_muscle } : {}),
              candidates: scored.map((s) => ({
                motion_id: s.cand.motion_id,
                name: s.cand.name,
                primary_muscles: Array.isArray(s.cand.primary_muscles) ? s.cand.primary_muscles : [],
                equipment: Array.isArray(s.cand.equipment) ? s.cand.equipment : [],
                score: s.score,
              })),
            });
          }
        }
      }
    }
  }

  const rawValidation = validateCyclePlan(clonedPayload, validationCtx);
  const validation = formatValidationReport(rawValidation);

  return {
    parsed: clonedPayload,
    resolved_matches: resolvedMatches,
    unmatched,
    validation,
    rawValidation,
    resources,
  };
}

export function buildWorkoutPlanModulesFromCycleDay(
  day: CycleDayInput,
  catalogMap: Map<number, CatalogExerciseMeta & { image?: string | null; unit?: string | null; difficulty?: number | null }>,
) {
  return (day.modules || []).map((mod) => ({
    name: mod.name,
    items: (mod.items || []).map((it) => {
      const cat = it.motion_id != null ? catalogMap.get(it.motion_id) : undefined;
      const repsRange = parseRepsRange(it.reps_range);
      const effectiveSetType = classifyEffectiveSetType({
        explicitSetType: it.set_type,
        moduleName: mod.name,
        exerciseName: it.name,
        category: cat?.category,
      });
      const isWarmup = effectiveSetType === "warmup";
      const primary = it.primary_muscles && it.primary_muscles.length > 0
        ? it.primary_muscles
        : it.target_muscle
          ? [it.target_muscle]
          : Array.isArray(cat?.primary_muscles)
            ? cat.primary_muscles
            : [];
      return {
        id: it.motion_id ?? 0,
        motion_id: it.motion_id ?? null,
        name: it.name,
        image: cat?.image ?? null,
        primary_muscles: primary,
        equipment: it.equipment ?? (Array.isArray(cat?.equipment) ? cat.equipment : []),
        difficulty: cat?.difficulty ?? null,
        unilateral: it.unilateral != null ? (it.unilateral ? 1 : 0) : (cat?.unilateral ? 1 : 0),
        unit: cat?.unit ?? (it.duration_s ? "SECOND" : "TIMES"),
        sets: Math.max(1, Number(it.sets) || 1),
        reps: it.reps ?? (repsRange ? repsRange[1] : (isWarmup ? null : 10)),
        reps_range: repsRange ?? it.reps_range ?? null,
        duration_s: it.duration_s ?? (isWarmup ? 45 : null),
        load_kg: null,
        rest_s: it.rest_s ?? (isWarmup ? 30 : 90),
        tempo: null,
        cue: it.cue || "",
        set_type: effectiveSetType,
        target_muscle: it.target_muscle ?? primary[0] ?? null,
        rir: it.rir ?? (isWarmup ? null : "1-2"),
        target_rir: it.rir ?? (isWarmup ? null : "1-2"),
        muscle_length_bias: it.muscle_length_bias ?? cat?.muscle_length_bias ?? null,
        resistance_profile: it.resistance_profile ?? cat?.resistance_profile ?? null,
        recovery_cost: it.recovery_cost ?? it.recovery_cost_tier ?? cat?.recovery_cost_tier ?? null,
        recovery_cost_tier: it.recovery_cost_tier ?? it.recovery_cost ?? cat?.recovery_cost_tier ?? null,
        alternatives: it.alternatives || [],
      };
    }),
  }));
}

export function buildMatrixStorageObject(
  payload: CycleImportPayload,
  rawValidation: CycleValidationReport,
) {
  const byMuscle: Record<string, Record<string, number>> = {};
  const declaredByMuscle = new Map<string, CycleMusclePoolInput>();
  for (const p of payload.muscle_pools || []) {
    const resolved = resolveVolumePoolMuscles([p.muscle]);
    const key = resolved[0] || p.muscle;
    declaredByMuscle.set(key, p);
  }

  const musclePools = rawValidation.summary.matrix.map((row) => {
    const dayObj: Record<string, number> = {};
    for (const [di, val] of Object.entries(row.days)) {
      dayObj[String(di)] = val;
    }
    byMuscle[row.muscle] = dayObj;
    const decl = declaredByMuscle.get(row.muscle);
    return {
      muscle: row.muscle,
      priority: decl?.priority ?? (row.weekly_direct_sets > 0 ? 2 : 0),
      weekly_direct_sets: row.weekly_direct_sets,
      weekly_indirect_sets: row.weekly_indirect_sets,
      explore_range: decl?.explore_range ?? undefined,
      indirect_sources: decl?.indirect_sources ?? [],
      suggested_freq: decl?.suggested_freq ?? row.frequency,
      rationale: decl?.rationale ?? undefined,
    };
  });

  return {
    muscle_pools: musclePools,
    by_muscle: byMuscle,
    rows: rawValidation.summary.matrix,
  };
}

export async function loadCycleDetail(
  db: D1Database,
  userId: string,
  cycleId: number,
): Promise<Record<string, unknown> | null> {
  const [cycleRes, daysRes, logsRes] = await db.batch<Record<string, unknown>>([
    db.prepare(
      `SELECT id, user_id, name, split_label, train_days, rest_days, target_weekly_sets,
              round_count, status, matrix_json, validation_json, source, notes, created_at, updated_at
       FROM training_cycles WHERE id=? AND user_id=?`,
    ).bind(cycleId, userId),
    db.prepare(
      `SELECT cd.id, cd.cycle_id, cd.day_index, cd.day_type, cd.title, cd.priority_muscles_json,
              cd.estimated_duration_min, cd.workout_plan_id,
              wp.modules_json
       FROM cycle_days cd
       LEFT JOIN workout_plans wp ON wp.id = cd.workout_plan_id AND wp.user_id = ?
       WHERE cd.cycle_id = ?
       ORDER BY cd.day_index ASC`,
    ).bind(userId, cycleId),
    db.prepare(
      `SELECT id, cycle_id, round_from, round_to, diagnosis_case, muscle,
              old_weekly_sets, new_weekly_sets, rationale, created_at
       FROM cycle_adjustment_logs
       WHERE user_id = ? AND cycle_id = ?
       ORDER BY created_at DESC, id DESC`,
    ).bind(userId, cycleId),
  ]);

  const c = cycleRes.results?.[0];
  if (!c) return null;

  const currentRound = (Number(c.round_count) || 0) + 1;
  let completedDayIndices = new Set<number>();
  try {
    const doneRes = await db.prepare(
      `SELECT DISTINCT cycle_day_index
       FROM sessions
       WHERE user_id = ? AND cycle_id = ? AND cycle_round = ? AND cycle_day_index IS NOT NULL`,
    ).bind(userId, cycleId, currentRound).all<{ cycle_day_index: number }>();
    completedDayIndices = new Set((doneRes.results || []).map((r) => Number(r.cycle_day_index)));
  } catch {
    // ignore
  }

  const days = (daysRes.results || []).map((d) => {
    const modules = d.modules_json ? safeJson<any[]>(d.modules_json) : [];
    let workingSets = 0;
    if (Array.isArray(modules)) {
      for (const mod of modules) {
        for (const it of mod?.items || []) {
          const st = classifyEffectiveSetType({
            explicitSetType: it.set_type,
            moduleName: mod.name,
            exerciseName: it.name,
          });
          if (isWorkingSetType(st)) workingSets += Number(it.sets) || 0;
        }
      }
    }
    const dayIndex = Number(d.day_index);
    return {
      id: Number(d.id),
      cycle_id: Number(d.cycle_id),
      day_index: dayIndex,
      day_type: String(d.day_type) as "train" | "rest",
      title: String(d.title),
      priority_muscles: parseJsonArray(d.priority_muscles_json),
      estimated_duration_min: d.estimated_duration_min != null ? Number(d.estimated_duration_min) : null,
      workout_plan_id: d.workout_plan_id != null ? Number(d.workout_plan_id) : null,
      modules: Array.isArray(modules) ? modules : [],
      working_sets: workingSets,
      completed_in_current_round: completedDayIndices.has(dayIndex),
    };
  });

  const trainDaysList = days.filter((d) => d.day_type !== "rest");
  const nextDay = trainDaysList.find((d) => !d.completed_in_current_round) ?? trainDaysList[0] ?? days[0] ?? null;
  const completedCount = trainDaysList.filter((d) => d.completed_in_current_round).length;

  const matrixParsed = c.matrix_json ? safeJson<any>(c.matrix_json) : null;
  const validationParsed = c.validation_json ? safeJson<any>(c.validation_json) : null;
  const musclePools = Array.isArray(matrixParsed?.muscle_pools)
    ? matrixParsed.muscle_pools
    : Array.isArray(matrixParsed)
      ? matrixParsed
      : [];

  const trainDaysNum = Number(c.train_days) || trainDaysList.length || 1;
  const targetWeekly = c.target_weekly_sets != null ? Number(c.target_weekly_sets) : null;

  return {
    id: Number(c.id),
    name: String(c.name),
    split_label: typeof c.split_label === "string" ? c.split_label : `${c.train_days}练${c.rest_days}休`,
    train_days: Number(c.train_days) || 0,
    rest_days: Number(c.rest_days) || 0,
    target_weekly_sets: targetWeekly,
    target_daily_avg_sets: targetWeekly != null && trainDaysNum > 0
      ? Math.round((targetWeekly / trainDaysNum) * 10) / 10
      : null,
    round_count: Number(c.round_count) || 0,
    status: String(c.status),
    source: typeof c.source === "string" ? c.source : "external_ai",
    notes: typeof c.notes === "string" ? c.notes : null,
    muscle_pools: musclePools,
    matrix: matrixParsed,
    validation: validationParsed,
    days,
    adjustment_logs: logsRes.results || [],
    next_day_index: nextDay?.day_index ?? null,
    next_day: nextDay,
    completed_days_in_round: completedCount,
    created_at: c.created_at,
    updated_at: c.updated_at,
  };
}

export async function importCycleFromJson(
  env: { DB: D1Database },
  userId: string,
  body: ImportCycleRequest,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const extracted = extractCyclePayload(body.raw_text, body.payload);
  if (!extracted.ok) {
    return {
      status: 400,
      body: { ok: false, error: extracted.error, message: extracted.message },
    };
  }

  let resolved = await resolveAndValidateCycle(env.DB, userId, extracted.data, body.exercise_overrides);

  // Interactive resolution path: HTTP 200 with needs_resolution=true so UI can map/create
  if (resolved.unmatched.length > 0 && !body.create_missing_exercises) {
    return {
      status: 200,
      body: {
        ok: false,
        needs_resolution: true,
        unmatched: resolved.unmatched,
        resolved_matches: resolved.resolved_matches,
        parsed: resolved.parsed,
        validation: resolved.validation,
      },
    };
  }

  // Create missing custom exercises if requested
  if (resolved.unmatched.length > 0 && body.create_missing_exercises) {
    const createdByName = new Map<string, number>();
    for (const day of resolved.parsed.days) {
      for (const mod of day.modules || []) {
        for (const item of mod.items || []) {
          if (item.motion_id != null) continue;
          const eff = classifyEffectiveSetType({
            explicitSetType: item.set_type,
            moduleName: mod.name,
            exerciseName: item.name,
          });
          if (!isWorkingSetType(eff)) continue;

          if (createdByName.has(item.name)) {
            item.motion_id = createdByName.get(item.name)!;
            continue;
          }
          const primaryMuscles = item.primary_muscles && item.primary_muscles.length > 0
            ? item.primary_muscles
            : item.target_muscle
              ? [item.target_muscle]
              : ["胸肌"];
          const created = await createCustomExercise(env.DB, userId, {
            name: item.name,
            primary_muscles: primaryMuscles,
            secondary_muscles: item.secondary_muscles || [],
            equipment: item.equipment || [],
            unilateral: Boolean(item.unilateral),
            muscle_length_bias: typeof item.muscle_length_bias === "string" ? item.muscle_length_bias : null,
            resistance_profile: typeof item.resistance_profile === "string" ? item.resistance_profile : null,
            recovery_cost_tier: typeof (item.recovery_cost ?? item.recovery_cost_tier) === "string"
              ? String(item.recovery_cost ?? item.recovery_cost_tier)
              : null,
          });
          const newId = Number(created.motion_id ?? created.id);
          createdByName.set(item.name, newId);
          item.motion_id = newId;
        }
      }
    }

    // Re-resolve & re-validate with newly created custom exercises in catalog
    resolved = await resolveAndValidateCycle(env.DB, userId, resolved.parsed, body.exercise_overrides);
  }

  const shouldActivate = body.activate !== false;
  if (shouldActivate) {
    await env.DB.prepare(
      "UPDATE training_cycles SET status='archived', updated_at=datetime('now') WHERE user_id=? AND status='active'",
    ).bind(userId).run();
  }

  const matrixObj = buildMatrixStorageObject(resolved.parsed, resolved.rawValidation);
  const targetWeeklySets =
    resolved.parsed.cycle.target_weekly_working_sets ?? resolved.rawValidation.summary.weekly_working_sets;

  const insertedCycle = await env.DB.prepare(
    `INSERT INTO training_cycles
      (user_id, name, split_label, train_days, rest_days, target_weekly_sets, round_count, status, matrix_json, validation_json, source, notes)
     VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?, 'external_ai', ?) RETURNING id`,
  ).bind(
    userId,
    resolved.parsed.cycle.name,
    resolved.parsed.cycle.split_label || `${resolved.parsed.cycle.train_days}练${resolved.parsed.cycle.rest_days}休`,
    resolved.parsed.cycle.train_days,
    resolved.parsed.cycle.rest_days,
    Math.round(targetWeeklySets),
    shouldActivate ? "active" : "archived",
    JSON.stringify(matrixObj),
    JSON.stringify(resolved.validation),
    resolved.parsed.cycle.notes ?? null,
  ).first<{ id: number }>();

  const cycleId = Number(insertedCycle?.id);

  // Persist per-day workout_plans (source='cycle_import') & cycle_days
  for (const day of resolved.parsed.days) {
    let workoutPlanId: number | null = null;
    if (day.day_type === "train" && (day.modules || []).length > 0) {
      const planModules = buildWorkoutPlanModulesFromCycleDay(day, resolved.resources.catalogMap);
      const daySummary = resolved.rawValidation.summary.days.find((ds) => ds.day_index === day.day_index);
      const planRes = await env.DB.prepare(
        `INSERT INTO workout_plans
          (user_id, name, stage, stage_name, goal_parts, duration_min, source, reasoning, modules_json)
         VALUES (?, ?, 'P3', '容量切割周期', ?, ?, 'cycle_import', ?, ?) RETURNING id`,
      ).bind(
        userId,
        `${resolved.parsed.cycle.name} · ${day.title}`,
        JSON.stringify(day.priority_muscles || []),
        day.estimated_duration_min ?? daySummary?.estimated_duration_min ?? 60,
        resolved.parsed.cycle.notes || `由周期「${resolved.parsed.cycle.name}」导入`,
        JSON.stringify(planModules),
      ).first<{ id: number }>();
      workoutPlanId = planRes?.id != null ? Number(planRes.id) : null;
    }

    const daySummary = resolved.rawValidation.summary.days.find((ds) => ds.day_index === day.day_index);
    await env.DB.prepare(
      `INSERT INTO cycle_days
        (cycle_id, day_index, day_type, title, priority_muscles_json, estimated_duration_min, workout_plan_id)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).bind(
      cycleId,
      day.day_index,
      day.day_type,
      day.title,
      JSON.stringify(day.priority_muscles || []),
      day.estimated_duration_min ?? daySummary?.estimated_duration_min ?? null,
      workoutPlanId,
    ).run();
  }

  await invalidateUserAnalyticsCache(env, userId);

  const cycle = await loadCycleDetail(env.DB, userId, cycleId);
  return {
    status: 200,
    body: {
      ok: true,
      cycle_id: cycleId,
      cycle,
      validation: resolved.validation,
      unmatched: [],
    },
  };
}
