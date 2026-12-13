import React, { useEffect, useMemo, useRef, useState } from "react";
import { api, getAsUser } from "../api";
import { cachedApi, invalidateCache } from "../cache";
import { formatBjtClock } from "../lib/time-bjt";

export interface HrZoneStat {
  zone: string;
  label: string;
  minBpm: number;
  maxBpm: number;
  seconds: number;
  pct: number;
}

export interface WorkoutHrPoint {
  ts: string;
  tOffsetSec: number;
  bpm: number;
  min: number;
  max: number;
}

export interface WorkoutHrResponse {
  available: boolean;
  reason?: string;
  training_id?: number;
  window_estimated?: boolean;
  window_calibrated?: boolean;
  window?: {
    start: string;
    end: string;
    startTs: number;
    endTs: number;
    durationSec: number;
    resolution: "15s" | "60s" | string;
  };
  dataSource?: "r2_raw" | "d1_minute" | "none";
  summary?: {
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
  zones?: HrZoneStat[];
  points?: WorkoutHrPoint[];
  matchedExercises?: Array<{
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

const ZONE_COLORS: Record<string, string> = {
  Z1: "#60A5FA",
  Z2: "#34D399",
  Z3: "#FBBF24",
  Z4: "#FB923C",
  Z5: "#F87171",
};

function fmtClock(ts?: string): string {
  return formatBjtClock(ts, false);
}

function fmtClockSec(ts?: string): string {
  return formatBjtClock(ts, true);
}

function fmtDurationSec(sec: number): string {
  if (sec <= 0) return "0m";
  if (sec < 60) return `${Math.round(sec)}s`;
  return `${Math.round(sec / 60)}m`;
}

function fmtOffset(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `+${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

export function WorkoutHrCard({ trainingId }: { trainingId: number }) {
  const [resolution, setResolution] = useState<"15s" | "60s">("15s");
  const [data, setData] = useState<WorkoutHrResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const [reloadTick, setReloadTick] = useState(0);
  const [syncing, setSyncing] = useState(false);
  const [syncMsg, setSyncMsg] = useState<string | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);

  useEffect(() => {
    setSyncMsg(null);
  }, [trainingId]);

  useEffect(() => {
    let cancelled = false;
    setHoverIdx(null);

    // 管理员“切换查看他人”时前端先做一层快速屏蔽，与后端权限保持一致
    if (getAsUser()) {
      setData(null);
      return;
    }

    setLoading(true);
    cachedApi<WorkoutHrResponse>(
      `/api/sessions/${trainingId}/heart-rate?resolution=${resolution}`,
      {
        ttlMs: 300_000,
        force: reloadTick > 0,
        shouldCache: (r) => Boolean(r?.available && (r.summary?.sampleCount ?? 0) > 0),
      },
    )
      .then((res) => {
        if (!cancelled) setData(res);
      })
      .catch(() => {
        if (!cancelled) setData(null);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [trainingId, resolution, reloadTick]);

  const handleSyncLatestHr = async () => {
    if (syncing || getAsUser()) return;
    setSyncing(true);
    setSyncMsg(null);
    try {
      const res = await api<{ ok: boolean; skipped?: boolean; retryAfterSec?: number }>(
        "/api/health/sync-hr",
        { method: "POST" },
      );
      invalidateCache(`/api/sessions/${trainingId}/heart-rate`);
      invalidateCache("/api/health/readiness");
      setReloadTick((t) => t + 1);
      setSyncMsg(
        res?.skipped
          ? `2 分钟内刚同步过，已刷新心率${res.retryAfterSec ? `（${res.retryAfterSec}s 后可再拉取）` : ""}`
          : "已触发云端同步并刷新心率",
      );
    } catch {
      setSyncMsg("云端同步暂不可用，稍后再试");
    } finally {
      setSyncing(false);
    }
  };

  const points = data?.points || [];
  const zones = data?.zones || [];
  const summary = data?.summary;

  const chart = useMemo(() => {
    if (!points.length) return null;
    const W = 640;
    const H = 196;
    const padL = 36;
    const padR = 12;
    const padT = 16;
    const padB = 26;
    const innerW = W - padL - padR;
    const innerH = H - padT - padB;

    let minV = Infinity;
    let maxV = -Infinity;
    for (const p of points) {
      const lo = Math.min(p.bpm, p.min ?? p.bpm);
      const hi = Math.max(p.bpm, p.max ?? p.bpm);
      if (lo < minV) minV = lo;
      if (hi > maxV) maxV = hi;
    }
    const yMin = Math.max(40, Math.floor((minV - 8) / 10) * 10);
    const yMax = Math.min(220, Math.ceil((maxV + 8) / 10) * 10);
    const ySpan = Math.max(20, yMax - yMin);

    const maxOffset = Math.max(1, points[points.length - 1].tOffsetSec, data?.window?.durationSec || 1);
    const xOf = (idx: number) =>
      points.length === 1
        ? padL + innerW / 2
        : padL + (points[idx].tOffsetSec / maxOffset) * innerW;
    const yOf = (val: number) => padT + innerH - ((val - yMin) / ySpan) * innerH;

    const linePts = points.map((p, i) => ({ x: xOf(i), y: yOf(p.bpm), point: p }));
    const linePath = linePts
      .map((pt, i) => `${i === 0 ? "M" : "L"}${pt.x.toFixed(1)},${pt.y.toFixed(1)}`)
      .join(" ");

    const areaPath =
      linePts.length > 1
        ? `${linePath} L${linePts[linePts.length - 1].x.toFixed(1)},${(padT + innerH).toFixed(1)} L${linePts[0].x.toFixed(1)},${(padT + innerH).toFixed(1)} Z`
        : "";

    const hasSpread = points.some((p) => p.max > p.min);
    let bandPath = "";
    if (hasSpread && linePts.length > 1) {
      const upper = linePts
        .map((pt, i) => `${i === 0 ? "M" : "L"}${pt.x.toFixed(1)},${yOf(pt.point.max).toFixed(1)}`)
        .join(" ");
      const lower = [...linePts]
        .reverse()
        .map((pt) => `L${pt.x.toFixed(1)},${yOf(pt.point.min).toFixed(1)}`)
        .join(" ");
      bandPath = `${upper} ${lower} Z`;
    }

    const yTicks = [yMin, Math.round((yMin + yMax) / 2), yMax].map((v) => ({
      val: v,
      y: yOf(v),
    }));

    const midPoint = points[Math.floor(points.length / 2)];
    const xTicks = [
      { x: padL, label: fmtClock(data?.window?.start || points[0].ts) },
      ...(points.length >= 3
        ? [{ x: xOf(Math.floor(points.length / 2)), label: fmtClock(midPoint.ts) }]
        : []),
      { x: padL + innerW, label: fmtClock(data?.window?.end || points[points.length - 1].ts) },
    ];

    return {
      W,
      H,
      padL,
      padR,
      padT,
      padB,
      innerW,
      innerH,
      yMin,
      yMax,
      linePts,
      linePath,
      areaPath,
      bandPath,
      yTicks,
      xTicks,
    };
  }, [points, data?.window?.start, data?.window?.end, data?.window?.durationSec]);

  if (!data || (!data.available && data.reason !== "upstream_unavailable")) {
    return null;
  }

  const handlePointer = (clientX: number) => {
    if (!svgRef.current || !chart || !chart.linePts.length) return;
    const rect = svgRef.current.getBoundingClientRect();
    if (rect.width <= 0) return;
    const svgX = ((clientX - rect.left) / rect.width) * chart.W;
    let bestIdx = 0;
    let bestDist = Infinity;
    for (let i = 0; i < chart.linePts.length; i++) {
      const d = Math.abs(chart.linePts[i].x - svgX);
      if (d < bestDist) {
        bestDist = d;
        bestIdx = i;
      }
    }
    setHoverIdx(bestIdx);
  };

  const activePt = hoverIdx != null && chart ? chart.linePts[hoverIdx] : null;
  const totalZoneSec = zones.reduce((s, z) => s + z.seconds, 0);
  const gradId = `gh-hr-grad-${trainingId}`;
  const matchedCalories = data.matchedExercises?.reduce((s, e) => s + (e.caloriesKcal ?? 0), 0) ?? 0;
  const matchedAzm = data.matchedExercises?.reduce((s, e) => s + (e.azm ?? 0), 0) ?? 0;
  const hasMatchedCal = Boolean(data.matchedExercises?.some((e) => e.caloriesKcal != null));
  const hasMatchedAzm = Boolean(data.matchedExercises?.some((e) => e.azm != null));

  return (
    <div className="gh-card" style={{ opacity: loading ? 0.72 : 1 }}>
      <div className="gh-head">
        <div>
          <div className="gh-title-row">
            <span className="gh-dot" />
            <span className="gh-title">训练心率 · Fitbit Air</span>
            {data.dataSource && data.dataSource !== "none" && (
              <span className="gh-badge">
                {data.dataSource === "r2_raw" ? "高精度原始流" : "分钟级"}
              </span>
            )}
            {data.window_calibrated ? (
              <span className="gh-badge">已对齐手环运动窗口</span>
            ) : data.window_estimated ? (
              <span className="gh-badge gh-badge-muted">估算 60m 窗口</span>
            ) : null}
            {summary?.zoneMethod === "karvonen" && summary.restingHrRef != null && (
              <span className="gh-badge gh-badge-muted num">
                储备心率法 HRR% · RHR {Math.round(summary.restingHrRef)}
              </span>
            )}
          </div>
          {data.window && (
            <div className="gh-sub num">
              {fmtClock(data.window.start)} – {fmtClock(data.window.end)}
              {summary && summary.sampleCount > 0 ? ` · 覆盖率 ${Math.round(summary.coverageRatio * 100)}%` : ""}
            </div>
          )}
          {syncMsg && (
            <div style={{ fontSize: 11.5, color: "var(--accent, #CDFF57)", marginTop: 4 }}>
              {syncMsg}
            </div>
          )}
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <button
            type="button"
            className="gh-seg-btn"
            style={{
              border: "1px solid rgba(255, 255, 255, 0.12)",
              background: "var(--surface-2, #1A1B22)",
              padding: "5px 10px",
              color: syncing ? "var(--text-3, #7D8392)" : "var(--text-1, #F3F4F6)",
            }}
            onClick={handleSyncLatestHr}
            disabled={syncing}
            title="从 Fitbit Cloud / Google Health 实时同步最新心率"
          >
            {syncing ? "同步中..." : "↻ 同步心率"}
          </button>

          <div className="gh-seg" role="group" aria-label="心率采样粒度">
            {(["15s", "60s"] as const).map((res) => (
              <button
                key={res}
                type="button"
                className={`gh-seg-btn ${resolution === res ? "is-active" : ""}`}
                onClick={() => setResolution(res)}
              >
                {res}
              </button>
            ))}
          </div>
        </div>
      </div>

      {!summary || summary.sampleCount === 0 ? (
        <div className="gh-empty" style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
          <div>
            <div>
              {data.reason === "upstream_unavailable"
                ? "心率服务暂时不可用，请稍后重试。"
                : "该训练时段暂无匹配的 Fitbit 心率采样（可能当时未佩戴手表或云端尚未同步）。"}
            </div>
            <div style={{ fontSize: 11.5, marginTop: 4, opacity: 0.85 }}>
              提示：训练结束后请打开手机 Fitbit App 下拉同步一次，再点击右侧按钮立即拉取。
            </div>
          </div>
          <button
            type="button"
            onClick={handleSyncLatestHr}
            disabled={syncing}
            style={{
              appearance: "none",
              border: "1px solid rgba(205, 255, 87, 0.35)",
              background: "rgba(205, 255, 87, 0.12)",
              color: "var(--accent, #CDFF57)",
              borderRadius: 9,
              padding: "7px 12px",
              fontSize: 12,
              fontWeight: 600,
              cursor: syncing ? "wait" : "pointer",
              whiteSpace: "nowrap",
            }}
          >
            {syncing ? "正在同步..." : "🔄 同步最新心率"}
          </button>
        </div>
      ) : (
        <>
          <div className="gh-kpis num">
            <div className="gh-kpi">
              <div className="gh-kpi-label">平均心率</div>
              <div className="gh-kpi-val">
                {summary.avgBpm != null ? Math.round(summary.avgBpm) : "—"}
                <span className="gh-kpi-unit">bpm</span>
              </div>
            </div>
            <div className="gh-kpi">
              <div className="gh-kpi-label">峰值心率</div>
              <div className="gh-kpi-val accent">
                {summary.maxBpm != null ? Math.round(summary.maxBpm) : "—"}
                <span className="gh-kpi-unit">bpm</span>
              </div>
              {summary.p95Bpm != null && (
                <div className="gh-kpi-sub">P95 {Math.round(summary.p95Bpm)}</div>
              )}
            </div>
            <div className="gh-kpi">
              <div className="gh-kpi-label">最低心率</div>
              <div className="gh-kpi-val">
                {summary.minBpm != null ? Math.round(summary.minBpm) : "—"}
                <span className="gh-kpi-unit">bpm</span>
              </div>
            </div>
            <div className="gh-kpi">
              <div className="gh-kpi-label">采样 / 覆盖</div>
              <div className="gh-kpi-val">
                {Math.round(summary.coverageRatio * 100)}
                <span className="gh-kpi-unit">%</span>
              </div>
              <div className="gh-kpi-sub">{summary.sampleCount} 点</div>
            </div>
          </div>

          {chart && (
            <div className="gh-chart-wrap">
              {activePt && (
                <div
                  className="gh-tooltip num"
                  style={{
                    left: `${Math.min(82, Math.max(18, (activePt.x / chart.W) * 100))}%`,
                  }}
                >
                  <div className="gh-tooltip-time">
                    {fmtClockSec(activePt.point.ts)} ({fmtOffset(activePt.point.tOffsetSec)})
                  </div>
                  <div className="gh-tooltip-val">
                    <b>{Math.round(activePt.point.bpm)}</b> bpm
                    {activePt.point.max > activePt.point.min && (
                      <span className="gh-tooltip-range">
                        {" "}
                        ({Math.round(activePt.point.min)}–{Math.round(activePt.point.max)})
                      </span>
                    )}
                  </div>
                </div>
              )}

              <svg
                ref={svgRef}
                className="gh-svg"
                viewBox={`0 0 ${chart.W} ${chart.H}`}
                onMouseMove={(e) => handlePointer(e.clientX)}
                onMouseLeave={() => setHoverIdx(null)}
                onTouchMove={(e) => {
                  if (e.touches[0]) handlePointer(e.touches[0].clientX);
                }}
              >
                <defs>
                  <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="var(--accent, #CDFF57)" stopOpacity="0.28" />
                    <stop offset="100%" stopColor="var(--accent, #CDFF57)" stopOpacity="0.02" />
                  </linearGradient>
                </defs>

                {chart.yTicks.map((tk) => (
                  <g key={tk.val}>
                    <line
                      x1={chart.padL}
                      x2={chart.W - chart.padR}
                      y1={tk.y}
                      y2={tk.y}
                      stroke="rgba(255,255,255,0.08)"
                      strokeDasharray="3 3"
                    />
                    <text
                      x={chart.padL - 6}
                      y={tk.y + 3.5}
                      textAnchor="end"
                      fill="var(--text-3, #7D8392)"
                      fontSize="10"
                      className="num"
                    >
                      {tk.val}
                    </text>
                  </g>
                ))}

                {chart.areaPath && <path d={chart.areaPath} fill={`url(#${gradId})`} />}
                {chart.bandPath && (
                  <path d={chart.bandPath} fill="rgba(205, 255, 87, 0.14)" stroke="none" />
                )}

                {chart.linePts.length > 1 ? (
                  <path
                    d={chart.linePath}
                    fill="none"
                    stroke="var(--accent, #CDFF57)"
                    strokeWidth="2.2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                ) : (
                  <circle
                    cx={chart.linePts[0].x}
                    cy={chart.linePts[0].y}
                    r="4"
                    fill="var(--accent, #CDFF57)"
                  />
                )}

                {chart.xTicks.map((xt, i) => (
                  <text
                    key={`${xt.label}-${i}`}
                    x={xt.x}
                    y={chart.H - 6}
                    textAnchor={
                      i === 0 ? "start" : i === chart.xTicks.length - 1 ? "end" : "middle"
                    }
                    fill="var(--text-3, #7D8392)"
                    fontSize="10"
                    className="num"
                  >
                    {xt.label}
                  </text>
                ))}

                {activePt && (
                  <g>
                    <line
                      x1={activePt.x}
                      x2={activePt.x}
                      y1={chart.padT}
                      y2={chart.padT + chart.innerH}
                      stroke="rgba(255,255,255,0.28)"
                      strokeWidth="1"
                      strokeDasharray="2 2"
                    />
                    <circle
                      cx={activePt.x}
                      cy={activePt.y}
                      r="5"
                      fill="var(--accent, #CDFF57)"
                      stroke="var(--bg, #0A0A0C)"
                      strokeWidth="2"
                    />
                  </g>
                )}
              </svg>
            </div>
          )}

          {zones.length > 0 && (
            <div className="gh-zones">
              <div className="gh-zone-bar" aria-label="心率五区间分布">
                {zones.map((z) => {
                  const pct = totalZoneSec > 0 ? (z.seconds / totalZoneSec) * 100 : z.pct;
                  if (pct <= 0) return null;
                  return (
                    <div
                      key={z.zone}
                      className="gh-zone-seg"
                      style={{
                        width: `${pct}%`,
                        backgroundColor: ZONE_COLORS[z.zone] || "var(--accent)",
                      }}
                      title={`${z.zone} ${z.label}: ${fmtDurationSec(z.seconds)} (${pct.toFixed(1)}%)`}
                    />
                  );
                })}
              </div>
              <div className="gh-zone-legend num">
                {zones.map((z) => (
                  <div key={z.zone} className="gh-zone-item">
                    <span
                      className="gh-zone-swatch"
                      style={{ backgroundColor: ZONE_COLORS[z.zone] || "var(--accent)" }}
                    />
                    <span className="gh-zone-name">
                      {z.zone} {z.label}
                    </span>
                    <span className="gh-zone-range">
                      {z.minBpm}–{z.maxBpm}
                    </span>
                    <span className="gh-zone-stat">
                      {fmtDurationSec(z.seconds)} · {Math.round(z.pct)}%
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {data.matchedExercises && data.matchedExercises.length > 0 && (
            <div className="gh-matched num">
              <span>
                匹配 Fitbit 运动：
                {data.matchedExercises
                  .map((e) => e.displayName || e.exerciseType || "Workout")
                  .join("、")}
              </span>
              {(hasMatchedCal || hasMatchedAzm) && (
                <span>
                  {hasMatchedCal ? `${Math.round(matchedCalories)} kcal` : ""}
                  {hasMatchedCal && hasMatchedAzm ? " · " : ""}
                  {hasMatchedAzm ? `AZM ${Math.round(matchedAzm)}m` : ""}
                </span>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}
