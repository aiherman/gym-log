/**
 * g-health-worker 客户端封装（Cloudflare Service Binding 优先，支持 HTTP 回退）
 * 严格限定仅管理员本人视角可访问个人 Fitbit Air 生理数据。
 */
import type { Env } from "../env";
import type { AuthUser } from "../lib/middleware";

export type WorkoutHrResolution = "raw" | "5s" | "15s" | "30s" | "60s";

export interface WorkoutHrPoint {
  ts: string;
  tOffsetSec: number;
  bpm: number;
  min: number;
  max: number;
}

export interface HrZoneStat {
  zone: string;
  label: string;
  minBpm: number;
  maxBpm: number;
  seconds: number;
  pct: number;
}

export interface WorkoutHrResponse {
  ok: boolean;
  window: {
    start: string;
    end: string;
    startTs: number;
    endTs: number;
    durationSec: number;
    resolution: WorkoutHrResolution;
  };
  dataSource: "r2_raw" | "d1_minute" | "none";
  summary: {
    sampleCount: number;
    avgBpm: number | null;
    minBpm: number | null;
    maxBpm: number | null;
    p95Bpm: number | null;
    coverageRatio: number;
    maxHrRef: number;
    zoneMethod?: "karvonen" | "percent_max";
    restingHrRef?: number | null;
  };
  zones: HrZoneStat[];
  points: WorkoutHrPoint[];
  matchedExercises: Array<{
    exerciseId: string;
    exerciseType: string | null;
    displayName: string | null;
    startTs: number;
    endTs: number;
    activeDurationSec: number | null;
    caloriesKcal: number | null;
    avgHrBpm: number | null;
    azm: number | null;
  }>;
}

export interface ReadinessFactor {
  metric: string;
  status: "good" | "warn" | "bad";
  detail: string;
}

export interface ReadinessAlert {
  level: "info" | "warn" | "high";
  code: string;
  title: string;
  detail: string;
}

export interface SyncHealthStatus {
  healthy: boolean;
  status: "ok" | "stale" | "error";
  lastSuccessAt: string | null;
  hoursSinceSuccess: number | null;
  consecutiveErrors: number;
  latestError: string | null;
  message: string | null;
}

export interface ReadinessResponse {
  ok: boolean;
  date: string;
  baselineDays: number;
  dataCompleteness: "complete" | "partial" | "missing";
  metrics: {
    restingHr: number | null;
    rhrMethod: string | null;
    hrvRmssdMs: number | null;
    hrvDeepRmssdMs: number | null;
    spo2Avg: number | null;
    respiratoryRate: number | null;
    sleepTempDeltaC: number | null;
    stepsTotal: number | null;
    activeKcal: number | null;
    totalKcal: number | null;
    sleep: {
      totalMin: number | null;
      deepMin: number | null;
      lightMin: number | null;
      remMin: number | null;
      awakeMin: number | null;
      efficiencyPct: number | null;
    };
  };
  baseline: {
    sampleDays: {
      restingHr: number;
      hrv: number;
      sleep: number;
      spo2: number;
    };
    avgRestingHr: number | null;
    avgHrvRmssdMs: number | null;
    avgSleepTotalMin: number | null;
    avgSpo2: number | null;
  };
  deltas: {
    restingHrDelta: number | null;
    hrvDeltaMs: number | null;
    hrvDeltaPct: number | null;
    sleepDeltaMin: number | null;
    respRateDelta?: number | null;
  };
  readiness?: {
    score: number;
    status: "ready" | "caution" | "strained" | "unknown";
    label: string;
    summary: string;
    factors: ReadinessFactor[];
  };
  alerts?: ReadinessAlert[];
  syncHealth?: SyncHealthStatus;
}

export interface WorkoutHrSyncResponse {
  ok: boolean;
  skipped?: boolean;
  reason?: string;
  retryAfterSec?: number;
  syncedAt?: string;
  summary?: Record<string, unknown>;
}

