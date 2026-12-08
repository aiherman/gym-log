/**
 * 自然健身容量切割与超猩融合纯计算引擎（零 IO / 零外部依赖）
 *
 * 覆盖 PRD §4（超猩融合口径）、§5 模块 2（16 解剖容量池 & 7 条统计铁律）、
 * §5 模块 4（Prompt §11 6 项确定性校验器）与 §5 模块 6（3-4 周期 A-E 动态调容诊断）。
 */
import {
  MUSCLE_LENGTH_BIAS_ENUM,
  RECOVERY_COST_TIER_ENUM,
  RESISTANCE_PROFILE_ENUM,
  SET_TYPE_ENUM,
  VOLUME_POOL_MUSCLES,
  VOLUME_POOL_REGION,
  type VolumePoolMuscle,
  type VolumePoolRegion,
  isNonWorkingExercise,
  isNonWorkingModule,
  isSupermonkeyWorkingModule,
  parseJsonArray,
  resolveVolumePoolMuscles,
} from "./domain";

// ==================== 核心枚举与基础类型 ====================

export type SetType = (typeof SET_TYPE_ENUM)[number];
export type MuscleLengthBias = (typeof MUSCLE_LENGTH_BIAS_ENUM)[number];
export type ResistanceProfile = (typeof RESISTANCE_PROFILE_ENUM)[number];
export type RecoveryCostTier = (typeof RECOVERY_COST_TIER_ENUM)[number];
export type ExercisePrefStatus = "core" | "favorite" | "excluded" | "caution";

/** 1=一级重点发展, 2=二级持续发展, 3=三级补充发展或维持, 0=放弃直接训练 */
export type MusclePriorityLevel = 0 | 1 | 2 | 3;

export type TrainingStageKind = "bulk" | "cut" | "recomp" | "maintain";
export type TrainingExperienceLevel = "beginner" | "intermediate" | "advanced";

// ==================== 训练者画像类型（PRD §5 模块 1） ====================

export interface TrainingProfileBasics {
  age?: number | null;
  gender?: "male" | "female" | "other" | string | null;
  height_cm?: number | null;
  weight_kg?: number | null;
  body_fat_pct?: number | null;
  training_years?: number | null;
  experience_level?: TrainingExperienceLevel | string | null;
  is_natural?: boolean;
  chronic_injuries_note?: string | null;
  recovery_factors_note?: string | null;
}

export interface TrainingProfileStage {
  goal?: TrainingStageKind | string | null;
  daily_calories_kcal?: number | null;
  weight_trend?: string | null;
  protein_g?: number | null;
  carbs_g?: number | null;
  expected_duration_weeks?: number | null;
  notes?: string | null;
}

export interface TrainingProfileSchedule {
  weekly_train_days?: number | null;
  split_rhythm?: string | null;
  train_days?: number | null;
  rest_days?: number | null;
  session_duration_min?: number | null;
  max_session_working_sets?: number | null;
  available_equipment?: string[];
  cardio_routine?: string | null;
}

export interface MusclePriorityItem {
  muscle: VolumePoolMuscle;
  priority: MusclePriorityLevel;
  target_weekly_sets?: number | null;
  explore_range?: [number, number] | null;
  note?: string | null;
}

export interface TrainingProfileData {
  user_id?: string;
  basics: TrainingProfileBasics;
  stage: TrainingProfileStage;
  schedule: TrainingProfileSchedule;
  muscle_priorities: MusclePriorityItem[];
  updated_at?: string | null;
}

export function createDefaultMusclePriorities(): MusclePriorityItem[] {
  return VOLUME_POOL_MUSCLES.map((muscle) => ({
    muscle,
    priority: 2,
    target_weekly_sets: null,
    explore_range: null,
    note: null,
  }));
}

export function createDefaultTrainingProfile(userId?: string): TrainingProfileData {
  return {
    ...(userId ? { user_id: userId } : {}),
    basics: { is_natural: true },
    stage: { goal: "bulk" },
    schedule: {
      weekly_train_days: 4,
      split_rhythm: "4练1休",
      train_days: 4,
      rest_days: 1,
      session_duration_min: 60,
      max_session_working_sets: 18,
      available_equipment: [],
    },
    muscle_priorities: createDefaultMusclePriorities(),
    updated_at: null,
  };
}

// ==================== 周期导入与校验类型（PRD §5 模块 4 & 5） ====================

export interface CycleMetaInput {
  name: string;
  split_label?: string | null;
  train_days: number;
  rest_days: number;
  target_weekly_working_sets?: number | null;
  target_daily_avg_sets?: number | null;
  notes?: string | null;
}

export interface CycleMusclePoolInput {
  muscle: string;
  priority?: MusclePriorityLevel | number | null;
  weekly_direct_sets: number;
  explore_range?: [number, number] | null;
  indirect_sources?: string[];
  suggested_freq?: number | null;
  rationale?: string | null;
}

export interface CycleExerciseItemInput {
  name: string;
  motion_id?: number | null;
  set_type?: SetType | string | null;
  target_muscle?: string | null;
  primary_muscles?: string[];
  secondary_muscles?: string[];
  sets: number;
  reps?: number | null;
  reps_range?: [number, number] | string | null;
  duration_s?: number | null;
  rir?: number | string | null;
  rest_s?: number | null;
  unilateral?: boolean | number | null;
  equipment?: string[];
  muscle_length_bias?: MuscleLengthBias | string | null;
  resistance_profile?: ResistanceProfile | string | null;
  recovery_cost?: RecoveryCostTier | string | null;
  recovery_cost_tier?: RecoveryCostTier | string | null;
  axial_load?: "low" | "medium" | "high" | null;
  alternatives?: string[];
  cue?: string | null;
}

export interface CycleModuleInput {
  name: string;
  items: CycleExerciseItemInput[];
}

export interface CycleDayInput {
  day_index: number;
  day_type: "train" | "rest";
  title: string;
  priority_muscles?: string[];
  estimated_duration_min?: number | null;
  modules: CycleModuleInput[];
}

export interface CycleImportPayload {
  schema_version?: string;
  cycle: CycleMetaInput;
  muscle_pools?: CycleMusclePoolInput[];
  /** 可选显式切割矩阵：muscle -> { [day_index]: direct_sets } */
  matrix?: Record<string, Record<number, number>>;
  days: CycleDayInput[];
}

export interface ExcludedExerciseRule {
  motion_id?: number | null;
  name: string;
  exclude_variants?: boolean | number | null;
  variant_keywords?: string[];
}

export interface CautionExerciseRule {
  motion_id?: number | null;
  name: string;
  caution_joints?: string[];
  note?: string | null;
}

export interface CatalogExerciseMeta {
  motion_id: number;
  name: string;
  primary_muscles?: string[] | string | null;
  secondary_muscles?: string[] | string | null;
  equipment?: string[] | string | null;
  category?: string | null;
  movement_pattern?: string | null;
  unilateral?: number | boolean | null;
  muscle_length_bias?: string | null;
  resistance_profile?: string | null;
  recovery_cost_tier?: string | null;
  fatigue_factors_json?: string | Record<string, unknown> | null;
  indirect_weights_json?: string | Record<string, number> | null;
}

export interface CycleValidationContext {
  excludedExercises?: ExcludedExerciseRule[];
  cautionExercises?: CautionExerciseRule[];
  availableEquipment?: string[];
  maxSessionDurationMin?: number | null;
  /** 单肌群单次正式组数预警阈值，默认 8（>8 提醒，>10 强烈提醒） */
  maxMuscleSessionSets?: number;
  /** 单日总正式组数预警阈值，默认 18（>18 提醒，>20 强烈提醒） */
  maxDailyWorkingSets?: number;
  exerciseCatalog?:
    | Map<number, CatalogExerciseMeta>
    | Record<number, CatalogExerciseMeta>
    | readonly CatalogExerciseMeta[];
}

export type ValidationCheckId =
  | "weekly_daily_consistency"
  | "no_duplicate_total_sets"
  | "personal_constraints"
  | "consecutive_fatigue"
  | "biomechanical_diversity"
  | "diminishing_returns";

export type ValidationSeverity = "error" | "warning" | "info";

export interface CycleValidationIssue {
  check: ValidationCheckId;
  severity: ValidationSeverity;
  code: string;
  message: string;
  day_index?: number;
  muscle?: string;
  exercise_name?: string;
  details?: Record<string, unknown>;
}

export interface CycleValidationCheckResult {
  id: ValidationCheckId;
  name: string;
  status: "pass" | "warning" | "error";
  issues: CycleValidationIssue[];
}

export interface CycleComputedMatrixRow {
  muscle: VolumePoolMuscle;
  region: VolumePoolRegion;
  days: Record<number, number>;
  weekly_direct_sets: number;
  weekly_indirect_sets: number;
  frequency: number;
  declared_weekly_direct_sets: number | null;
}

export interface CycleComputedDaySummary {
  day_index: number;
  day_type: "train" | "rest";
  title: string;
  working_sets: number;
  warmup_sets: number;
  estimated_duration_min: number;
  declared_duration_min: number | null;
  muscle_direct_sets: Partial<Record<VolumePoolMuscle, number>>;
}

export interface CycleValidationReport {
  valid: boolean;
  status: "pass" | "warning" | "error";
  error_count: number;
  warning_count: number;
  checks: CycleValidationCheckResult[];
  issues: CycleValidationIssue[];
  summary: {
    train_days: number;
    rest_days: number;
    weekly_working_sets: number;
    daily_avg_working_sets: number;
    weekly_warmup_sets: number;
    days: CycleComputedDaySummary[];
    matrix: CycleComputedMatrixRow[];
  };
}

// ==================== 容量统计类型（PRD §4 & §5 模块 2） ====================

export interface ClassifySetTypeInput {
  explicitSetType?: string | null;
  /**
   * 为 true 时表示 explicitSetType 来自用户显式人工覆写（即使值为 'working' 也覆盖自动识别规则）；
   * 未传/false 时，非 'working' 值（warmup/dropset/superset/other）始终优先，
   * 'working' 会结合超猩模块与动作分类自动剔除热身/激活/恢复组（兼容 D1 默认值 DEFAULT 'working'）。
   */
  manualOverride?: boolean;
  techniqueTag?: string | null;
  source?: string | null;
  moduleName?: string | null;
  groupName?: string | null;
  exerciseName?: string | null;
  category?: string | null;
}

export interface RawActionSetInput {
  id?: number | string | null;
  data_order?: number | null;
  required?: number | boolean | null;
  alternate?: number | boolean | null;
  disabled?: number | boolean | null;
  rm_kg?: number | null;
  times?: number | null;
  second?: number | null;
  set_type?: string | null;
  rir?: number | null;
  technique_tag?: string | null;
  manual_override?: boolean;
}

export interface NormalizeActionSetsOptions {
  unilateral?: boolean | number | null;
  loadGroupDisabled?: boolean | number | null;
  source?: string | null;
  moduleName?: string | null;
  groupName?: string | null;
  exerciseName?: string | null;
  category?: string | null;
  /** 若调用方明确知道数据为旧版单侧组数翻倍写入格式，可显式开启 */
  legacyDoubledUnilateral?: boolean;
}

export interface NormalizedActionWorkingSetsResult {
  activeSets: RawActionSetInput[];
  workingRows: Array<RawActionSetInput & { effective_set_type: SetType }>;
  warmupSets: number;
  otherSets: number;
  dropsetSets: number;
  supersetSets: number;
  effectiveWorkingSets: number;
  unilateralPairedNormalized: boolean;
  isUnilateral: boolean;
  estimatedTimeMultiplier: number;
}

