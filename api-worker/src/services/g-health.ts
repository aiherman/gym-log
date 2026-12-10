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
  };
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

async function callGHealthJson<T>(
  env: Pick<Env, "G_HEALTH" | "G_HEALTH_API_KEY" | "G_HEALTH_BASE_URL">,
  pathAndQuery: string,
): Promise<T | null> {
  if (!isGHealthConfigured(env)) return null;
  const apiKey = env.G_HEALTH_API_KEY!;

  try {
    const res = env.G_HEALTH
      ? await env.G_HEALTH.fetch(`https://g-health.internal${pathAndQuery}`, {
          headers: { "X-API-Key": apiKey },
        })
      : await fetch(`${env.G_HEALTH_BASE_URL!.replace(/\/$/, "")}${pathAndQuery}`, {
          headers: { "X-API-Key": apiKey },
        });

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