export interface HealthDailyMetricItem {
  date: string;
  steps_total: number | null;
  distance_m: number | null;
  active_kcal: number | null;
  total_kcal: number | null;
  azm_total: number | null;
  resting_hr: number | null;
  hrv_rmssd_ms: number | null;
  spo2_avg: number | null;
  respiratory_rate: number | null;
  sleep_temp_delta_c: number | null;
  sleep_total_min: number | null;
  sleep_deep_min: number | null;
  sleep_rem_min: number | null;
}

export interface HealthExerciseItem {
  exercise_id: string;
  local_date: string;
  start_ts: number;
  end_ts: number;
  utc_offset_sec: number;
  active_duration_sec: number | null;
  exercise_type: string | null;
  display_name: string | null;
  calories_kcal: number | null;
  distance_m: number | null;
  steps: number | null;
  avg_hr_bpm: number | null;
  azm: number | null;
}

export interface DebriefHeartRateSummary {
  data_source: "r2_raw" | "d1_minute" | "none";
  sample_count: number;
  avg_bpm: number | null;
  min_bpm: number | null;
  max_bpm: number | null;
  p95_bpm: number | null;
  coverage_ratio: number;
  zones: HrZoneStat[];
  matched_calories_kcal: number | null;
  matched_azm: number | null;
}

export function canAccessPersonalHealth(
  user: AuthUser | null,
  targetUserId: string | null,
): boolean {
  return Boolean(
    user &&
      user.role === "admin" &&
      targetUserId &&
      targetUserId === user.id,
  );
}

