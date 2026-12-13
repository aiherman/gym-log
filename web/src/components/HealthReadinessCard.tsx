import React, { useEffect, useState } from "react";
import { getAsUser } from "../api";
import { cachedApi } from "../cache";
import type { RecoveryLog } from "../types";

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

export interface ReadinessApiResponse {
  available: boolean;
  reason?: string;
  is_fallback_yesterday?: boolean;
  date?: string;
  baselineDays?: number;
  dataCompleteness?: "complete" | "partial" | "missing";
  metrics?: {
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
  baseline?: {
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
  deltas?: {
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

export interface HealthReadinessCardProps {
  checkinChecked?: boolean;
  todayLog?: RecoveryLog | null;
  todayLogged?: boolean;
  onOpenCheckin?: () => void;
  onReadinessLoaded?: (data: ReadinessApiResponse | null) => void;
}

function fmtSleepMin(totalMin: number | null | undefined): string {
  if (totalMin == null || totalMin <= 0) return "—";
  const h = Math.floor(totalMin / 60);
  const m = Math.round(totalMin % 60);
  return h > 0 ? `${h}h ${m}m` : `${m}m`;
}

function fmtDelta(val: number | null | undefined, unit: string, digits = 1): string | null {
  if (val == null || !Number.isFinite(val)) return null;
  const rounded = Number(val.toFixed(digits));
  const sign = rounded > 0 ? "+" : "";
  return `${sign}${digits === 0 ? Math.round(rounded) : rounded}${unit}`;
}

function getReadinessStatus(data: ReadinessApiResponse): {
  label: string;
  tone: "good" | "mid" | "warn";
  hint: string;
} {
  if (data.readiness && data.readiness.status !== "unknown") {
    const tone =
      data.readiness.status === "ready"
        ? "good"
        : data.readiness.status === "strained"
          ? "warn"
          : "mid";
    return {
      label: `${Math.round(data.readiness.score)}分 · ${data.readiness.label}`,
      tone,
      hint: data.readiness.summary,
    };
  }

  const deltas = data.deltas;
  const sleepMin = data.metrics?.sleep?.totalMin ?? null;
  let score = 0;

  if (deltas?.hrvDeltaPct != null) {
    if (deltas.hrvDeltaPct <= -12) score -= 2;
    else if (deltas.hrvDeltaPct <= -5) score -= 1;
    else if (deltas.hrvDeltaPct >= 5) score += 1;
  }

  if (deltas?.restingHrDelta != null) {
    if (deltas.restingHrDelta >= 4) score -= 2;
    else if (deltas.restingHrDelta >= 2) score -= 1;
    else if (deltas.restingHrDelta <= -1.5) score += 1;
  }

  if (sleepMin != null && sleepMin < 360) score -= 1;
  else if (deltas?.sleepDeltaMin != null && deltas.sleepDeltaMin <= -60) score -= 1;
  else if (deltas?.sleepDeltaMin != null && deltas.sleepDeltaMin >= 30) score += 1;

  if (score <= -2) {
    return {
      label: "恢复承压",
      tone: "warn",
      hint: "HRV/静息心率或睡眠低于近14天基线，今日可适度控制力竭组与容量",
    };
  }
  if (score >= 1 || (data.dataCompleteness === "complete" && score === 0)) {
    return {
      label: "状态充沛",
      tone: "good",
      hint: "生理基线平稳或偏优，适合按计划推进主项负荷与高质量正式组",
    };
  }
  return {
    label: "恢复平稳",
    tone: "mid",
    hint: "处于正常波动区间，按RIR目标平稳推进训练即可",
  };
}

type UsableReadiness = ReadinessApiResponse & {
  metrics: NonNullable<ReadinessApiResponse["metrics"]>;
};

function isUsableReadiness(res: ReadinessApiResponse | null): res is UsableReadiness {
  return Boolean(res && res.available && res.dataCompleteness !== "missing" && res.metrics);
}

function hasSyncWarning(res: ReadinessApiResponse | null): boolean {
  return Boolean(res && res.available && res.syncHealth && !res.syncHealth.healthy);
}

export function HealthReadinessCard({
  checkinChecked,
  todayLog,
  todayLogged,
  onOpenCheckin,
  onReadinessLoaded,
}: HealthReadinessCardProps) {
  const [data, setData] = useState<ReadinessApiResponse | null>(null);

  useEffect(() => {
    let cancelled = false;
    if (getAsUser()) {
      setData(null);
      onReadinessLoaded?.(null);
      return;
    }

    cachedApi<ReadinessApiResponse>("/api/health/readiness", { ttlMs: 300_000 })
      .then((res) => {
        if (cancelled) return;
        setData(res);
        onReadinessLoaded?.(isUsableReadiness(res) || hasSyncWarning(res) ? res : null);
      })
      .catch(() => {
        if (cancelled) return;
        setData(null);
        onReadinessLoaded?.(null);
      });

    return () => {
      cancelled = true;
    };
  }, [onReadinessLoaded]);

  const hasMetrics = isUsableReadiness(data);
  const syncHealth = data?.syncHealth;
  const showSyncWarning = Boolean(syncHealth && !syncHealth.healthy);

  if (!hasMetrics && !showSyncWarning) {
    return null;
  }

  const metrics = hasMetrics ? data.metrics : null;
  const deltas = hasMetrics ? data.deltas : undefined;
  const baseline = hasMetrics ? data.baseline : undefined;
  const sleep = metrics?.sleep;
  const status = getReadinessStatus(data!);

  const deep = sleep?.deepMin ?? 0;
  const rem = sleep?.remMin ?? 0;
  const light = sleep?.lightMin ?? 0;
  const awake = sleep?.awakeMin ?? 0;
  const sleepStageSum = deep + rem + light + awake;

  const rhrDeltaStr = fmtDelta(deltas?.restingHrDelta, " bpm", 1);
  const hrvDeltaPctStr = fmtDelta(deltas?.hrvDeltaPct, "%", 0);
  const hrvDeltaMsStr = fmtDelta(deltas?.hrvDeltaMs, " ms", 1);
  const sleepDeltaStr = fmtDelta(deltas?.sleepDeltaMin, "m", 0);
  const baselineLabel = `${data?.baselineDays ?? 14}d`;

  const rhrTone =
    deltas?.restingHrDelta == null
      ? ""
      : deltas.restingHrDelta >= 3
        ? "is-down"
        : deltas.restingHrDelta <= -1
          ? "is-up"
          : "";
  const hrvTone =
    deltas?.hrvDeltaPct == null
      ? ""
      : deltas.hrvDeltaPct <= -10
        ? "is-down"
        : deltas.hrvDeltaPct >= 5
          ? "is-up"
          : "";
  const sleepTone =
    deltas?.sleepDeltaMin == null
      ? ""
      : deltas.sleepDeltaMin <= -45
        ? "is-down"
        : deltas.sleepDeltaMin >= 20
          ? "is-up"
          : "";

  const warnAlerts = hasMetrics
    ? (data.alerts || []).filter((a) => a.level === "warn" || a.level === "high").slice(0, 2)
    : [];

  return (
    <section className="gh-card gh-ready-card" aria-label="生理就绪度">
      <div className="gh-head">
        <div>
          <div className="gh-title-row">
            <span className="gh-dot" />
            <span className="gh-title">
              {hasMetrics
                ? data.is_fallback_yesterday
                  ? "昨日生理就绪度（今日同步中）"
                  : "今日生理就绪度"
                : "Fitbit 同步预警"}
            </span>
            {data?.date && <span className="gh-badge gh-badge-muted num">{data.date}</span>}
          </div>
          <div className="gh-sub">
            {hasMetrics ? status.hint : syncHealth?.message || "Google Health 数据同步延迟或异常"}
          </div>
        </div>

        {hasMetrics ? (
          <span className={`gh-pill is-${status.tone} num`}>{status.label}</span>
        ) : (
          <span className="gh-pill is-warn">
            {syncHealth?.status === "error" ? "同步异常" : "同步延迟"}
          </span>
        )}
      </div>

      {showSyncWarning && (
        <div
          style={{
            marginTop: 10,
            padding: "9px 12px",
            borderRadius: 10,
            background: "rgba(248, 113, 113, 0.1)",
            border: "1px solid rgba(248, 113, 113, 0.28)",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 10,
            flexWrap: "wrap",
            fontSize: 12,
            color: "#fca5a5",
          }}
        >
          <span>
            ⚠️ {syncHealth?.message || "Google Health 长时间未成功同步（可能 OAuth 需重新授权）"}
          </span>
          <a
            href="https://health.amxz.love"
            target="_blank"
            rel="noopener noreferrer"
            style={{
              color: "#fde68a",
              fontWeight: 600,
              textDecoration: "none",
              whiteSpace: "nowrap",
            }}
          >
            前往健康看板排查 →
          </a>
        </div>
      )}

      {hasMetrics && metrics && (
        <>
          <div className="gh-ready-grid num">
            <div className="gh-kpi">
              <div className="gh-kpi-label">静息心率 RHR</div>
              <div className="gh-kpi-val">
                {metrics.restingHr != null ? Math.round(metrics.restingHr) : "—"}
                <span className="gh-kpi-unit">bpm</span>
              </div>
              <div className={`gh-kpi-delta ${rhrTone}`}>
                {rhrDeltaStr
                  ? `${rhrDeltaStr} vs ${baselineLabel}`
                  : baseline?.avgRestingHr != null
                    ? `基线 ${Math.round(baseline.avgRestingHr)}`
                    : "待建立基线"}
              </div>
            </div>

            <div className="gh-kpi">
              <div className="gh-kpi-label">HRV · RMSSD</div>
              <div className="gh-kpi-val">
                {metrics.hrvRmssdMs != null ? Math.round(metrics.hrvRmssdMs) : "—"}
                <span className="gh-kpi-unit">ms</span>
              </div>
              <div className={`gh-kpi-delta ${hrvTone}`}>
                {hrvDeltaPctStr
                  ? `${hrvDeltaPctStr}${hrvDeltaMsStr ? ` (${hrvDeltaMsStr})` : ""} vs ${baselineLabel}`
                  : baseline?.avgHrvRmssdMs != null
                    ? `基线 ${Math.round(baseline.avgHrvRmssdMs)}ms`
                    : "待建立基线"}
              </div>
            </div>

            <div className="gh-kpi">
              <div className="gh-kpi-label">夜间睡眠</div>
              <div className="gh-kpi-val">{fmtSleepMin(sleep?.totalMin)}</div>
              <div className={`gh-kpi-delta ${sleepTone}`}>
                {sleepDeltaStr
                  ? `${sleepDeltaStr} vs ${baselineLabel}`
                  : sleep?.efficiencyPct != null
                    ? `效率 ${Math.round(sleep.efficiencyPct)}%`
                    : "Fitbit 睡眠"}
              </div>
            </div>

            <div className="gh-kpi">
              <div className="gh-kpi-label">
                {metrics.spo2Avg != null ? "血氧 SpO₂" : "日常活动"}
              </div>
              <div className="gh-kpi-val">
                {metrics.spo2Avg != null ? (
                  <>
                    {metrics.spo2Avg.toFixed(1)}
                    <span className="gh-kpi-unit">%</span>
                  </>
                ) : metrics.stepsTotal != null ? (
                  <>
                    {metrics.stepsTotal.toLocaleString()}
                    <span className="gh-kpi-unit">步</span>
                  </>
                ) : (
                  "—"
                )}
              </div>
              <div className="gh-kpi-delta">
                {metrics.stepsTotal != null && metrics.spo2Avg != null
                  ? `${metrics.stepsTotal.toLocaleString()} 步${metrics.activeKcal != null ? ` · ${Math.round(metrics.activeKcal)} kcal` : ""}`
                  : metrics.sleepTempDeltaC != null
                    ? `皮温 ${metrics.sleepTempDeltaC >= 0 ? "+" : ""}${metrics.sleepTempDeltaC.toFixed(2)}°C`
                    : metrics.respiratoryRate != null
                      ? `呼吸 ${metrics.respiratoryRate.toFixed(1)} 次/分`
                      : "Fitbit Air"}
              </div>
            </div>
          </div>

          {warnAlerts.length > 0 && (
            <div style={{ display: "flex", flexDirection: "column", gap: 6, marginTop: 10 }}>
              {warnAlerts.map((al) => (
                <div
                  key={al.code}
                  style={{
                    padding: "7px 10px",
                    borderRadius: 9,
                    fontSize: 12,
                    lineHeight: 1.45,
                    background:
                      al.level === "high"
                        ? "rgba(248, 113, 113, 0.1)"
                        : "rgba(251, 191, 36, 0.09)",
                    border:
                      al.level === "high"
                        ? "1px solid rgba(248, 113, 113, 0.25)"
                        : "1px solid rgba(251, 191, 36, 0.22)",
                    color: al.level === "high" ? "#fca5a5" : "#fde68a",
                  }}
                >
                  <b>{al.title}</b>：{al.detail}
                </div>
              ))}
            </div>
          )}

          {sleepStageSum > 0 && (
            <div className="gh-sleep">
              <div className="gh-sleep-bar" aria-label="睡眠分期分布">
                {[
                  { key: "deep", label: "深睡", min: deep, color: "#60A5FA" },
                  { key: "rem", label: "REM", min: rem, color: "#A78BFA" },
                  { key: "light", label: "浅睡", min: light, color: "#34D399" },
                  { key: "awake", label: "清醒", min: awake, color: "#6B7280" },
                ].map((st) => {
                  if (st.min <= 0) return null;
                  const pct = (st.min / sleepStageSum) * 100;
                  return (
                    <div
                      key={st.key}
                      className="gh-sleep-seg"
                      style={{ width: `${pct}%`, backgroundColor: st.color }}
                      title={`${st.label} ${Math.round(st.min)}m (${Math.round(pct)}%)`}
                    />
                  );
                })}
              </div>
              <div className="gh-sleep-legend num">
                {deep > 0 && (
                  <span>
                    <i style={{ backgroundColor: "#60A5FA" }} />深睡 {Math.round(deep)}m
                  </span>
                )}
                {rem > 0 && (
                  <span>
                    <i style={{ backgroundColor: "#A78BFA" }} />REM {Math.round(rem)}m
                  </span>
                )}
                {light > 0 && (
                  <span>
                    <i style={{ backgroundColor: "#34D399" }} />浅睡 {Math.round(light)}m
                  </span>
                )}
                {awake > 0 && (
                  <span>
                    <i style={{ backgroundColor: "#6B7280" }} />清醒 {Math.round(awake)}m
                  </span>
                )}
                {sleep?.efficiencyPct != null && (
                  <span className="gh-sleep-eff">效率 {Math.round(sleep.efficiencyPct)}%</span>
                )}
              </div>
            </div>
          )}
        </>
      )}

      {onOpenCheckin && checkinChecked && !todayLogged ? (
        <button type="button" className="gh-checkin-bar" onClick={onOpenCheckin}>
          <div>
            <div className="gh-checkin-bar-title">🌙 补充主观体感与关节打卡</div>
            <div className="gh-checkin-bar-sub">
              {hasMetrics && !data?.is_fallback_yesterday && metrics?.sleep?.totalMin
                ? "睡眠已自动同步 Fitbit，5 秒补全压力 / 疲劳 / 关节状态"
                : "5 秒补全睡眠体感、压力、疲劳与关节状态"}
            </div>
          </div>
          <span className="exp-pill rir">去打卡 →</span>
        </button>
      ) : onOpenCheckin && todayLogged ? (
        <button type="button" className="gh-checkin-bar is-done" onClick={onOpenCheckin}>
          <div>
            <div className="gh-checkin-bar-title" style={{ color: "var(--accent)" }}>
              ✓ 今日主观恢复已打卡
            </div>
            {todayLog && (
              <div className="gh-checkin-bar-sub num">
                {todayLog.sleep_hours != null ? `睡眠 ${todayLog.sleep_hours}h` : "已记录恢复"}
                {todayLog.fatigue_level != null ? ` · 疲劳 ${todayLog.fatigue_level}/5` : ""}
                {todayLog.stress_level != null ? ` · 压力 ${todayLog.stress_level}/5` : ""}
              </div>
            )}
          </div>
          <span style={{ fontSize: 11, color: "var(--text-3)" }}>更新</span>
        </button>
      ) : null}
    </section>
  );
}