export interface VolumeSetRow {
  set_id?: number | string | null;
  action_motion_id?: number | string | null;
  training_id?: number | string | null;
  date: string;
  source?: string | null;
  module_name?: string | null;
  group_name?: string | null;
  load_group_disabled?: number | boolean | null;
  motion_id?: number | null;
  exercise_name?: string | null;
  category?: string | null;
  unilateral?: number | boolean | null;
  primary_muscles?: string[] | string | null;
  secondary_muscles?: string[] | string | null;
  indirect_weights_json?: string | Record<string, number> | null;
  data_order?: number | null;
  required?: number | boolean | null;
  alternate?: number | boolean | null;
  set_type?: string | null;
  rir?: number | null;
  technique_tag?: string | null;
  manual_override?: boolean;
  rm_kg?: number | null;
  times?: number | null;
  second?: number | null;
  /** 可选：预聚合模式（如计划预览），当非空时直接使用该组数而不做单侧逐行配对折半 */
  sets_count?: number | null;
}

export interface ComputeVolumePoolsOptions {
  days?: number;
  weeks?: number;
  defaultIndirectWeight?: number;
}

export interface VolumePoolEntry {
  muscle: VolumePoolMuscle;
  region: VolumePoolRegion;
  direct_sets: number;
  indirect_sets: number;
  effective_total_sets: number;
  frequency_days: number;
  indirect_frequency_days: number;
  total_frequency_days: number;
  weekly_avg_direct: number;
  weekly_avg_indirect: number;
  weekly_avg_frequency: number;
  dropset_sets: number;
  superset_sets: number;
  max_single_session_direct: number;
  last_trained_date: string | null;
}

export interface VolumePoolSummary {
  window_days: number;
  weeks: number;
  /** Rule 6: 全身唯一有效正式工作组总数（绝不因多主/间接肌群重复累加） */
  total_working_sets: number;
  weekly_avg_working_sets: number;
  /** Rule 1: 热身/激活/恢复组数单独统计，不计入正式容量池 */
  total_warmup_sets: number;
  total_other_sets: number;
  /** Rule 7: 特殊技术组单独标记 */
  total_dropset_sets: number;
  total_superset_sets: number;
  training_days: number;
  daily_working_sets: Record<string, number>;
  pools: VolumePoolEntry[];
  by_muscle: Record<VolumePoolMuscle, VolumePoolEntry>;
}

// ==================== 团课有氧/疲劳汇总类型（PRD §4.3） ====================

export interface GroupClassSessionInput {
  training_id?: number;
  date: string;
  class_name?: string | null;
  training_type?: number | string | null;
  training_type_label?: string | null;
  has_detail?: number | boolean | null;
  start_time?: string | null;
  end_time?: string | null;
}

export type GroupClassCategory =
  | "high_intensity_cardio"
  | "moderate_conditioning"
  | "low_recovery_mobility";

export type CardioFatigueTier = "high" | "moderate" | "low";

export interface GroupClassCardioItem {
  training_id?: number;
  date: string;
  class_name: string;
  category: GroupClassCategory;
  fatigue_tier: CardioFatigueTier;
  estimated_duration_min: number;
}

export interface GroupClassCardioSummary {
  window_days: number;
  total_sessions: number;
  weekly_avg_sessions: number;
  high_fatigue_sessions: number;
  moderate_fatigue_sessions: number;
  low_fatigue_sessions: number;
  /** 严格为 0：团课不虚构肌肥大直接组数 */
  hypertrophy_sets_added: 0;
  overall_cardio_load: "none" | "low" | "moderate" | "high";
  by_class_name: Array<{
    class_name: string;
    count: number;
    category: GroupClassCategory;
    fatigue_tier: CardioFatigueTier;
  }>;
  sessions: GroupClassCardioItem[];
  prompt_summary: string;
}

// ==================== 3-4 周期动态调容诊断类型（PRD §5 模块 6） ====================

export type CycleDiagnosisCase = "A" | "B" | "C" | "D" | "E";
export type PerformanceTrend = "progressing" | "stalled" | "regressing";
export type RecoveryStatus = "good" | "adequate" | "poor";
export type JointDiscomfortLevel = "none" | "mild" | "moderate" | "severe";

export interface CycleMuscleDiagnosisInput {
  muscle: VolumePoolMuscle | string;
  current_weekly_sets: number;
  rounds_completed: number;
  performance_trend?: PerformanceTrend;
  e1rm_change_pct?: number | null;
  reps_change?: number | null;
  local_recovery?: RecoveryStatus;
  local_soreness_persistent?: boolean;
  systemic_recovery?: RecoveryStatus;
  avg_sleep_hours?: number | null;
  avg_sleep_quality?: number | null;
  avg_stress_level?: number | null;
  avg_fatigue_level?: number | null;
  joint_discomfort?: JointDiscomfortLevel;
  joint_discomfort_rounds?: number;
  affected_joints?: string[];
  prerequisites_confirmed?: boolean;
}

export interface CycleReviewDiagnosis {
  muscle: string;
  diagnosis_case: CycleDiagnosisCase;
  case_label: string;
  ready_for_adjustment: boolean;
  old_weekly_sets: number;
  new_weekly_sets: number;
  recommended_delta_sets: number;
  deload_recommended: boolean;
  deload_reduction_pct?: number;
  seek_professional_eval: boolean;
  checklist: string[];
  actions: string[];
  rationale: string;
}

export interface CycleBatchReviewSummary {
  max_adjust_muscles: number;
  deload_recommended: boolean;
  diagnoses: CycleReviewDiagnosis[];
  priority_adjustments: CycleReviewDiagnosis[];
  deferred_adjustments: CycleReviewDiagnosis[];
}

// ==================== 内部工具函数 ====================

const SET_TYPE_SET = new Set<string>(SET_TYPE_ENUM);
const LENGTH_BIAS_SET = new Set<string>(MUSCLE_LENGTH_BIAS_ENUM);
const RESISTANCE_SET = new Set<string>(RESISTANCE_PROFILE_ENUM);
const RECOVERY_TIER_SET = new Set<string>(RECOVERY_COST_TIER_ENUM);

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function normalizeSetType(raw: string | null | undefined): SetType | null {
  if (!raw) return null;
  const s = raw.trim().toLowerCase();
  return SET_TYPE_SET.has(s) ? (s as SetType) : null;
}

function normalizeLengthBias(raw: string | null | undefined): MuscleLengthBias | null {
  if (!raw) return null;
  const s = raw.trim().toLowerCase();
  if (LENGTH_BIAS_SET.has(s)) return s as MuscleLengthBias;
  if (s.includes("拉长") || s.includes("stretch")) return "lengthened";
  if (s.includes("中间") || s.includes("中程")) return "mid";
  if (s.includes("缩短") || s.includes("顶峰")) return "shortened";
  if (s.includes("混合")) return "mixed";
  return null;
}

function normalizeResistanceProfile(raw: string | null | undefined): ResistanceProfile | null {
  if (!raw) return null;
  const s = raw.trim().toLowerCase();
  if (RESISTANCE_SET.has(s)) return s as ResistanceProfile;
  if (s.includes("下降")) return "descending";
  if (s.includes("恒定") || s.includes("相对恒定")) return "constant";
  if (s.includes("上升")) return "ascending";
  if (s.includes("非线性")) return "nonlinear";
  return null;
}

function normalizeRecoveryTier(raw: string | null | undefined): RecoveryCostTier | null {
  if (!raw) return null;
  const s = raw.trim().toLowerCase();
  if (RECOVERY_TIER_SET.has(s)) return s as RecoveryCostTier;
  if (s.includes("低") || s.includes("较低")) return "low";
  if (s.includes("中")) return "medium";
  if (s.includes("高") || s.includes("较高")) return "high";
  return null;
}

export function isWorkingSetType(setType: SetType): boolean {
  return setType === "working" || setType === "dropset" || setType === "superset";
}

export function parseIndirectWeights(raw: unknown): Partial<Record<VolumePoolMuscle, number>> {
  let obj: Record<string, unknown> | null = null;
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    obj = raw as Record<string, unknown>;
  } else if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (trimmed.startsWith("{")) {
      try {
        const parsed = JSON.parse(trimmed);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          obj = parsed as Record<string, unknown>;
        }
      } catch {
        obj = null;
      }
    }
  }
  if (!obj) return {};

  const out: Partial<Record<VolumePoolMuscle, number>> = {};
  for (const [key, val] of Object.entries(obj)) {
    const num = Number(val);
    if (!Number.isFinite(num) || num < 0) continue;
    const muscles = resolveVolumePoolMuscles([key]);
    for (const m of muscles) {
      out[m] = num;
    }
  }
  return out;
}

// ==================== 1. 组类型自动识别（PRD §4.1） ====================

export function classifyEffectiveSetType(input: ClassifySetTypeInput): SetType {
  const explicit = normalizeSetType(input.explicitSetType);
  const tag = (input.techniqueTag || "").trim().toLowerCase();
  const isManualOverride =
    input.manualOverride === true || tag === "manual_override" || tag === "manual_working";

  // 非 'working' 显式标记始终生效；若人工显式覆写为 'working' 也直接生效
  if (explicit) {
    if (explicit !== "working" || isManualOverride) {
      return explicit;
    }
  }

  // 动作本身属于 SMR / 拉伸 / mobility / recovery / activation / assessment
  if (isNonWorkingExercise(input.exerciseName, input.category)) {
    return "warmup";
  }

  // 模块名或分组名明确表示热身/激活/恢复/柔韧/评估
  if (isNonWorkingModule(input.moduleName, input.groupName)) {
    return "warmup";
  }

  // 超猩私教来源（smc-api）严格要求位于工作模块/抗阻力分组内
  const src = (input.source || "").trim().toLowerCase();
  if (src === "smc-api") {
    const hasModOrGroup = Boolean((input.moduleName || "").trim() || (input.groupName || "").trim());
    if (hasModOrGroup && !isSupermonkeyWorkingModule(input.moduleName, input.groupName)) {
      return "warmup";
    }
  }

  return "working";
}

// ==================== 2. 动作有效组归一化 & 单侧口径（PRD §4.1 & §4.2） ====================

const SIDE_TAG_SET = new Set(["left", "right", "l", "r", "左", "右", "左侧", "右侧"]);

function sameSetSignature(a: RawActionSetInput, b: RawActionSetInput): boolean {
  const numEq = (x: number | null | undefined, y: number | null | undefined) => {
    const nx = x == null ? null : Number(x);
    const ny = y == null ? null : Number(y);
    return nx === ny;
  };
  return numEq(a.rm_kg, b.rm_kg) && numEq(a.times, b.times) && numEq(a.second, b.second);
}

function allConsecutivePairsMatch(rows: readonly RawActionSetInput[]): boolean {
  if (rows.length < 2 || rows.length % 2 !== 0) return false;
  for (let i = 0; i < rows.length; i += 2) {
    if (!sameSetSignature(rows[i], rows[i + 1])) return false;
  }
  return true;
}

function hasDistinctPairs(rows: readonly RawActionSetInput[]): boolean {
  if (rows.length < 4 || rows.length % 2 !== 0) return false;
  for (let i = 2; i < rows.length; i += 2) {
    if (!sameSetSignature(rows[0], rows[i])) return true;
  }
  return false;
}

