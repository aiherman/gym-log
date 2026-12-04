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
}

export interface SessionSummary {
  training_id: number;
  start_time: string;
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
}
