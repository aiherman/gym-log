export interface CurrentUser {
  id: string;
  email: string;
  display_name: string | null;
  role: "admin" | "user";
  smc_user_id: number | null;
}

export interface MeResponse {
  user: CurrentUser;
  smc_bound: boolean;
  smc: {
    smc_user_id: number | null;
    authorized_at: number | null;
    last_used_at: number | null;
    scopes: string[] | null;
  } | null;
  last_sync: {
    status: string;
    started_at: string;
    finished_at: string | null;
    new_sessions: number;
    updated_sessions: number;
  } | null;
}

export type SetType = "working" | "warmup" | "dropset" | "superset" | "other";
export type MuscleLengthBias = "lengthened" | "mid" | "shortened" | "mixed";
export type ResistanceProfile = "descending" | "constant" | "ascending" | "nonlinear";
export type RecoveryCostTier = "low" | "medium" | "high";
export type ExercisePrefStatus = "core" | "favorite" | "excluded" | "caution";
export type MusclePriorityLevel = 1 | 2 | 3 | 0; // 1=一级, 2=二级, 3=三级, 0=放弃直接训练
export type JointSeverity = "none" | "mild" | "moderate" | "severe";
export type DiagnosisCase = "A" | "B" | "C" | "D" | "E";

export const VOLUME_POOL_MUSCLES = [
  "胸肌",
  "三角肌前束",
  "三角肌中束",
  "肱三头肌",
  "背阔肌",
  "上背肌群",
  "竖脊肌",
  "三角肌后束",
  "肱二头肌",
  "股四头肌",
  "腘绳肌",
  "臀大肌",
  "臀中小肌",
  "大腿内收肌",
  "小腿",
  "腹肌",
] as const;

export type VolumePoolMuscle = (typeof VOLUME_POOL_MUSCLES)[number];

export interface PlanItem {
  id: number;
  name: string;
  image: string | null;
  primary_muscles?: string[];
  equipment?: string[];
  difficulty?: number | null;
  unilateral?: number | null;
  unit?: string | null;
  historical_max_kg?: number | null;
  sets: number;
  reps: number | null;
  duration_s: number | null;
  load_kg: number | null;
  rest_s: number;
  tempo: string | null;
  cue: string;
  // Volume-split & biomechanics extensions (all optional for legacy plan compatibility)
  motion_id?: number | null;
  set_type?: SetType;
  target_muscle?: string | null;
  reps_range?: [number, number] | string | null;
  rir?: string | number | null;
  target_rir?: string | number | null;
  muscle_length_bias?: MuscleLengthBias | null;
  resistance_profile?: ResistanceProfile | null;
  recovery_cost?: RecoveryCostTier | null;
  recovery_cost_tier?: RecoveryCostTier | null;
  alternatives?: string[];
  technique_tag?: string | null;
}

export interface PlanModule {
  name: string;
  items: PlanItem[];
}

export interface WorkoutPlanDetail {
  id: number;
  name: string;
  stage: string | null;
  stage_name: string | null;
  goal_parts: string[];
  duration_min: number | null;
  source?: string;
  reasoning?: string | null;
  favorite?: number;
  modules: PlanModule[];
  dropped?: { id: unknown; reason: string }[];
}

export interface PlanRow {
  id: number;
  name: string;
  stage: string | null;
  stage_name: string | null;
  goal_parts: string[];
  duration_min: number | null;
  favorite: number;
  last_used_at: string | null;
  use_count: number;
  created_at: string;
  updated_at: string;
  source?: string;
}

export interface ShareRow {
  id: number;
  user_id?: string;
  kind: "pt_session" | "group_class" | "self_training";
  training_id: number | null;
  title: string;
  description: string | null;
  class_name: string | null;
  trainer: string | null;
  box_name: string | null;
  plan_title: string | null;
  plan_series: string | null;
  plan_part: string | null;
  session_date: string | null;
  view_count: number;
  save_count: number;
  created_at: string;
  author_name?: string;
}

export interface CandidateItem {
  training_id: number;
  date: string;
  duration_min: number;
  class_name: string | null;
  trainer: string | null;
  plan_title: string | null;
  plan_series: string | null;
  plan_goal: string | null;
  plan_part: string | null;
  plan_training_stage: number | null;
  hit_parts: string[];
  score: number;
  reasons: string[];
}

export interface Exercise {
  id: number;
  motion_id?: number;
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
  unit?: string | null;
  // Biomechanics & user preference extensions
  muscle_length_bias?: MuscleLengthBias | null;
  resistance_profile?: ResistanceProfile | null;
  profile_estimated?: number | boolean | null;
  recovery_cost_tier?: RecoveryCostTier | null;
  fatigue_factors?: Record<string, unknown> | null;
  indirect_weights?: Record<string, number> | null;
  is_custom?: number | boolean;
  created_by_user_id?: string | null;
  pref_status?: ExercisePrefStatus | null;
  exclude_variants?: number | boolean;
  caution_joints?: string[];
  pref_note?: string | null;
}