export function normalizeActionWorkingSets(
  sets: readonly RawActionSetInput[],
  options: NormalizeActionSetsOptions = {},
): NormalizedActionWorkingSetsResult {
  const hasAnyAlternateInInput = sets.some((s) => Boolean(s.alternate));
  const isUnilateral = Boolean(options.unilateral) || hasAnyAlternateInInput;
  const estimatedTimeMultiplier = isUnilateral ? 1.8 : 1.0;

  if (options.loadGroupDisabled) {
    return {
      activeSets: [],
      workingRows: [],
      warmupSets: 0,
      otherSets: 0,
      dropsetSets: 0,
      supersetSets: 0,
      effectiveWorkingSets: 0,
      unilateralPairedNormalized: false,
      isUnilateral,
      estimatedTimeMultiplier,
    };
  }

  // 1. 过滤 disabled 行，并按 data_order 稳定排序
  const nonDisabled = sets
    .map((s, idx) => ({ s, idx }))
    .filter(({ s }) => !s.disabled)
    .sort((a, b) => {
      const oa = a.s.data_order ?? a.idx;
      const ob = b.s.data_order ?? b.idx;
      return oa - ob || a.idx - b.idx;
    })
    .map(({ s }) => s);

  // 2. 遵循 session-plan.ts 口径：优先取 required=1，若全部未标 required=1 则回退取全部
  const requiredRows = nonDisabled.filter((s) => Boolean(s.required));
  const activeSets = requiredRows.length > 0 ? requiredRows : nonDisabled;

  // 3. 剥离热身/激活/恢复与 other 组，保留正式工作组（含 dropset/superset）
  const workingRows: Array<RawActionSetInput & { effective_set_type: SetType }> = [];
  let warmupSets = 0;
  let otherSets = 0;
  let rawDropsetSets = 0;
  let rawSupersetSets = 0;

  for (const row of activeSets) {
    const effectiveType = classifyEffectiveSetType({
      explicitSetType: row.set_type,
      manualOverride: row.manual_override,
      techniqueTag: row.technique_tag,
      source: options.source,
      moduleName: options.moduleName,
      groupName: options.groupName,
      exerciseName: options.exerciseName,
      category: options.category,
    });

    if (effectiveType === "warmup") {
      warmupSets++;
    } else if (effectiveType === "other") {
      otherSets++;
    } else {
      workingRows.push({ ...row, effective_set_type: effectiveType });
      if (effectiveType === "dropset") rawDropsetSets++;
      if (effectiveType === "superset") rawSupersetSets++;
    }
  }

  // 4. 单侧左右配对归并（PRD §4.2：左右各一轮 = 1 组有效容量，耗时 ×1.8）
  const n = workingRows.length;
  let unilateralPairedNormalized = false;

  if (isUnilateral && n >= 2 && n % 2 === 0) {
    const altCount = workingRows.filter((r) => Boolean(r.alternate)).length;
    const sideTagCount = workingRows.filter((r) =>
      SIDE_TAG_SET.has((r.technique_tag || "").trim().toLowerCase()),
    ).length;
    const hasExplicitRir = workingRows.some((r) => r.rir != null && Number.isFinite(Number(r.rir)));

    if (altCount >= n / 2) {
      // 超猩 alternate=1 偶数配对行（左右拆行）→ 归并
      unilateralPairedNormalized = true;
    } else if (sideTagCount >= n / 2) {
      // 显式左右侧标记行 → 归并
      unilateralPairedNormalized = true;
    } else if (options.legacyDoubledUnilateral) {
      // 显式声明为旧版双倍格式 → 归并
      unilateralPairedNormalized = true;
    } else if (!hasExplicitRir && allConsecutivePairsMatch(workingRows)) {
      // 无 RIR 的旧格式单侧数据：>=6 组偶数配对（旧 ai-plan 3组→6行 / 4组→8行）或 4 行阶梯配对（[15x12,15x12,20x10,20x10]）
      if (n >= 6 || (n === 4 && hasDistinctPairs(workingRows))) {
        unilateralPairedNormalized = true;
      }
    }
  }

  const effectiveWorkingSets = unilateralPairedNormalized ? n / 2 : n;
  const dropsetSets = unilateralPairedNormalized ? Math.ceil(rawDropsetSets / 2) : rawDropsetSets;
  const supersetSets = unilateralPairedNormalized ? Math.ceil(rawSupersetSets / 2) : rawSupersetSets;

  return {
    activeSets,
    workingRows,
    warmupSets,
    otherSets,
    dropsetSets,
    supersetSets,
    effectiveWorkingSets,
    unilateralPairedNormalized,
    isUnilateral,
    estimatedTimeMultiplier,
  };
}

// ==================== 3. 16 解剖容量池计算（PRD §5 模块 2） ====================

export function computeVolumePools(
  rows: readonly VolumeSetRow[],
  options: ComputeVolumePoolsOptions = {},
): VolumePoolSummary {
  const defaultIndirectWeight =
    options.defaultIndirectWeight !== undefined && options.defaultIndirectWeight >= 0
      ? options.defaultIndirectWeight
      : 0.5;
  const weeks =
    options.weeks && options.weeks > 0
      ? options.weeks
      : options.days && options.days > 0
      ? options.days / 7
      : 1;
  const windowDays = options.days && options.days > 0 ? options.days : Math.round(weeks * 7);

  // Rule 6 兜底：若提供了 set_id，先按唯一 set_id 去重，避免任何连接查询造成重复统计
  const dedupedRows: VolumeSetRow[] = [];
  const seenSetIds = new Set<string>();
  for (const r of rows) {
    if (r.set_id != null) {
      const key = String(r.set_id);
      if (seenSetIds.has(key)) continue;
      seenSetIds.add(key);
    }
    dedupedRows.push(r);
  }

  // 按 action_motion 分组，确保 required=1 回退与单侧配对归并按动作实例粒度执行
  const groups = new Map<string, VolumeSetRow[]>();
  let anonIdx = 0;
  for (const r of dedupedRows) {
    let key: string;
    if (r.sets_count != null) {
      key = `preagg:${anonIdx++}`;
    } else if (r.action_motion_id != null) {
      key = `am:${r.action_motion_id}`;
    } else {
      key = `anon:${r.training_id ?? ""}:${r.date}:${r.motion_id ?? r.exercise_name ?? ""}:${r.module_name ?? ""}:${r.group_name ?? ""}`;
    }
    let arr = groups.get(key);
    if (!arr) {
      arr = [];
      groups.set(key, arr);
    }
    arr.push(r);
  }

  interface MutablePoolState {
    direct_sets: number;
    indirect_sets: number;
    direct_dates: Set<string>;
    indirect_dates: Set<string>;
    all_dates: Set<string>;
    session_direct: Map<string, number>;
    dropset_sets: number;
    superset_sets: number;
    last_trained_date: string | null;
  }

  const stateMap = new Map<VolumePoolMuscle, MutablePoolState>();
  for (const m of VOLUME_POOL_MUSCLES) {
    stateMap.set(m, {
      direct_sets: 0,
      indirect_sets: 0,
      direct_dates: new Set(),
      indirect_dates: new Set(),
      all_dates: new Set(),
      session_direct: new Map(),
      dropset_sets: 0,
      superset_sets: 0,
      last_trained_date: null,
    });
  }

  let totalWorkingSets = 0;
  let totalWarmupSets = 0;
  let totalOtherSets = 0;
  let totalDropsetSets = 0;
  let totalSupersetSets = 0;
  const dailyWorkingSets: Record<string, number> = {};

  for (const groupRows of groups.values()) {
    const sample = groupRows[0];
    const date = sample.date || "";
    const sessionKey = sample.training_id != null ? `tid:${sample.training_id}` : `date:${date}`;

    let eff = 0;
    let warmup = 0;
    let other = 0;
    let dropset = 0;
    let superset = 0;

    if (sample.sets_count != null && groupRows.length === 1) {
      if (sample.load_group_disabled) continue;
      const count = Math.max(0, Number(sample.sets_count) || 0);
      const st = classifyEffectiveSetType({
        explicitSetType: sample.set_type,
        manualOverride: sample.manual_override,
        techniqueTag: sample.technique_tag,
        source: sample.source,
        moduleName: sample.module_name,
        groupName: sample.group_name,
        exerciseName: sample.exercise_name,
        category: sample.category,
      });
      if (st === "warmup") warmup = count;
      else if (st === "other") other = count;
      else {
        eff = count;
        if (st === "dropset") dropset = count;
        if (st === "superset") superset = count;
      }
    } else {
      const norm = normalizeActionWorkingSets(groupRows, {
        unilateral: sample.unilateral,
        loadGroupDisabled: sample.load_group_disabled,
        source: sample.source,
        moduleName: sample.module_name,
        groupName: sample.group_name,
        exerciseName: sample.exercise_name,
        category: sample.category,
      });
      eff = norm.effectiveWorkingSets;
      warmup = norm.warmupSets;
      other = norm.otherSets;
      dropset = norm.dropsetSets;
      superset = norm.supersetSets;
    }

    totalWarmupSets += warmup;
    totalOtherSets += other;
    totalDropsetSets += dropset;
    totalSupersetSets += superset;

    if (eff <= 0) continue;

    // Rule 6: 每个唯一工作组在全身总组数与单日总组数中只计入一次
    totalWorkingSets += eff;
    if (date) {
      dailyWorkingSets[date] = round2((dailyWorkingSets[date] || 0) + eff);
    }

    // Rule 2: 主要目标肌群计入直接组数
    const primaryPools = resolveVolumePoolMuscles(sample.primary_muscles);
    const primarySet = new Set<VolumePoolMuscle>(primaryPools);
    for (const m of primaryPools) {
      const st = stateMap.get(m)!;
      st.direct_sets += eff;
      st.dropset_sets += dropset;
      st.superset_sets += superset;
      if (date) {
        st.direct_dates.add(date);
        st.all_dates.add(date);
        if (!st.last_trained_date || date > st.last_trained_date) {
          st.last_trained_date = date;
        }
      }
      st.session_direct.set(sessionKey, (st.session_direct.get(sessionKey) || 0) + eff);
    }

    // Rule 4 & 5: 协同肌群按默认 0.5（或 indirect_weights_json 覆写）计入间接组数
    const customWeights = parseIndirectWeights(sample.indirect_weights_json);
    const secondaryPools = resolveVolumePoolMuscles(sample.secondary_muscles);
    const indirectMuscles = new Set<VolumePoolMuscle>(secondaryPools);
    for (const m of Object.keys(customWeights) as VolumePoolMuscle[]) {
      indirectMuscles.add(m);
    }

    for (const m of indirectMuscles) {
      if (primarySet.has(m)) continue; // 同一组不对同一肌群重复记直接+间接
      const w = customWeights[m] !== undefined ? customWeights[m]! : defaultIndirectWeight;
      if (w <= 0) continue;
      const st = stateMap.get(m)!;
      st.indirect_sets += eff * w;
      if (date) {
        st.indirect_dates.add(date);
        st.all_dates.add(date);
      }
    }
  }

  const pools: VolumePoolEntry[] = [];
  const byMuscle = {} as Record<VolumePoolMuscle, VolumePoolEntry>;

  for (const m of VOLUME_POOL_MUSCLES) {
    const st = stateMap.get(m)!;
    const direct = round2(st.direct_sets);
    const indirect = round2(st.indirect_sets);
    let maxSingleSession = 0;
    for (const v of st.session_direct.values()) {
      if (v > maxSingleSession) maxSingleSession = v;
    }

    const entry: VolumePoolEntry = {
      muscle: m,
      region: VOLUME_POOL_REGION[m],
      direct_sets: direct,
      indirect_sets: indirect,
      effective_total_sets: round2(direct + indirect),
      frequency_days: st.direct_dates.size,
      indirect_frequency_days: st.indirect_dates.size,
      total_frequency_days: st.all_dates.size,
      weekly_avg_direct: round1(direct / weeks),
      weekly_avg_indirect: round1(indirect / weeks),
      weekly_avg_frequency: round1(st.direct_dates.size / weeks),
      dropset_sets: st.dropset_sets,
      superset_sets: st.superset_sets,
      max_single_session_direct: round2(maxSingleSession),
      last_trained_date: st.last_trained_date,
    };
    pools.push(entry);
    byMuscle[m] = entry;
  }

  return {
    window_days: windowDays,
    weeks: round2(weeks),
    total_working_sets: round2(totalWorkingSets),
    weekly_avg_working_sets: round1(totalWorkingSets / weeks),
    total_warmup_sets: totalWarmupSets,
    total_other_sets: totalOtherSets,
    total_dropset_sets: totalDropsetSets,
    total_superset_sets: totalSupersetSets,
    training_days: Object.keys(dailyWorkingSets).length,
    daily_working_sets: dailyWorkingSets,
    pools,
    by_muscle: byMuscle,
  };
}