export function isGHealthConfigured(env: Pick<Env, "G_HEALTH" | "G_HEALTH_API_KEY" | "G_HEALTH_BASE_URL">): boolean {
  return Boolean(env.G_HEALTH_API_KEY && (env.G_HEALTH || env.G_HEALTH_BASE_URL));
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

/**
 * 将 "HH:mm" / "HH:mm:ss" / "YYYY-MM-DD HH:mm:ss" 统一规范化为无时区 BJT 时间戳。
 */
export function normalizeBjtTimestamp(dateStr: string, timeOrTs: string): string {
  const trimmed = (timeOrTs || "").trim();
  if (!trimmed) return "";
  if (/^\d{4}-\d{2}-\d{2}/.test(trimmed)) return trimmed;
  if (/^\d{2}:\d{2}(:\d{2})?$/.test(trimmed)) {
    const withSec = trimmed.length === 5 ? `${trimmed}:00` : trimmed;
    return `${dateStr} ${withSec}`;
  }
  return trimmed;
}

/**
 * 将 "YYYY-MM-DD HH:mm:ss" / ISO 字符串增加指定分钟数（保留无时区 BJT 格式输出）。
 */
export function addMinutesBjt(startTime: string, minutes: number): string | null {
  const trimmed = (startTime || "").trim();
  if (!trimmed) return null;

  if (/(?:Z|[+-]\d{2}:?\d{2})$/i.test(trimmed)) {
    const ms = Date.parse(trimmed);
    if (!Number.isFinite(ms)) return null;
    return new Date(ms + minutes * 60_000).toISOString();
  }

  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?$/.exec(trimmed);
  if (!m) return null;

  const ms = Date.UTC(
    Number(m[1]),
    Number(m[2]) - 1,
    Number(m[3]),
    Number(m[4] ?? "0"),
    Number(m[5] ?? "0"),
    Number(m[6] ?? "0"),
  );
  const next = new Date(ms + minutes * 60_000);
  return (
    `${next.getUTCFullYear()}-${pad2(next.getUTCMonth() + 1)}-${pad2(next.getUTCDate())} ` +
    `${pad2(next.getUTCHours())}:${pad2(next.getUTCMinutes())}:${pad2(next.getUTCSeconds())}`
  );
}

/**
 * 将 "YYYY-MM-DD HH:mm:ss"（BJT）或带时区的 ISO 字符串转为 Unix Epoch 秒。
 */
export function parseBjtToEpochSec(tsStr: string): number | null {
  const trimmed = (tsStr || "").trim();
  if (!trimmed) return null;

  if (/(?:Z|[+-]\d{2}:?\d{2})$/i.test(trimmed)) {
    const ms = Date.parse(trimmed);
    return Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
  }

  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?$/.exec(trimmed);
  if (!m) return null;

  const ms = Date.UTC(
    Number(m[1]),
    Number(m[2]) - 1,
    Number(m[3]),
    Number(m[4] ?? "0"),
    Number(m[5] ?? "0"),
    Number(m[6] ?? "0"),
  );
  return Math.floor(ms / 1000) - 8 * 3600;
}

/**
 * 将 Unix Epoch 秒格式化为 "YYYY-MM-DD HH:mm:ss" (UTC+8 BJT)。
 */
export function epochSecToBjtString(epochSec: number): string {
  const d = new Date((Math.floor(epochSec) + 8 * 3600) * 1000);
  return (
    `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())} ` +
    `${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}:${pad2(d.getUTCSeconds())}`
  );
}

async function callGHealthJson<T>(
  env: Pick<Env, "G_HEALTH" | "G_HEALTH_API_KEY" | "G_HEALTH_BASE_URL">,
  pathAndQuery: string,
  options: { method?: "GET" | "POST" } = {},
): Promise<T | null> {
  if (!isGHealthConfigured(env)) return null;
  const apiKey = env.G_HEALTH_API_KEY!;
  const method = options.method ?? "GET";
  const init: RequestInit =
    method === "POST"
      ? { method: "POST", headers: { "X-API-Key": apiKey } }
      : { headers: { "X-API-Key": apiKey } };

  try {
    const res = env.G_HEALTH
      ? await env.G_HEALTH.fetch(`https://g-health.internal${pathAndQuery}`, init)
      : await fetch(`${env.G_HEALTH_BASE_URL!.replace(/\/$/, "")}${pathAndQuery}`, init);

    if (!res.ok) return null;
    const data = (await res.json()) as T & { ok?: boolean };
    if (data && data.ok === false) return null;
    return data;
  } catch {
    return null;
  }
}

export async function fetchWorkoutHr(
  env: Pick<Env, "G_HEALTH" | "G_HEALTH_API_KEY" | "G_HEALTH_BASE_URL">,
  params: {
    start: string;
    end: string;
    resolution?: WorkoutHrResolution;
    includeExercise?: boolean;
  },
): Promise<WorkoutHrResponse | null> {
  const qs = new URLSearchParams({
    start: params.start,
    end: params.end,
    resolution: params.resolution ?? "15s",
    includeExercise: params.includeExercise === false ? "0" : "1",
  });
  return callGHealthJson<WorkoutHrResponse>(env, `/v1/workout-hr?${qs.toString()}`);
}

export interface SessionWorkoutHrResult extends WorkoutHrResponse {
  windowEstimated: boolean;
  windowCalibrated: boolean;
}

/**
 * 获取单次训练心率：当 session 缺失 end_time（先按 +60m 估算）且匹配的 Fitbit exercise_sessions
 * 与估算窗口存在明显重叠并有 3 分钟以上偏移时，自动按真实运动窗口二次精准拉取。
 */
export async function fetchSessionWorkoutHr(
  env: Pick<Env, "G_HEALTH" | "G_HEALTH_API_KEY" | "G_HEALTH_BASE_URL">,
  params: {
    date: string;
    startTime: string;
    endTime?: string | null;
    resolution?: WorkoutHrResolution;
  },
): Promise<SessionWorkoutHrResult | null> {
  const start = normalizeBjtTimestamp(params.date, params.startTime);
  const windowEstimated = !params.endTime;
  const effectiveEnd = params.endTime
    ? normalizeBjtTimestamp(params.date, params.endTime)
    : addMinutesBjt(start, 60);
  if (!start || !effectiveEnd || effectiveEnd <= start) {
    return null;
  }

  const resolution = params.resolution ?? "15s";
  const initial = await fetchWorkoutHr(env, {
    start,
    end: effectiveEnd,
    resolution,
  });
  if (!initial) return null;

  let windowCalibrated = false;
  let result = initial;

  if (windowEstimated && Array.isArray(initial.matchedExercises) && initial.matchedExercises.length > 0) {
    const reqStartTs = initial.window?.startTs ?? parseBjtToEpochSec(start);
    const reqEndTs = initial.window?.endTs ?? parseBjtToEpochSec(effectiveEnd);

    if (reqStartTs != null && reqEndTs != null) {
      let bestEx: WorkoutHrResponse["matchedExercises"][number] | null = null;
      let bestOverlap = -1;

      for (const ex of initial.matchedExercises) {
        if (!Number.isFinite(ex.startTs) || !Number.isFinite(ex.endTs) || ex.endTs <= ex.startTs) {
          continue;
        }
        const dur = ex.endTs - ex.startTs;
        if (dur < 600 || dur > 14400) continue;
        if (ex.endTs < reqStartTs - 900 || ex.startTs > reqEndTs + 900) continue;

        const overlap = Math.min(ex.endTs, reqEndTs) - Math.max(ex.startTs, reqStartTs);
        if (overlap > bestOverlap) {
          bestOverlap = overlap;
          bestEx = ex;
        }
      }

      if (
        bestEx &&
        (Math.abs(bestEx.startTs - reqStartTs) >= 180 || Math.abs(bestEx.endTs - reqEndTs) >= 180)
      ) {
        const calStart = epochSecToBjtString(bestEx.startTs);
        const calEnd = epochSecToBjtString(bestEx.endTs);
        const calibrated = await fetchWorkoutHr(env, {
          start: calStart,
          end: calEnd,
          resolution,
        });
        if (calibrated) {
          result = calibrated;
          windowCalibrated = true;
        }
      }
    }
  }

  return {
    ...result,
    windowEstimated,
    windowCalibrated,
  };
}

export async function fetchDailyReadiness(
  env: Pick<Env, "G_HEALTH" | "G_HEALTH_API_KEY" | "G_HEALTH_BASE_URL">,
  params: { date: string; baselineDays?: number },
): Promise<ReadinessResponse | null> {
  const qs = new URLSearchParams({
    date: params.date,
    baselineDays: String(params.baselineDays ?? 14),
  });
  return callGHealthJson<ReadinessResponse>(env, `/v1/readiness?${qs.toString()}`);
}

export async function triggerWorkoutHrSync(
  env: Pick<Env, "G_HEALTH" | "G_HEALTH_API_KEY" | "G_HEALTH_BASE_URL">,
): Promise<WorkoutHrSyncResponse | null> {
  return callGHealthJson<WorkoutHrSyncResponse>(env, "/v1/sync-hr", { method: "POST" });
}

export async function fetchHealthDailyMetrics(
  env: Pick<Env, "G_HEALTH" | "G_HEALTH_API_KEY" | "G_HEALTH_BASE_URL">,
  params: { from: string; to: string; limit?: number },
): Promise<HealthDailyMetricItem[] | null> {
  const qs = new URLSearchParams({
    from: params.from,
    to: params.to,
    limit: String(params.limit ?? 30),
  });
  const res = await callGHealthJson<{ ok: boolean; items?: HealthDailyMetricItem[] }>(
    env,
    `/v1/daily?${qs.toString()}`,
  );
  return Array.isArray(res?.items) ? res.items : null;
}

export async function fetchHealthExercises(
  env: Pick<Env, "G_HEALTH" | "G_HEALTH_API_KEY" | "G_HEALTH_BASE_URL">,
  params: { from: string; to: string; limit?: number; type?: string },
): Promise<HealthExerciseItem[] | null> {
  const qs = new URLSearchParams({
    from: params.from,
    to: params.to,
    limit: String(params.limit ?? 60),
  });
  if (params.type) qs.set("type", params.type);
  const res = await callGHealthJson<{ ok: boolean; items?: HealthExerciseItem[] }>(
    env,
    `/v1/exercises?${qs.toString()}`,
  );
  return Array.isArray(res?.items) ? res.items : null;
}