export interface SessionSummary {
  training_id: number;
  start_time: string;
  end_time?: string | null;
  date: string;
  box_name: string | null;
  class_name: string | null;
  trainer: string | null;
  training_type: string | number | null;
  training_type_label?: string | null;
  plan_title: string | null;
  plan_series: string | null;
  plan_part: string | null;
  plan_load_type: string | null;
  has_detail: number;
  cycle_id?: number | null;
  cycle_day_index?: number | null;
  cycle_round?: number | null;
}

/* ==================== Training Profile & Recovery ==================== */

export interface TrainingProfileBasics {
  age?: number | null;
  sex?: "male" | "female" | "other" | string;
  height_cm?: number | null;
  weight_kg?: number | null;
  bodyfat_pct?: number | null;
  training_years?: number | null;
  level?: "beginner" | "intermediate" | "advanced" | string;
  is_natural?: boolean;
  injury_notes?: string;
  available_equipment?: string[];
}

export interface TrainingProfileStage {
  phase?: "bulk" | "cut" | "recomp" | "maintain" | string;
  calories_kcal?: number | null;
  weight_trend?: string;
  protein_g?: number | null;
  carbs_g?: number | null;
  duration_weeks?: number | null;
  note?: string;
}

export interface TrainingProfileSchedule {
  days_per_week?: number;
  train_days?: number;
  rest_days?: number;
  split_label?: string;
  session_duration_cap_min?: number;
  session_working_sets_cap?: number;
  cardio_routine?: string;
  preferred_rir?: string;
}

export interface MusclePriorityConfig {
  muscle: VolumePoolMuscle | string;
  priority: MusclePriorityLevel;
  target_weekly_sets: number;
  explore_range: [number, number];
  note?: string;
}

export interface TrainingProfile {
  basics: TrainingProfileBasics;
  stage: TrainingProfileStage;
  schedule: TrainingProfileSchedule;
  muscle_priorities: MusclePriorityConfig[];
  updated_at?: string | null;
}

export interface JointDiscomfortItem {
  joint: string;
  severity: JointSeverity;
  note?: string;
}

export interface RecoveryLog {
  date: string;
  sleep_hours: number | null;
  sleep_quality: number | null;
  stress_level: number | null;
  fatigue_level: number | null;
  bodyweight_kg: number | null;
  soreness: string[];
  joint_discomfort: JointDiscomfortItem[];
  cardio_note?: string | null;
  updated_at?: string | null;
}

export interface RecoverySummary7d {
  days_logged: number;
  avg_sleep_hours: number | null;
  avg_sleep_quality: number | null;
  avg_stress_level: number | null;
  avg_fatigue_level: number | null;
  readiness_score?: number | null;
  today_logged?: boolean;
  recent_joint_alerts?: JointDiscomfortItem[];
}

/* ==================== Exercise Preferences & Progression ==================== */

export interface ExercisePref {
  motion_id: number;
  pref_status: ExercisePrefStatus;
  exclude_variants: number | boolean;
  caution_joints: string[];
  note?: string | null;
  updated_at?: string | null;
}

export interface ExerciseProgressionSession {
  date: string;
  training_id?: number;
  sets: {
    load_kg: number | null;
    reps: number | null;
    rir?: number | null;
    set_type?: SetType;
  }[];
  best_e1rm?: number | null;
}

export interface ExerciseProgression {
  motion_id: number;
  sessions: ExerciseProgressionSession[];
  best_e1rm: number | null;
  ready_to_progress: boolean;
  suggestion: string;
  last_summary: string | null;
}

/* ==================== 16-Muscle Volume Pools & Cardio ==================== */

export interface VolumePoolStat {
  muscle: string;
  direct_sets: number;
  indirect_sets: number;
  effective_sets?: number;
  weekly_avg_direct: number;
  weekly_avg_indirect: number;
  frequency_days: number;
  target_weekly_sets?: number | null;
  explore_range?: [number, number] | null;
  priority?: MusclePriorityLevel | null;
  last_trained_days_ago?: number | null;
}

export interface GroupClassCardioSummary {
  total_sessions: number;
  weekly_avg: number;
  high_fatigue_count: number;
  low_fatigue_count: number;
  by_class: {
    class_name: string;
    count: number;
    load_tier: "high" | "medium" | "low";
  }[];
  summary_text?: string;
}

export interface HeatmapDayRow {
  date: string;
  muscles: Record<string, number>;
  total_working_sets: number;
  group_class?: string | null;
}

export interface VolumePoolsResponse {
  days: number;
  total_working_sets: number;
  total_warmup_sets?: number;
  weekly_avg_working_sets?: number;
  sessions_analyzed?: number;
  pt_sessions?: number;
  self_sessions?: number;
  pools: VolumePoolStat[];
  group_cardio?: GroupClassCardioSummary;
  heatmap?: HeatmapDayRow[];
}