// ==================== 4. 超猩团课有氧与全身疲劳建模（PRD §4.3） ====================

const LOW_RECOVERY_MOBILITY_KW = [
  "瑜伽",
  "yoga",
  "拉伸",
  "stretch",
  "普拉提",
  "pilates",
  "bodybalance",
  "冥想",
  "放松",
  "恢复",
  "柔韧",
  "太极",
  "正念",
  "呼吸",
];

const HIGH_INTENSITY_CARDIO_KW = [
  "搏击",
  "bodycombat",
  "combat",
  "拳击",
  "boxing",
  "kick",
  "单车",
  "rpm",
  "spin",
  "sprint",
  "cycling",
  "hiit",
  "tabata",
  "grit",
  "bodyattack",
  "attack",
  "跑酷",
  "parkour",
  "燃脂",
  "暴汗",
  "蹦床",
  "jump",
  "间歇",
  "bodystep",
  "战绳",
  "冲刺",
  "tfw",
  "跑步",
  "有氧冲刺",
];

const LOW_CORE_KW = ["核心", "core", "cxworx", "腰腹"];

function classifyGroupClassName(className: string): {
  category: GroupClassCategory;
  fatigue_tier: CardioFatigueTier;
} {
  const lower = className.trim().toLowerCase();
  if (LOW_RECOVERY_MOBILITY_KW.some((kw) => lower.includes(kw))) {
    return { category: "low_recovery_mobility", fatigue_tier: "low" };
  }
  if (HIGH_INTENSITY_CARDIO_KW.some((kw) => lower.includes(kw))) {
    return { category: "high_intensity_cardio", fatigue_tier: "high" };
  }
  if (LOW_CORE_KW.some((kw) => lower.includes(kw))) {
    return { category: "low_recovery_mobility", fatigue_tier: "low" };
  }
  return { category: "moderate_conditioning", fatigue_tier: "moderate" };
}

function estimateClassDurationMin(startTime?: string | null, endTime?: string | null): number {
  if (!startTime || !endTime) return 60;
  const s = Date.parse(startTime.replace(" ", "T"));
  const e = Date.parse(endTime.replace(" ", "T"));
  if (!Number.isFinite(s) || !Number.isFinite(e) || e <= s) return 60;
  const mins = Math.round((e - s) / 60_000);
  return mins >= 10 && mins <= 180 ? mins : 60;
}

export function summarizeGroupClassCardio(
  sessions: readonly GroupClassSessionInput[],
  options: { days?: number } = {},
): GroupClassCardioSummary {
  const windowDays = options.days && options.days > 0 ? options.days : 28;
  const weeks = windowDays / 7;

  const items: GroupClassCardioItem[] = [];
  const classCounts = new Map<
    string,
    { class_name: string; count: number; category: GroupClassCategory; fatigue_tier: CardioFatigueTier }
  >();

  let high = 0;
  let moderate = 0;
  let low = 0;

  for (const s of sessions) {
    const isGroupType =
      s.training_type === 1 || s.training_type === "1" || s.training_type_label === "团体课";
    const hasDetail = Boolean(s.has_detail);
    if (!isGroupType || hasDetail) continue;

    const className = (s.class_name || "超猩团课").trim();
    const { category, fatigue_tier } = classifyGroupClassName(className);
    const estMin = estimateClassDurationMin(s.start_time, s.end_time);

    items.push({
      ...(s.training_id != null ? { training_id: s.training_id } : {}),
      date: s.date,
      class_name: className,
      category,
      fatigue_tier,
      estimated_duration_min: estMin,
    });

    if (fatigue_tier === "high") high++;
    else if (fatigue_tier === "moderate") moderate++;
    else low++;

    const prev = classCounts.get(className);
    if (prev) prev.count++;
    else classCounts.set(className, { class_name: className, count: 1, category, fatigue_tier });
  }

  const total = items.length;
  const weeklyAvg = round1(total / weeks);
  const weeklyFatiguePoints = (high * 2 + moderate * 1 + low * 0.3) / weeks;
  const overallLoad: GroupClassCardioSummary["overall_cardio_load"] =
    total === 0
      ? "none"
      : weeklyFatiguePoints >= 4
      ? "high"
      : weeklyFatiguePoints >= 1.5
      ? "moderate"
      : "low";

  const byClassName = [...classCounts.values()].sort((a, b) => b.count - a.count);

  const promptSummary =
    total === 0
      ? `近 ${windowDays} 天无超猩团课记录`
      : `近 ${windowDays} 天共 ${total} 节超猩团课（每周约 ${weeklyAvg} 节）：${byClassName
          .slice(0, 6)
          .map((c) => `${c.class_name} ${c.count} 次`)
          .join("、")}（高疲劳有氧 ${high} 节 / 中等体能 ${moderate} 节 / 低负荷恢复核心 ${low} 节；不虚构肌肥大组数）`;

  return {
    window_days: windowDays,
    total_sessions: total,
    weekly_avg_sessions: weeklyAvg,
    high_fatigue_sessions: high,
    moderate_fatigue_sessions: moderate,
    low_fatigue_sessions: low,
    hypertrophy_sets_added: 0,
    overall_cardio_load: overallLoad,
    by_class_name: byClassName,
    sessions: items,
    prompt_summary: promptSummary,
  };
}

// ==================== 5. 6 项确定性周期质量校验器（Prompt §11 / PRD §5 模块 4） ====================

const VARIANT_STRIP_MODIFIERS = [
  "固定器械",
  "史密斯机",
  "史密斯",
  "龙门架",
  "弹力带",
  "杠铃",
  "哑铃",
  "壶铃",
  "绳索",
  "器械",
  "自重",
  "单臂",
  "单腿",
  "双臂",
  "坐姿",
  "站姿",
  "仰卧",
  "俯卧",
  "俯身",
  "上斜",
  "下斜",
  "平板",
  "窄距",
  "宽距",
  "颈前",
  "颈后",
  "高杠",
  "低杠",
  "箱式",
  "传统",
  "经典",
  "标准",
  "负重",
  "辅助",
];

function normalizeExerciseName(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[\s\-_·・()（）【】[\]]+/g, "");
}

function extractMovementStem(name: string): string {
  let stem = normalizeExerciseName(name);
  for (const mod of VARIANT_STRIP_MODIFIERS) {
    if (stem.startsWith(mod) && stem.length - mod.length >= 2) {
      stem = stem.slice(mod.length);
    }
  }
  return stem;
}

const STEM_SYNONYM_FAMILIES: Record<string, readonly string[]> = {
  "硬拉": ["硬拉", "deadlift", "rdl"],
  "罗马尼亚硬拉": ["罗马尼亚硬拉", "rdl", "romaniandeadlift"],
  "深蹲": ["深蹲", "squat"],
  "卧推": ["卧推", "benchpress"],
  "引体向上": ["引体向上", "引体", "pullup", "chinup"],
};

export function isExcludedExerciseMatch(
  exerciseName: string,
  motionId: number | null | undefined,
  rule: ExcludedExerciseRule,
): { matched: boolean; reason: "motion_id" | "exact_name" | "variant" | null } {
  if (rule.motion_id != null && motionId != null && rule.motion_id === motionId) {
    return { matched: true, reason: "motion_id" };
  }

  const normEx = normalizeExerciseName(exerciseName);
  const normRule = normalizeExerciseName(rule.name);
  if (!normEx || !normRule) return { matched: false, reason: null };

  if (normEx === normRule) {
    return { matched: true, reason: "exact_name" };
  }

  const blockVariants = rule.exclude_variants === undefined || rule.exclude_variants === null
    ? true
    : Boolean(rule.exclude_variants);
  if (!blockVariants) {
    return { matched: false, reason: null };
  }

  if (Array.isArray(rule.variant_keywords)) {
    for (const kw of rule.variant_keywords) {
      const nkw = normalizeExerciseName(kw);
      if (nkw.length >= 2 && normEx.includes(nkw)) {
        return { matched: true, reason: "variant" };
      }
    }
  }

  if (normRule.length >= 2 && normEx.includes(normRule)) {
    return { matched: true, reason: "variant" };
  }

  const ruleStem = extractMovementStem(rule.name);
  if (ruleStem.length >= 2) {
    if (normEx.includes(ruleStem)) {
      return { matched: true, reason: "variant" };
    }
    const family = STEM_SYNONYM_FAMILIES[ruleStem];
    if (family && family.some((syn) => normEx.includes(syn))) {
      return { matched: true, reason: "variant" };
    }
  }

  return { matched: false, reason: null };
}

function buildCatalogMap(
  catalog?: CycleValidationContext["exerciseCatalog"],
): Map<number, CatalogExerciseMeta> {
  const map = new Map<number, CatalogExerciseMeta>();
  if (!catalog) return map;
  if (catalog instanceof Map) {
    for (const [k, v] of catalog.entries()) map.set(k, v);
  } else if (Array.isArray(catalog)) {
    for (const item of catalog) map.set(item.motion_id, item);
  } else {
    for (const [k, v] of Object.entries(catalog)) {
      const id = Number(k);
      if (Number.isFinite(id)) map.set(id, v);
    }
  }
  return map;
}

const LARGE_MUSCLES = new Set<VolumePoolMuscle>([
  "胸肌",
  "背阔肌",
  "上背肌群",
  "竖脊肌",
  "股四头肌",
  "腘绳肌",
  "臀大肌",
]);

/** 相邻训练日协同肌/疲劳重叠规则：[前日主导肌群, 前日阈值, 次日目标肌群, 次日阈值, 说明] */
const SYNERGIST_OVERLAP_RULES: ReadonlyArray<
  readonly [VolumePoolMuscle, number, VolumePoolMuscle, number, string]
> = [
  ["胸肌", 4, "三角肌前束", 3, "前日胸肌推举负荷较重，次日直接训练三角肌前束易引发肩前侧肌腱恢复冲突"],
  ["胸肌", 4, "肱三头肌", 4, "前日胸肌推类协同消耗肱三头肌，次日安排较多三头肌直接组可能影响输出与肘肌腱恢复"],
  ["三角肌前束", 4, "胸肌", 4, "前日直接刺激三角肌前束，次日胸肌推类动作易受肩前束预疲劳限制"],
  ["背阔肌", 4, "肱二头肌", 4, "前日背阔肌拉力动作协同消耗肱二头肌，次日高频二头肌直接组易累积肘屈肌疲劳"],
  ["上背肌群", 4, "三角肌后束", 4, "前日上背划船协同刺激三角肌后束，次日直接刺激后束需注意肩后侧恢复"],
  ["竖脊肌", 4, "股四头肌", 4, "前日竖脊肌轴向负荷较高，次日下肢股四头肌主训易受下背稳定疲劳影响"],
  ["竖脊肌", 4, "腘绳肌", 4, "前日竖脊肌负荷较高，次日腘绳肌铰链/屈髋动作易出现下背恢复冲突"],
  ["腘绳肌", 4, "竖脊肌", 3, "前日腘绳肌训练后次日紧接竖脊肌高负荷，后链软组织恢复间隔不足"],
];