/* ==================== Training Cycles, Validation & Review ==================== */

export interface CycleContext {
  cycleId: number;
  dayIndex: number;
  round: number;
  cycleName?: string;
  dayTitle?: string;
}

export interface PostWorkoutFeedback {
  pump?: number;
  local_recovery?: number;
  overall_fatigue?: number;
  joint_discomfort?: JointDiscomfortItem[];
  note?: string;
}

export interface CycleValidationCheck {
  id: string;
  rule?: number;
  name: string;
  status: "pass" | "warn" | "error";
  message: string;
  details?: string[];
}

export interface CycleValidationReport {
  ok: boolean;
  errors: number;
  warnings: number;
  checks: CycleValidationCheck[];
}

export interface CycleMusclePoolPlan {
  muscle: string;
  priority?: MusclePriorityLevel;
  weekly_direct_sets: number;
  weekly_indirect_sets?: number;
  explore_range?: [number, number];
  indirect_sources?: string[];
  suggested_freq?: number;
  rationale?: string;
}

export interface CycleDay {
  id?: number;
  cycle_id?: number;
  day_index: number;
  day_type: "train" | "rest";
  title: string;
  priority_muscles: string[];
  estimated_duration_min?: number | null;
  workout_plan_id?: number | null;
  modules?: PlanModule[];
  working_sets?: number;
  completed_in_current_round?: boolean;
}

export interface CycleAdjustmentLog {
  id: number;
  cycle_id: number;
  round_from: number | null;
  round_to: number | null;
  diagnosis_case: DiagnosisCase | string;
  muscle: string;
  old_weekly_sets: number | null;
  new_weekly_sets: number | null;
  rationale: string | null;
  created_at: string;
}

export interface TrainingCycle {
  id: number;
  name: string;
  split_label: string | null;
  train_days: number;
  rest_days: number;
  target_weekly_sets: number | null;
  target_daily_avg_sets?: number | null;
  round_count: number;
  status: "active" | "archived" | string;
  source?: string;
  notes?: string | null;
  muscle_pools?: CycleMusclePoolPlan[];
  matrix?: {
    muscle_pools?: CycleMusclePoolPlan[];
    by_muscle?: Record<string, Record<string, number>>;
    [key: string]: unknown;
  } | CycleMusclePoolPlan[] | null;
  validation?: CycleValidationReport | null;
  days?: CycleDay[];
  adjustment_logs?: CycleAdjustmentLog[];
  next_day_index?: number | null;
  next_day?: CycleDay | null;
  completed_days_in_round?: number;
  created_at?: string;
  updated_at?: string;
}

export interface CycleUnmatchedExercise {
  name: string;
  day_index: number;
  target_muscle?: string;
  candidates: {
    motion_id: number;
    name: string;
    primary_muscles?: string[];
    equipment?: string[];
    score?: number;
  }[];
}

export interface CycleImportResponse {
  ok: boolean;
  needs_resolution?: boolean;
  cycle_id?: number;
  cycle?: TrainingCycle;
  validation?: CycleValidationReport;
  unmatched?: CycleUnmatchedExercise[];
  parsed?: any;
  error?: string;
  message?: string;
}

export interface PromptExportResponse {
  prompt: string;
  mode?: "json" | "discuss";
  summary: {
    sessions_analyzed: number;
    pt_sessions: number;
    group_classes: number;
    self_sessions?: number;
    working_sets_90d: number;
    familiar_exercises_count: number;
    excluded_count: number;
    recovery_logs_count?: number;
  };
}

export interface CycleReviewDiagnosis {
  muscle: string;
  diagnosis_case: DiagnosisCase;
  title?: string;
  summary: string;
  suggested_delta: number;
  current_weekly_sets: number;
  suggested_weekly_sets: number;
  progress_trend?: "up" | "flat" | "down" | "unknown";
  recovery_status?: "good" | "local_fatigue" | "systemic_fatigue" | "joint_issue";
  checklist?: string[];
  joint_warning?: string | null;
  alternatives?: string[];
}

export interface CycleReviewResponse {
  cycle_id: number;
  cycle_name?: string;
  round_count: number;
  rounds_recommended?: boolean;
  systemic_recovery?: {
    avg_sleep_hours: number | null;
    avg_fatigue: number | null;
    avg_stress: number | null;
    deload_recommended: boolean;
  };
  diagnoses: CycleReviewDiagnosis[];
  guardrail_max_muscles?: number;
}

export interface CycleIterationPoint {
  cycle_id: number;
  cycle_name: string;
  round_count: number;
  weekly_working_sets: number;
  e1rm_growth_pct: number | null;
  avg_recovery_score: number | null;
  status?: string;
  created_at?: string;
}

export interface CycleIterationsResponse {
  points: CycleIterationPoint[];
  adjustment_logs: CycleAdjustmentLog[];
}