interface ResolvedCycleItem {
  dayIndex: number;
  moduleName: string;
  item: CycleExerciseItemInput;
  effectiveSetType: SetType;
  sets: number;
  directMuscles: VolumePoolMuscle[];
  indirectMuscles: VolumePoolMuscle[];
  indirectWeights: Partial<Record<VolumePoolMuscle, number>>;
  equipment: string[];
  isUnilateral: boolean;
  lengthBias: MuscleLengthBias | null;
  resistanceProfile: ResistanceProfile | null;
  recoveryCost: RecoveryCostTier | null;
  highAxialLoad: boolean;
}

const CHECK_METADATA: Record<ValidationCheckId, string> = {
  weekly_daily_consistency: "周-日容量切割矩阵一致性",
  no_duplicate_total_sets: "全身总组数无重复统计",
  personal_constraints: "个人排除动作、器械与单次时长合规性",
  consecutive_fatigue: "相邻训练日连续刺激与高疲劳冲突预警",
  biomechanical_diversity: "同肌群多日长度侧重与阻力特性多样性",
  diminishing_returns: "单肌群/单次容量边际收益区间校验",
};

const ORDERED_CHECK_IDS: ValidationCheckId[] = [
  "weekly_daily_consistency",
  "no_duplicate_total_sets",
  "personal_constraints",
  "consecutive_fatigue",
  "biomechanical_diversity",
  "diminishing_returns",
];

export function validateCyclePlan(
  payload: CycleImportPayload,
  ctx: CycleValidationContext = {},
): CycleValidationReport {
  const catalog = buildCatalogMap(ctx.exerciseCatalog);
  const maxMuscleSets = ctx.maxMuscleSessionSets ?? 8;
  const maxDailySets = ctx.maxDailyWorkingSets ?? 18;
  const availableEquipSet =
    ctx.availableEquipment && ctx.availableEquipment.length > 0
      ? new Set(ctx.availableEquipment.map((e) => e.trim()).filter(Boolean))
      : null;

  const issues: CycleValidationIssue[] = [];
  const addIssue = (issue: CycleValidationIssue) => {
    issues.push(issue);
  };

  const sortedDays = [...(payload.days || [])].sort((a, b) => a.day_index - b.day_index);

  // 解析每日动作明细与统计
  const resolvedByDay = new Map<number, ResolvedCycleItem[]>();
  const daySummaries: CycleComputedDaySummary[] = [];
  const matrixDaysByMuscle = new Map<VolumePoolMuscle, Record<number, number>>();
  const weeklyDirectByMuscle = new Map<VolumePoolMuscle, number>();
  const weeklyIndirectByMuscle = new Map<VolumePoolMuscle, number>();
  const muscleWorkingItemsByDay = new Map<VolumePoolMuscle, Map<number, ResolvedCycleItem[]>>();

  for (const m of VOLUME_POOL_MUSCLES) {
    matrixDaysByMuscle.set(m, {});
    weeklyDirectByMuscle.set(m, 0);
    weeklyIndirectByMuscle.set(m, 0);
    muscleWorkingItemsByDay.set(m, new Map());
  }

  let actualTrainDays = 0;
  let actualRestDays = 0;
  let weeklyWorkingSets = 0;
  let weeklyWarmupSets = 0;
  let multiPrimaryWorkingSetsOverflow = 0;

  for (const day of sortedDays) {
    if (day.day_type === "rest") actualRestDays++;
    else actualTrainDays++;

    const dayItems: ResolvedCycleItem[] = [];
    let dayWorkingSets = 0;
    let dayWarmupSets = 0;
    let computedSeconds = 0;
    let exerciseCount = 0;
    const dayMuscleDirect: Partial<Record<VolumePoolMuscle, number>> = {};

    for (const mod of day.modules || []) {
      for (const item of mod.items || []) {
        const cat = item.motion_id != null ? catalog.get(item.motion_id) : undefined;
        const sets = Number(item.sets);
        const safeSets = Number.isFinite(sets) && sets > 0 ? sets : 0;
        if (!Number.isFinite(sets) || sets < 0) {
          addIssue({
            check: "weekly_daily_consistency",
            severity: "error",
            code: "invalid_sets_value",
            day_index: day.day_index,
            exercise_name: item.name,
            message: `D${day.day_index} 动作「${item.name}」的组数配置无效（${String(item.sets)}）`,
          });
        }

        const effectiveSetType = classifyEffectiveSetType({
          explicitSetType: item.set_type,
          moduleName: mod.name,
          exerciseName: item.name,
          category: cat?.category,
        });

        const rawDirect = item.target_muscle
          ? [item.target_muscle]
          : item.primary_muscles && item.primary_muscles.length > 0
          ? item.primary_muscles
          : cat?.primary_muscles ?? [];
        const directMuscles = resolveVolumePoolMuscles(rawDirect);

        const rawSecondary =
          item.secondary_muscles && item.secondary_muscles.length > 0
            ? item.secondary_muscles
            : cat?.secondary_muscles ?? [];
        const indirectMuscles = resolveVolumePoolMuscles(rawSecondary);
        const indirectWeights = parseIndirectWeights(cat?.indirect_weights_json);

        const equipment =
          item.equipment && item.equipment.length > 0
            ? item.equipment.map((e) => e.trim()).filter(Boolean)
            : parseJsonArray(cat?.equipment);

        const isUnilateral = Boolean(item.unilateral ?? cat?.unilateral ?? false);
        const lengthBias = normalizeLengthBias(item.muscle_length_bias ?? cat?.muscle_length_bias);
        const resistanceProfile = normalizeResistanceProfile(
          item.resistance_profile ?? cat?.resistance_profile,
        );
        const recoveryCost = normalizeRecoveryTier(
          item.recovery_cost ?? item.recovery_cost_tier ?? cat?.recovery_cost_tier,
        );

        let highAxialLoad = item.axial_load === "high";
        if (!highAxialLoad && cat?.fatigue_factors_json) {
          const ff =
            typeof cat.fatigue_factors_json === "string"
              ? (() => {
                  try {
                    return JSON.parse(cat.fatigue_factors_json) as Record<string, unknown>;
                  } catch {
                    return null;
                  }
                })()
              : cat.fatigue_factors_json;
          if (ff && (ff.axial_load === "high" || Number(ff.axial_load) >= 4)) {
            highAxialLoad = true;
          }
        }

        const resolved: ResolvedCycleItem = {
          dayIndex: day.day_index,
          moduleName: mod.name,
          item,
          effectiveSetType,
          sets: safeSets,
          directMuscles,
          indirectMuscles,
          indirectWeights,
          equipment,
          isUnilateral,
          lengthBias,
          resistanceProfile,
          recoveryCost,
          highAxialLoad,
        };
        dayItems.push(resolved);

        if (safeSets > 0) {
          exerciseCount++;
          const timeMult = isUnilateral ? 1.8 : 1.0;
          if (isWorkingSetType(effectiveSetType)) {
            const workS = item.duration_s && item.duration_s > 0 ? item.duration_s : 40;
            const restS = item.rest_s && item.rest_s > 0 ? item.rest_s : 90;
            computedSeconds += safeSets * (workS + restS) * timeMult;

            // Rule 6: 每个唯一动作项只计入一次当日与每周正式总组数
            dayWorkingSets += safeSets;
            weeklyWorkingSets += safeSets;

            if (directMuscles.length > 1) {
              multiPrimaryWorkingSetsOverflow += safeSets * (directMuscles.length - 1);
            }

            const directSet = new Set<VolumePoolMuscle>(directMuscles);
            for (const m of directMuscles) {
              dayMuscleDirect[m] = round2((dayMuscleDirect[m] || 0) + safeSets);
              const md = matrixDaysByMuscle.get(m)!;
              md[day.day_index] = round2((md[day.day_index] || 0) + safeSets);
              weeklyDirectByMuscle.set(m, round2((weeklyDirectByMuscle.get(m) || 0) + safeSets));

              const byDayMap = muscleWorkingItemsByDay.get(m)!;
              let list = byDayMap.get(day.day_index);
              if (!list) {
                list = [];
                byDayMap.set(day.day_index, list);
              }
              list.push(resolved);
            }

            const indSet = new Set<VolumePoolMuscle>(indirectMuscles);
            for (const m of Object.keys(indirectWeights) as VolumePoolMuscle[]) {
              indSet.add(m);
            }
            for (const m of indSet) {
              if (directSet.has(m)) continue;
              const w = indirectWeights[m] !== undefined ? indirectWeights[m]! : 0.5;
              if (w > 0) {
                weeklyIndirectByMuscle.set(
                  m,
                  round2((weeklyIndirectByMuscle.get(m) || 0) + safeSets * w),
                );
              }
            }
          } else if (effectiveSetType === "warmup") {
            dayWarmupSets += safeSets;
            weeklyWarmupSets += safeSets;
            const workS = item.duration_s && item.duration_s > 0 ? item.duration_s : 45;
            const restS = item.rest_s && item.rest_s > 0 ? item.rest_s : 30;
            computedSeconds += safeSets * (workS + restS);
          }
        }
      }
    }

    // 每个动作约 60 秒换器械/准备衔接时间
    const computedDurationMin =
      day.day_type === "rest" ? 0 : Math.round((computedSeconds + exerciseCount * 60) / 60);
    const declaredDurationMin =
      day.estimated_duration_min != null && Number.isFinite(Number(day.estimated_duration_min))
        ? Number(day.estimated_duration_min)
        : null;

    resolvedByDay.set(day.day_index, dayItems);
    daySummaries.push({
      day_index: day.day_index,
      day_type: day.day_type,
      title: day.title,
      working_sets: round2(dayWorkingSets),
      warmup_sets: round2(dayWarmupSets),
      estimated_duration_min: declaredDurationMin ?? computedDurationMin,
      declared_duration_min: declaredDurationMin,
      muscle_direct_sets: dayMuscleDirect,
    });
  }

  // ---- Check 1: 周-日矩阵一致性 ----
  const declaredWeeklyByMuscle = new Map<VolumePoolMuscle, number>();
  const declaredPoolTotal = (payload.muscle_pools || []).reduce((acc, p) => {
    const resolved = resolveVolumePoolMuscles([p.muscle]);
    const val = Number(p.weekly_direct_sets) || 0;
    if (resolved.length === 1) {
      declaredWeeklyByMuscle.set(resolved[0], round2((declaredWeeklyByMuscle.get(resolved[0]) || 0) + val));
    } else if (resolved.length === 0) {
      addIssue({
        check: "weekly_daily_consistency",
        severity: "warning",
        code: "unknown_pool_muscle",
        muscle: p.muscle,
        message: `容量池中存在无法映射到 16 标准解剖肌群的名称：「${p.muscle}」`,
      });
    }
    return acc + val;
  }, 0);

  if (payload.muscle_pools && payload.muscle_pools.length > 0) {
    for (const [muscle, declared] of declaredWeeklyByMuscle.entries()) {
      const actual = weeklyDirectByMuscle.get(muscle) || 0;
      if (Math.abs(declared - actual) > 0.01) {
        addIssue({
          check: "weekly_daily_consistency",
          severity: "error",
          code: "weekly_daily_sum_mismatch",
          muscle,
          message: `「${muscle}」容量池声明周直接组数为 ${declared} 组，但每日动作表实际合计为 ${actual} 组`,
          details: { declared, actual },
        });
      }
    }

    for (const m of VOLUME_POOL_MUSCLES) {
      const actual = weeklyDirectByMuscle.get(m) || 0;
      if (actual > 0 && !declaredWeeklyByMuscle.has(m)) {
        addIssue({
          check: "weekly_daily_consistency",
          severity: "warning",
          code: "undeclared_muscle_in_pools",
          muscle: m,
          message: `每日动作表为「${m}」安排了 ${actual} 组直接训练，但 muscle_pools 中未声明该肌群`,
          details: { actual },
        });
      }
    }
  }

  if (payload.matrix) {
    for (const [rawMuscle, dayMap] of Object.entries(payload.matrix)) {
      const resolved = resolveVolumePoolMuscles([rawMuscle]);
      if (resolved.length !== 1) continue;
      const muscle = resolved[0];
      const actualDays = matrixDaysByMuscle.get(muscle)!;
      let matrixSum = 0;

      const allDayIndices = new Set<number>([
        ...Object.keys(dayMap || {}).map(Number),
        ...Object.keys(actualDays).map(Number),
      ]);
      for (const di of allDayIndices) {
        if (!Number.isFinite(di)) continue;
        const mVal = Number(dayMap?.[di] ?? 0);
        const aVal = Number(actualDays[di] ?? 0);
        matrixSum += mVal;
        if (Math.abs(mVal - aVal) > 0.01) {
          addIssue({
            check: "weekly_daily_consistency",
            severity: "error",
            code: "matrix_day_action_mismatch",
            day_index: di,
            muscle,
            message: `D${di}「${muscle}」矩阵声明 ${mVal} 组，但当日动作表实际为 ${aVal} 组`,
            details: { matrix_sets: mVal, actual_sets: aVal },
          });
        }
      }

      if (declaredWeeklyByMuscle.has(muscle)) {
        const poolDeclared = declaredWeeklyByMuscle.get(muscle)!;
        if (Math.abs(matrixSum - poolDeclared) > 0.01) {
          addIssue({
            check: "weekly_daily_consistency",
            severity: "error",
            code: "matrix_pool_sum_mismatch",
            muscle,
            message: `「${muscle}」矩阵各日之和为 ${matrixSum} 组，与容量池声明 ${poolDeclared} 组不一致`,
            details: { matrix_sum: matrixSum, pool_declared: poolDeclared },
          });
        }
      }
    }
  }

  if (payload.cycle.train_days !== actualTrainDays) {
    addIssue({
      check: "weekly_daily_consistency",
      severity: "warning",
      code: "train_days_count_mismatch",
      message: `周期声明训练日为 ${payload.cycle.train_days} 天，但 days 列表中实际训练日为 ${actualTrainDays} 天`,
      details: { declared: payload.cycle.train_days, actual: actualTrainDays },
    });
  }
  if (payload.cycle.rest_days !== actualRestDays) {
    addIssue({
      check: "weekly_daily_consistency",
      severity: "warning",
      code: "rest_days_count_mismatch",
      message: `周期声明休息日为 ${payload.cycle.rest_days} 天，但 days 列表中实际休息日为 ${actualRestDays} 天`,
      details: { declared: payload.cycle.rest_days, actual: actualRestDays },
    });
  }

  // ---- Check 2: 全身总量无重复统计 ----
  const targetWeekly = payload.cycle.target_weekly_working_sets;
  if (targetWeekly != null && Number.isFinite(Number(targetWeekly))) {
    const targetNum = Number(targetWeekly);
    if (Math.abs(targetNum - weeklyWorkingSets) > 0.01) {
      const sumDirectAcrossPools = [...weeklyDirectByMuscle.values()].reduce((a, b) => a + b, 0);
      const sumIndirectAcrossPools = [...weeklyIndirectByMuscle.values()].reduce((a, b) => a + b, 0);
      const looksLikeDoubleCount =
        targetNum > weeklyWorkingSets &&
        (Math.abs(targetNum - sumDirectAcrossPools) <= 0.5 ||
          Math.abs(targetNum - (weeklyWorkingSets + sumIndirectAcrossPools)) <= 1 ||
          Math.abs(targetNum - (weeklyWorkingSets + weeklyWarmupSets)) <= 0.5 ||
          multiPrimaryWorkingSetsOverflow > 0);

      addIssue({
        check: "no_duplicate_total_sets",
        severity: "error",
        code: looksLikeDoubleCount ? "duplicate_total_sets_detected" : "weekly_total_sets_mismatch",
        message: looksLikeDoubleCount
          ? `周期声明总正式组数（${targetNum} 组）高于按唯一工作组统计的实际总组数（${weeklyWorkingSets} 组），疑似将多肌群直接/间接刺激或热身组重复计入了全身总量`
          : `周期声明周总正式组数为 ${targetNum} 组，但每日唯一正式工作组实际合计为 ${weeklyWorkingSets} 组`,
        details: {
          declared_weekly_working_sets: targetNum,
          actual_unique_working_sets: weeklyWorkingSets,
          declared_pool_sum: round2(declaredPoolTotal),
          actual_direct_pool_sum: round2(sumDirectAcrossPools),
          actual_warmup_sets: weeklyWarmupSets,
        },
      });
    }
  } else if (
    declaredPoolTotal > weeklyWorkingSets + 0.01 &&
    multiPrimaryWorkingSetsOverflow > 0
  ) {
    addIssue({
      check: "no_duplicate_total_sets",
      severity: "warning",
      code: "multi_muscle_pool_sum_exceeds_unique_total",
      message: `各肌群直接容量池合计（${round2(declaredPoolTotal)} 组）高于全身唯一工作组总数（${weeklyWorkingSets} 组），请注意按唯一动作组统计全身总量、避免重复累加`,
      details: { declared_pool_sum: round2(declaredPoolTotal), actual_unique_working_sets: weeklyWorkingSets },
    });
  }

  if (
    payload.cycle.target_daily_avg_sets != null &&
    Number.isFinite(Number(payload.cycle.target_daily_avg_sets)) &&
    actualTrainDays > 0
  ) {
    const expectedAvg = weeklyWorkingSets / actualTrainDays;
    const declaredAvg = Number(payload.cycle.target_daily_avg_sets);
    if (Math.abs(declaredAvg - expectedAvg) > 1.0) {
      addIssue({
        check: "no_duplicate_total_sets",
        severity: "warning",
        code: "daily_avg_sets_mismatch",
        message: `声明日均正式组数为 ${declaredAvg} 组，但实际训练日均值为 ${round1(expectedAvg)} 组`,
        details: { declared: declaredAvg, actual: round1(expectedAvg) },
      });
    }
  }

  // ---- Check 3: 个人约束合规性（硬排除/变式 + 关节警示 + 器械 + 单次时长） ----
  const excludedRules = ctx.excludedExercises || [];
  const cautionRules = ctx.cautionExercises || [];

  for (const daySummary of daySummaries) {
    const items = resolvedByDay.get(daySummary.day_index) || [];

    for (const r of items) {
      // 3a. 硬排除及禁用变式校验
      for (const rule of excludedRules) {
        const match = isExcludedExerciseMatch(r.item.name, r.item.motion_id, rule);
        if (match.matched) {
          addIssue({
            check: "personal_constraints",
            severity: "error",
            code: match.reason === "variant" ? "excluded_exercise_variant" : "excluded_exercise",
            day_index: daySummary.day_index,
            exercise_name: r.item.name,
            message:
              match.reason === "variant"
                ? `D${daySummary.day_index} 动作「${r.item.name}」命中已排除动作「${rule.name}」的高相似变式限制，不可作为默认安排`
                : `D${daySummary.day_index} 动作「${r.item.name}」属于用户明确排除动作「${rule.name}」`,
            details: { excluded_rule: rule.name, match_reason: match.reason },
          });
          break;
        }
      }

      // 3b. 关节警示提醒
      for (const rule of cautionRules) {
        const byId = rule.motion_id != null && r.item.motion_id != null && rule.motion_id === r.item.motion_id;
        const byName = normalizeExerciseName(r.item.name) === normalizeExerciseName(rule.name);
        if (byId || byName) {
          const joints = rule.caution_joints?.length ? `（关注关节：${rule.caution_joints.join("、")}）` : "";
          addIssue({
            check: "personal_constraints",
            severity: "warning",
            code: "caution_exercise_present",
            day_index: daySummary.day_index,
            exercise_name: r.item.name,
            message: `D${daySummary.day_index} 动作「${r.item.name}」已标记为关节/肌腱警示动作${joints}，请注意控制负荷与行程`,
            details: { caution_joints: rule.caution_joints || [], note: rule.note || null },
          });
          break;
        }
      }

      // 3c. 器械可用性校验
      if (availableEquipSet && r.equipment.length > 0) {
        const missing = r.equipment.filter((eq) => eq !== "自重" && !availableEquipSet.has(eq));
        if (missing.length > 0) {
          addIssue({
            check: "personal_constraints",
            severity: "error",
            code: "unavailable_equipment",
            day_index: daySummary.day_index,
            exercise_name: r.item.name,
            message: `D${daySummary.day_index} 动作「${r.item.name}」需要未在可用清单中的器械：${missing.join("、")}`,
            details: { missing_equipment: missing },
          });
        }
      }
    }

    // 3d. 单次时长预算校验
    if (
      daySummary.day_type === "train" &&
      ctx.maxSessionDurationMin != null &&
      ctx.maxSessionDurationMin > 0
    ) {
      const limit = ctx.maxSessionDurationMin;
      const declared = daySummary.declared_duration_min;
      // 重新计算物理预估耗时（与 declared 分别比对，避免外部 AI 虚报过低时长）
      let computedSec = 0;
      let count = 0;
      for (const r of items) {
        if (r.sets <= 0) continue;
        count++;
        if (isWorkingSetType(r.effectiveSetType)) {
          const w = r.item.duration_s && r.item.duration_s > 0 ? r.item.duration_s : 40;
          const rest = r.item.rest_s && r.item.rest_s > 0 ? r.item.rest_s : 90;
          computedSec += r.sets * (w + rest) * (r.isUnilateral ? 1.8 : 1.0);
        } else if (r.effectiveSetType === "warmup") {
          const w = r.item.duration_s && r.item.duration_s > 0 ? r.item.duration_s : 45;
          const rest = r.item.rest_s && r.item.rest_s > 0 ? r.item.rest_s : 30;
          computedSec += r.sets * (w + rest);
        }
      }
      const computedMin = Math.round((computedSec + count * 60) / 60);

      if (declared != null && declared > limit) {
        addIssue({
          check: "personal_constraints",
          severity: "error",
          code: "session_duration_exceeded",
          day_index: daySummary.day_index,
          message: `D${daySummary.day_index} 预估耗时 ${declared} 分钟，超出个人单次时长上限 ${limit} 分钟`,
          details: { declared_min: declared, computed_min: computedMin, max_min: limit },
        });
      } else if (computedMin > limit * 1.15) {
        addIssue({
          check: "personal_constraints",
          severity: "error",
          code: "computed_duration_exceeded",
          day_index: daySummary.day_index,
          message: `D${daySummary.day_index} 按组数/间歇及单侧耗时(×1.8)测算约需 ${computedMin} 分钟，明显超出上限 ${limit} 分钟`,
          details: { declared_min: declared, computed_min: computedMin, max_min: limit },
        });
      } else if (computedMin > limit) {
        addIssue({
          check: "personal_constraints",
          severity: "warning",
          code: "computed_duration_near_limit",
          day_index: daySummary.day_index,
          message: `D${daySummary.day_index} 实际测算耗时约 ${computedMin} 分钟，略高于上限 ${limit} 分钟，建议精简组间或动作`,
          details: { declared_min: declared, computed_min: computedMin, max_min: limit },
        });
      }
    }
  }

  // ---- Check 4: 连续刺激与高疲劳冲突预警 ----
  const adjacentPairs: Array<[CycleComputedDaySummary, CycleComputedDaySummary]> = [];
  for (let i = 0; i < daySummaries.length - 1; i++) {
    if (daySummaries[i].day_type === "train" && daySummaries[i + 1].day_type === "train") {
      adjacentPairs.push([daySummaries[i], daySummaries[i + 1]]);
    }
  }
  // 若周期首尾皆为训练日（无休息日隔开循环衔接），同样检查循环衔接日
  if (
    daySummaries.length >= 2 &&
    daySummaries[daySummaries.length - 1].day_type === "train" &&
    daySummaries[0].day_type === "train"
  ) {
    adjacentPairs.push([daySummaries[daySummaries.length - 1], daySummaries[0]]);
  }

  for (const [dayA, dayB] of adjacentPairs) {
    // 4a. 同肌群连续日直接刺激
    for (const m of VOLUME_POOL_MUSCLES) {
      const setsA = dayA.muscle_direct_sets[m] || 0;
      const setsB = dayB.muscle_direct_sets[m] || 0;
      if (setsA <= 0 || setsB <= 0) continue;

      const isLarge = LARGE_MUSCLES.has(m);
      const severeOverlap = isLarge
        ? setsA >= 2 && setsB >= 2
        : setsA >= 4 || setsB >= 4 || setsA + setsB >= 6;
      if (severeOverlap) {
        addIssue({
          check: "consecutive_fatigue",
          severity: "warning",
          code: "consecutive_same_muscle",
          day_index: dayB.day_index,
          muscle: m,
          message: `「${m}」在相邻训练日 D${dayA.day_index}（${setsA}组）与 D${dayB.day_index}（${setsB}组）连续接受直接刺激，建议拉开至少 1 天恢复间隔`,
          details: { prev_day: dayA.day_index, next_day: dayB.day_index, prev_sets: setsA, next_sets: setsB },
        });
      }
    }

    // 4b. 协同肌相邻日疲劳冲突
    for (const [mA, threshA, mB, threshB, reason] of SYNERGIST_OVERLAP_RULES) {
      const setsA = dayA.muscle_direct_sets[mA] || 0;
      const setsB = dayB.muscle_direct_sets[mB] || 0;
      if (setsA >= threshA && setsB >= threshB) {
        addIssue({
          check: "consecutive_fatigue",
          severity: "warning",
          code: "adjacent_synergist_fatigue",
          day_index: dayB.day_index,
          muscle: mB,
          message: `D${dayA.day_index}「${mA}」(${setsA}组) → D${dayB.day_index}「${mB}」(${setsB}组)：${reason}`,
          details: { prev_day: dayA.day_index, prev_muscle: mA, next_day: dayB.day_index, next_muscle: mB },
        });
      }
    }

    // 4c. 连续日高恢复成本 / 高轴向负荷堆叠
    const itemsA = (resolvedByDay.get(dayA.day_index) || []).filter((r) => isWorkingSetType(r.effectiveSetType));
    const itemsB = (resolvedByDay.get(dayB.day_index) || []).filter((r) => isWorkingSetType(r.effectiveSetType));
    const highCostSetsA = itemsA
      .filter((r) => r.recoveryCost === "high" || r.highAxialLoad)
      .reduce((s, r) => s + r.sets, 0);
    const highCostSetsB = itemsB
      .filter((r) => r.recoveryCost === "high" || r.highAxialLoad)
      .reduce((s, r) => s + r.sets, 0);

    if (highCostSetsA >= 4 && highCostSetsB >= 4) {
      addIssue({
        check: "consecutive_fatigue",
        severity: "warning",
        code: "consecutive_high_recovery_cost",
        day_index: dayB.day_index,
        message: `D${dayA.day_index}（${highCostSetsA}组高负荷）与 D${dayB.day_index}（${highCostSetsB}组高负荷）连续堆叠高恢复成本/高轴向负荷动作，易加重神经与软组织恢复压力`,
        details: { prev_day: dayA.day_index, next_day: dayB.day_index, prev_high_sets: highCostSetsA, next_high_sets: highCostSetsB },
      });
    }
  }

  // ---- Check 5: 动作多样性与软组织保护（多日长度侧重 / 阻力特性检查） ----
  for (const m of VOLUME_POOL_MUSCLES) {
    const byDay = muscleWorkingItemsByDay.get(m)!;
    if (byDay.size < 2) continue;

    const allItemsForMuscle: ResolvedCycleItem[] = [];
    const distinctExNames = new Set<string>();
    const dayLengthSets = new Set<MuscleLengthBias>();
    const dayResistanceSets = new Set<ResistanceProfile>();
    let daysWithLength = 0;
    let daysWithResistance = 0;

    for (const items of byDay.values()) {
      let hasLen = false;
      let hasRes = false;
      for (const r of items) {
        allItemsForMuscle.push(r);
        distinctExNames.add(normalizeExerciseName(r.item.name));
        if (r.lengthBias) {
          dayLengthSets.add(r.lengthBias);
          hasLen = true;
        }
        if (r.resistanceProfile) {
          dayResistanceSets.add(r.resistanceProfile);
          hasRes = true;
        }
      }
      if (hasLen) daysWithLength++;
      if (hasRes) daysWithResistance++;
    }

    // 同一动作在多日完全重复且无其他替代轨迹
    if (distinctExNames.size === 1 && byDay.size >= 2) {
      const exName = allItemsForMuscle[0]?.item.name || m;
      addIssue({
        check: "biomechanical_diversity",
        severity: "warning",
        code: "single_exercise_repeated_across_days",
        muscle: m,
        exercise_name: exName,
        message: `「${m}」每周 ${byDay.size} 次训练全部使用同一动作「${exName}」，高频重复单一关节轨迹易增加肌腱磨损风险，建议跨日穿插不同动作`,
        details: { frequency: byDay.size, exercise: exName },
      });
      continue;
    }

    // 当具备生物力学标注时，检查长度侧重与阻力特性是否完全单一
    const singleLength = daysWithLength >= 2 && dayLengthSets.size === 1;
    const singleResistance = daysWithResistance >= 2 && dayResistanceSets.size === 1;
    if (singleLength && (daysWithResistance < 2 || singleResistance)) {
      const onlyLen = [...dayLengthSets][0];
      const onlyRes = singleResistance ? [...dayResistanceSets][0] : null;
      addIssue({
        check: "biomechanical_diversity",
        severity: "warning",
        code: "monotonous_biomechanics_across_days",
        muscle: m,
        message: onlyRes
          ? `「${m}」在 ${byDay.size} 个训练日中肌肉长度侧重全部为 ${onlyLen} 且阻力特性全部为 ${onlyRes}，建议跨日穿插不同初长度或阻力曲线动作以保护软组织`
          : `「${m}」在 ${byDay.size} 个训练日中肌肉长度侧重全部为 ${onlyLen}，建议穿插不同长度侧重或阻力特性动作分散关节负荷`,
        details: {
          frequency: byDay.size,
          length_biases: [...dayLengthSets],
          resistance_profiles: [...dayResistanceSets],
        },
      });
    } else if (singleResistance && daysWithLength < 2) {
      const onlyRes = [...dayResistanceSets][0];
      addIssue({
        check: "biomechanical_diversity",
        severity: "warning",
        code: "monotonous_resistance_profile",
        muscle: m,
        message: `「${m}」在 ${byDay.size} 个训练日中阻力特性全部为 ${onlyRes}，建议搭配不同阻力曲线动作优化刺激与恢复`,
        details: { frequency: byDay.size, resistance_profiles: [...dayResistanceSets] },
      });
    }
  }

  // ---- Check 6: 边际收益区间校验（单肌群 >8-10 组/次 或 单日总正式组 >18-20 组） ----
  for (const daySummary of daySummaries) {
    if (daySummary.day_type !== "train") continue;

    for (const [muscle, sets] of Object.entries(daySummary.muscle_direct_sets) as Array<
      [VolumePoolMuscle, number]
    >) {
      if (sets > maxMuscleSets + 2) {
        addIssue({
          check: "diminishing_returns",
          severity: "warning",
          code: "muscle_session_volume_excessive",
          day_index: daySummary.day_index,
          muscle,
          message: `D${daySummary.day_index}「${muscle}」单次正式组达 ${sets} 组（>${maxMuscleSets + 2} 组），已明显落入边际收益递减与垃圾容量区，强烈建议拆分到更多训练日`,
          details: { sets, soft_limit: maxMuscleSets, hard_hint: maxMuscleSets + 2 },
        });
      } else if (sets > maxMuscleSets) {
        addIssue({
          check: "diminishing_returns",
          severity: "warning",
          code: "muscle_session_volume_high",
          day_index: daySummary.day_index,
          muscle,
          message: `D${daySummary.day_index}「${muscle}」单次正式组为 ${sets} 组（>${maxMuscleSets} 组），接近边际收益递减区，可考虑进一步容量切割`,
          details: { sets, soft_limit: maxMuscleSets },
        });
      }
    }

    if (daySummary.working_sets > maxDailySets + 2) {
      addIssue({
        check: "diminishing_returns",
        severity: "warning",
        code: "daily_session_volume_excessive",
        day_index: daySummary.day_index,
        message: `D${daySummary.day_index} 当日总正式组数达 ${daySummary.working_sets} 组（>${maxDailySets + 2} 组），后半程动作质量与机械张力易显著下降，建议压缩至 15–18 组左右`,
        details: { working_sets: daySummary.working_sets, soft_limit: maxDailySets, hard_hint: maxDailySets + 2 },
      });
    } else if (daySummary.working_sets > maxDailySets) {
      addIssue({
        check: "diminishing_returns",
        severity: "warning",
        code: "daily_session_volume_high",
        day_index: daySummary.day_index,
        message: `D${daySummary.day_index} 当日总正式组数为 ${daySummary.working_sets} 组（>${maxDailySets} 组），建议关注训练后半程状态与恢复成本`,
        details: { working_sets: daySummary.working_sets, soft_limit: maxDailySets },
      });
    }
  }

  // 组装 6 项确定性检查结果
  const checks: CycleValidationCheckResult[] = ORDERED_CHECK_IDS.map((id) => {
    const subIssues = issues.filter((it) => it.check === id);
    const hasError = subIssues.some((it) => it.severity === "error");
    const hasWarn = subIssues.some((it) => it.severity === "warning");
    return {
      id,
      name: CHECK_METADATA[id],
      status: hasError ? "error" : hasWarn ? "warning" : "pass",
      issues: subIssues,
    };
  });

  const errorCount = issues.filter((it) => it.severity === "error").length;
  const warningCount = issues.filter((it) => it.severity === "warning").length;

  const matrix: CycleComputedMatrixRow[] = VOLUME_POOL_MUSCLES.map((m) => {
    const days = matrixDaysByMuscle.get(m)!;
    const freq = Object.values(days).filter((v) => v > 0).length;
    return {
      muscle: m,
      region: VOLUME_POOL_REGION[m],
      days,
      weekly_direct_sets: round2(weeklyDirectByMuscle.get(m) || 0),
      weekly_indirect_sets: round2(weeklyIndirectByMuscle.get(m) || 0),
      frequency: freq,
      declared_weekly_direct_sets: declaredWeeklyByMuscle.has(m)
        ? declaredWeeklyByMuscle.get(m)!
        : null,
    };
  });

  return {
    valid: errorCount === 0,
    status: errorCount > 0 ? "error" : warningCount > 0 ? "warning" : "pass",
    error_count: errorCount,
    warning_count: warningCount,
    checks,
    issues,
    summary: {
      train_days: actualTrainDays,
      rest_days: actualRestDays,
      weekly_working_sets: round2(weeklyWorkingSets),
      daily_avg_working_sets: actualTrainDays > 0 ? round1(weeklyWorkingSets / actualTrainDays) : 0,
      weekly_warmup_sets: round2(weeklyWarmupSets),
      days: daySummaries,
      matrix,
    },
  };
}

// ==================== 6. 3-4 周期动态调容诊断引擎（PRD §5 模块 6 / Prompt §09） ====================

const CASE_B_CHECKLIST = [
  "确认热量与蛋白质摄入稳定达标",
  "确认近 3–4 周期睡眠时长与质量稳定",
  "确认动作技术规范、有效行程充分",
  "确认目标 RIR 评估准确、未长期保守留余",
  "确认训练日志与正式组统计记录完整",
];

function inferPerformanceTrend(input: CycleMuscleDiagnosisInput): PerformanceTrend {
  if (input.performance_trend) return input.performance_trend;
  if (input.e1rm_change_pct != null && Number.isFinite(input.e1rm_change_pct)) {
    if (input.e1rm_change_pct >= 1.5) return "progressing";
    if (input.e1rm_change_pct <= -1.5) return "regressing";
    return "stalled";
  }
  if (input.reps_change != null && Number.isFinite(input.reps_change)) {
    if (input.reps_change >= 1) return "progressing";
    if (input.reps_change <= -1) return "regressing";
    return "stalled";
  }
  return "progressing";
}

function inferSystemicRecovery(input: CycleMuscleDiagnosisInput): RecoveryStatus {
  if (input.systemic_recovery) return input.systemic_recovery;
  const sleepH = input.avg_sleep_hours;
  const sleepQ = input.avg_sleep_quality;
  const stress = input.avg_stress_level;
  const fatigue = input.avg_fatigue_level;

  if (
    (sleepH != null && sleepH < 6) ||
    (sleepQ != null && sleepQ <= 2) ||
    (fatigue != null && fatigue >= 4) ||
    (stress != null && stress >= 4.5 && fatigue != null && fatigue >= 3.5)
  ) {
    return "poor";
  }
  if (
    (sleepH != null && sleepH >= 7.5) &&
    (fatigue == null || fatigue <= 2.5) &&
    (stress == null || stress <= 3)
  ) {
    return "good";
  }
  return "adequate";
}

export function diagnoseCycleMuscle(input: CycleMuscleDiagnosisInput): CycleReviewDiagnosis {
  const oldSets = Math.max(0, Math.round(Number(input.current_weekly_sets) || 0));
  const rounds = Math.max(0, Math.floor(Number(input.rounds_completed) || 0));
  const trend = inferPerformanceTrend(input);
  const systemic = inferSystemicRecovery(input);
  const local: RecoveryStatus = input.local_soreness_persistent
    ? "poor"
    : input.local_recovery ?? "adequate";
  const jointLevel: JointDiscomfortLevel = input.joint_discomfort ?? "none";
  const jointRounds = input.joint_discomfort_rounds ?? (jointLevel === "none" ? 0 : 1);

  // 优先级 1：Case E — 肌腱或关节持续/明显不适（安全最高优先级）
  const isCaseE =
    jointLevel === "severe" ||
    jointLevel === "moderate" ||
    (jointLevel === "mild" && jointRounds >= 2);
  if (isCaseE) {
    const seekProfessional = jointLevel === "severe" || jointRounds >= 2;
    const rawDelta = seekProfessional ? -2 : -1;
    const newSets = Math.max(0, oldSets + rawDelta);
    const jointsText = input.affected_joints?.length
      ? `（涉及：${input.affected_joints.join("、")}）`
      : "";
    return {
      muscle: input.muscle,
      diagnosis_case: "E",
      case_label: "肌腱或关节持续不适",
      ready_for_adjustment: true,
      old_weekly_sets: oldSets,
      new_weekly_sets: newSets,
      recommended_delta_sets: newSets - oldSets,
      deload_recommended: false,
      seek_professional_eval: seekProfessional,
      checklist: [
        "排查近 2 周期该肌群高频重复动作与关节力矩角度",
        "检查热身充分度、离心控制与末端行程是否超载",
      ],
      actions: [
        `先下调「${input.muscle}」周容量至 ${newSets} 组，降低相关关节刺激频率`,
        "将引发不适的动作替换为不同阻力曲线或更低关节剪切力的替代动作",
        ...(seekProfessional ? ["已出现明显或连续 ≥2 轮疼痛，建议暂停痛点负荷并及时接受运动医学/康复专业评估"] : []),
      ],
      rationale: `「${input.muscle}」存在肌腱/关节不适${jointsText}，软组织适应速度慢于肌肉；优先减负换动作保护关节，避免硬扛诱发劳损。`,
    };
  }

  // 优先级 2：Case D — 全身恢复不足（高于局部增容）
  if (systemic === "poor") {
    const reductionPct = 45;
    const deloadSets = oldSets === 0 ? 0 : Math.max(1, Math.round(oldSets * (1 - reductionPct / 100)));
    return {
      muscle: input.muscle,
      diagnosis_case: "D",
      case_label: "全身恢复不足",
      ready_for_adjustment: true,
      old_weekly_sets: oldSets,
      new_weekly_sets: deloadSets,
      recommended_delta_sets: deloadSets - oldSets,
      deload_recommended: true,
      deload_reduction_pct: reductionPct,
      seek_professional_eval: false,
      checklist: [
        "复盘近 14 天平均睡眠时长/质量与生活工作压力源",
        "检查超猩团课/额外高强度有氧是否挤占全身恢复资源",
      ],
      actions: [
        "安排 1 周减量周（Deload），将全身正式工作组下调 40–50%，保持动作技术与中等 RIR(3–4)",
        "在睡眠与全身疲劳回正前，禁止对任何肌群上调周容量",
      ],
      rationale: "近期全身恢复指标偏低（睡眠/疲劳/压力失衡），继续堆积训练量只会放大疲劳成本；先通过减量周恢复本体状态。",
    };
  }

  // 优先级 3：Case C — 局部恢复不足
  if (local === "poor" || (trend === "regressing" && local !== "good")) {
    const rawDelta = trend === "regressing" || oldSets >= 12 ? -2 : -1;
    const newSets = Math.max(0, oldSets + rawDelta);
    return {
      muscle: input.muscle,
      diagnosis_case: "C",
      case_label: "局部恢复不足",
      ready_for_adjustment: true,
      old_weekly_sets: oldSets,
      new_weekly_sets: newSets,
      recommended_delta_sets: newSets - oldSets,
      deload_recommended: false,
      seek_professional_eval: false,
      checklist: [
        "核查相邻训练日是否存在直接或间接协同刺激重叠",
        "检查该肌群是否长期力竭（RIR 0）或堆叠过多高损伤动作",
      ],
      actions: [
        `建议将「${input.muscle}」周容量下调 ${Math.abs(newSets - oldSets)} 组（${oldSets} → ${newSets} 组）`,
        "拉长该肌群两次直接刺激之间的恢复间隔，或替换部分高局部损伤动作",
      ],
      rationale: `「${input.muscle}」出现局部持续酸痛或表现回落，当前容量已接近或超过该肌群个人 MRV，需先降容恢复单组质量。`,
    };
  }

  // 优先级 4：Case B — 进度停滞 + 恢复充分
  if (trend === "stalled") {
    const enoughRounds = rounds >= 3;
    const proposedDelta = oldSets >= 14 ? 1 : 2;
    const confirmed = input.prerequisites_confirmed !== false;
    const newSets = enoughRounds ? oldSets + proposedDelta : oldSets;
    return {
      muscle: input.muscle,
      diagnosis_case: "B",
      case_label: "进度停滞但恢复充分",
      ready_for_adjustment: enoughRounds && confirmed,
      old_weekly_sets: oldSets,
      new_weekly_sets: newSets,
      recommended_delta_sets: enoughRounds ? proposedDelta : 0,
      deload_recommended: false,
      seek_professional_eval: false,
      checklist: [...CASE_B_CHECKLIST],
      actions: enoughRounds
        ? [
            "先逐项完成饮食、睡眠、技术、RIR 与记录完整性 5 项自检",
            `确认外因稳定后，为「${input.muscle}」上调 +${proposedDelta} 组/周（${oldSets} → ${newSets} 组），观察未来 3–4 个周期变化`,
          ]
        : [
            `当前仅完成 ${rounds} 轮周期，建议先稳定执行满 3–4 个周期积累可靠趋势数据后再决定是否加组`,
          ],
      rationale: enoughRounds
        ? `「${input.muscle}」连续 ${rounds} 轮核心表现停滞但局部与全身恢复充分，排除外因后具备温和上调 1–2 组/周的空间。`
        : `「${input.muscle}」短期表现偏平但已完成周期不足 3 轮，暂不急于加量，避免过早引入额外疲劳变量。`,
    };
  }

  // 优先级 5：Case A — 持续进步 + 恢复良好
  return {
    muscle: input.muscle,
    diagnosis_case: "A",
    case_label: "持续进步且恢复良好",
    ready_for_adjustment: rounds >= 3,
    old_weekly_sets: oldSets,
    new_weekly_sets: oldSets,
    recommended_delta_sets: 0,
    deload_recommended: false,
    seek_professional_eval: false,
    checklist: [],
    actions: [
      `保持「${input.muscle}」当前周容量（${oldSets} 组/周）不变，继续围绕核心动作执行双进展渐进超负荷`,
    ],
    rationale: `「${input.muscle}」在当前容量下维持稳定进步且恢复良好，正处于个人净收益较优区间，无需盲目加组。`,
  };
}

const CASE_ADJUST_PRIORITY: Record<CycleDiagnosisCase, number> = {
  E: 1,
  D: 2,
  C: 3,
  B: 4,
  A: 5,
};

/**
 * 批量 3-4 周期复盘诊断，并内置防抖护栏：单次复盘默认优先调整 1–2 个肌群（PRD §5 模块 6）
 */
export function diagnoseCycleReview(
  inputs: readonly CycleMuscleDiagnosisInput[],
  options: { maxAdjustMuscles?: number } = {},
): CycleBatchReviewSummary {
  const maxAdjust = Math.max(1, Math.min(4, options.maxAdjustMuscles ?? 2));
  const diagnoses = inputs.map((it) => diagnoseCycleMuscle(it));
  const deloadRecommended = diagnoses.some((d) => d.deload_recommended);

  const actionable = diagnoses
    .filter((d) => d.ready_for_adjustment && d.recommended_delta_sets !== 0)
    .sort((a, b) => {
      const pa = CASE_ADJUST_PRIORITY[a.diagnosis_case];
      const pb = CASE_ADJUST_PRIORITY[b.diagnosis_case];
      if (pa !== pb) return pa - pb;
      return Math.abs(b.recommended_delta_sets) - Math.abs(a.recommended_delta_sets);
    });

  // 若触发全身减量（Case D），全身统一减量而不截断为 2 个肌群；否则严格执行 1-2 个肌群防抖护栏
  const priorityAdjustments = deloadRecommended ? actionable : actionable.slice(0, maxAdjust);
  const deferredAdjustments = deloadRecommended ? [] : actionable.slice(maxAdjust);

  return {
    max_adjust_muscles: maxAdjust,
    deload_recommended: deloadRecommended,
    diagnoses,
    priority_adjustments: priorityAdjustments,
    deferred_adjustments: deferredAdjustments,
  };
}
