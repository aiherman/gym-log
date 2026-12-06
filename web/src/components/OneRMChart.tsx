import { useEffect, useState } from "react";
import { cachedApi, getCached } from "../cache";

export interface OneRMMotion {
  motion_id: number;
  motion_name: string;
  days: number;
  peak_kg: number;
  last_date: string;
}

interface PRPoint {
  date: string;
  max_load_kg: number;
  reps: number;
  e1rm_kg: number;
  best_set_kg: number;
  best_set_reps: number;
}

export function OneRMChart({
  selectedMotionId,
  onSelectMotion,
  initialMotions,
  disableAutoFetchMotions,
}: {
  selectedMotionId?: number | null;
  onSelectMotion?: (id: number) => void;
  initialMotions?: OneRMMotion[];
  disableAutoFetchMotions?: boolean;
}) {
  const [motions, setMotions] = useState<OneRMMotion[]>(() => {
    if (initialMotions !== undefined) return initialMotions;
    return getCached<{ items: OneRMMotion[] }>("/api/stats/1rm-motions")?.items || [];
  });
  const [activeId, setActiveId] = useState<number | null>(
    () => selectedMotionId ?? initialMotions?.[0]?.motion_id ?? null,
  );
  const [series, setSeries] = useState<PRPoint[]>([]);
  const [loading, setLoading] = useState(false);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  useEffect(() => {
    if (initialMotions !== undefined) {
      setMotions(initialMotions);
      if (initialMotions.length > 0) {
        setActiveId((prev) => {
          if (selectedMotionId && initialMotions.some((m) => m.motion_id === selectedMotionId)) {
            return selectedMotionId;
          }
          if (prev && initialMotions.some((m) => m.motion_id === prev)) {
            return prev;
          }
          return initialMotions[0].motion_id;
        });
      }
      return;
    }
    if (disableAutoFetchMotions) return;

    let cancelled = false;
    cachedApi<{ items: OneRMMotion[] }>("/api/stats/1rm-motions", { ttlMs: 60_000 })
      .then((d) => {
        if (cancelled) return;
        const list = d.items || [];
        setMotions(list);
        if (list.length > 0) {
          setActiveId((prev) => prev ?? list[0].motion_id);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [initialMotions, disableAutoFetchMotions, selectedMotionId]);

  useEffect(() => {
    if (selectedMotionId && selectedMotionId !== activeId) {
      setActiveId(selectedMotionId);
    }
  }, [selectedMotionId, activeId]);

  useEffect(() => {
    if (!activeId) return;
    let cancelled = false;
    const url = `/api/stats/pr/${activeId}`;
    const hit = getCached<{ motion_id: number; series: PRPoint[] }>(url);
    if (hit) {
      setSeries(hit.series || []);
      setLoading(false);
    } else {
      setLoading(true);
    }
    setHoverIdx(null);
    cachedApi<{ motion_id: number; series: PRPoint[] }>(url, { ttlMs: 60_000 })
      .then((d) => {
        if (!cancelled) setSeries(d.series || []);
      })
      .catch(() => {
        if (!cancelled && !hit) setSeries([]);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [activeId]);

  if (motions.length === 0) return null;

  const pickMotion = (id: number) => {
    setActiveId(id);
    onSelectMotion?.(id);
  };

  const latest = series[series.length - 1];
  const first = series[0];
  const best1RM = series.reduce((m, p) => Math.max(m, p.e1rm_kg || p.max_load_kg), 0);
  const bestLoad = series.reduce((m, p) => Math.max(m, p.max_load_kg), 0);
  const delta1RM = first && latest ? Math.round(((latest.e1rm_kg || latest.max_load_kg) - (first.e1rm_kg || first.max_load_kg)) * 10) / 10 : 0;

  // SVG 坐标系
  const W = 340, H = 160;
  const padL = 34, padR = 12, padT = 14, padB = 24;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const allVals = series.flatMap((p) => [p.e1rm_kg || p.max_load_kg, p.max_load_kg]);
  const rawMin = allVals.length ? Math.min(...allVals) : 0;
  const rawMax = allVals.length ? Math.max(...allVals) : 100;
  const minV = Math.max(0, Math.floor((rawMin - (rawMax - rawMin) * 0.15) / 5) * 5);
  const maxV = Math.max(minV + 5, Math.ceil((rawMax + (rawMax - rawMin) * 0.15) / 5) * 5);

  const xOf = (i: number) =>
    series.length <= 1 ? padL + plotW / 2 : padL + (i / (series.length - 1)) * plotW;
  const yOf = (v: number) => padT + plotH - ((v - minV) / (maxV - minV)) * plotH;

  const e1rmPoints = series.map((p, i) => [xOf(i), yOf(p.e1rm_kg || p.max_load_kg)] as const);
  const loadPoints = series.map((p, i) => [xOf(i), yOf(p.max_load_kg)] as const);

  const e1rmLine = e1rmPoints.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
  const loadLine = loadPoints.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
  const areaPath = e1rmPoints.length
    ? `M ${e1rmPoints[0][0].toFixed(1)},${(padT + plotH).toFixed(1)} ` +
      e1rmPoints.map(([x, y]) => `L ${x.toFixed(1)},${y.toFixed(1)}`).join(" ") +
      ` L ${e1rmPoints[e1rmPoints.length - 1][0].toFixed(1)},${(padT + plotH).toFixed(1)} Z`
    : "";

  const activePoint = hoverIdx !== null ? series[hoverIdx] : latest;

  return (
    <div className="rm-card">
      <div className="rm-picker">
        <select
          className="rm-select"
          value={activeId ?? ""}
          onChange={(e) => pickMotion(Number(e.target.value))}
          aria-label="选择动作查看 1RM 曲线"
        >
          {motions.map((m) => (
            <option key={m.motion_id} value={m.motion_id}>
              {m.motion_name}（{m.days}次 · 峰值 {m.peak_kg}kg）
            </option>
          ))}
        </select>
      </div>

      {loading ? (
        <div className="loading" style={{ padding: 24 }}>加载曲线中…</div>
      ) : series.length < 2 ? (
        <div className="empty" style={{ padding: 20 }}>
          <div style={{ fontSize: 12, color: "var(--text-3)" }}>该动作记录不足 2 次，暂无法绘制趋势曲线</div>
        </div>
      ) : (
        <>
          <div className="rm-kpis num">
            <div>
              <div className="rm-kpi-l">最佳估算 1RM</div>
              <div className="rm-kpi-v">{best1RM}<em>kg</em></div>
            </div>
            <div>
              <div className="rm-kpi-l">最大实际负重</div>
              <div className="rm-kpi-v">{bestLoad}<em>kg</em></div>
            </div>
            <div>
              <div className="rm-kpi-l">区间变化</div>
              <div className={`rm-kpi-v ${delta1RM >= 0 ? "up" : "down"}`}>
                {delta1RM >= 0 ? "+" : ""}{delta1RM}<em>kg</em>
              </div>
            </div>
          </div>

          <svg viewBox={`0 0 ${W} ${H}`} className="rm-svg" role="img" aria-label="1RM 趋势曲线">
            <defs>
              <linearGradient id="rmAreaGrad" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="var(--accent)" stopOpacity="0.28" />
                <stop offset="100%" stopColor="var(--accent)" stopOpacity="0.02" />
              </linearGradient>
            </defs>

            {/* 水平网格线与 Y 轴刻度 */}
            {[0, 0.5, 1].map((t) => {
              const v = Math.round(minV + (maxV - minV) * t);
              const y = yOf(v);
              return (
                <g key={t}>
                  <line x1={padL} y1={y} x2={W - padR} y2={y} stroke="rgba(255,255,255,0.08)" strokeDasharray="3 3" />
                  <text x={padL - 6} y={y + 3} textAnchor="end" fontSize="9" fill="var(--text-3)">
                    {v}
                  </text>
                </g>
              );
            })}

            {/* 面积渐变 */}
            {areaPath && <path d={areaPath} fill="url(#rmAreaGrad)" />}

            {/* 实际最大负重虚线 */}
            <polyline fill="none" stroke="rgba(255,255,255,0.35)" strokeWidth="1.4" strokeDasharray="4 3" points={loadLine} />

            {/* 估算 1RM 实线 */}
            <polyline fill="none" stroke="var(--accent)" strokeWidth="2.2" strokeLinejoin="round" strokeLinecap="round" points={e1rmLine} />

            {/* 数据点 */}
            {e1rmPoints.map(([x, y], i) => {
              const isAct = (hoverIdx ?? series.length - 1) === i;
              return (
                <g key={series[i].date} style={{ cursor: "pointer" }} onClick={() => setHoverIdx(i)} onMouseEnter={() => setHoverIdx(i)}>
                  <circle cx={x} cy={y} r={isAct ? 4.5 : 2.6} fill={isAct ? "#fff" : "var(--accent)"} stroke="var(--accent)" strokeWidth={isAct ? 2 : 0} />
                  <circle cx={x} cy={y} r="10" fill="transparent" />
                </g>
              );
            })}

            {/* X 轴首尾日期 */}
            <text x={padL} y={H - 5} textAnchor="start" fontSize="9" fill="var(--text-3)">
              {first.date.slice(2)}
            </text>
            <text x={W - padR} y={H - 5} textAnchor="end" fontSize="9" fill="var(--text-3)">
              {latest.date.slice(2)}
            </text>
          </svg>

          {activePoint && (
            <div className="rm-footer num">
              <span>{activePoint.date}</span>
              <span>最佳组 <b>{activePoint.best_set_kg || activePoint.max_load_kg}kg × {activePoint.best_set_reps || activePoint.reps}</b></span>
              <span>估算 1RM <b style={{ color: "var(--accent)" }}>{activePoint.e1rm_kg || activePoint.max_load_kg}kg</b></span>
            </div>
          )}
        </>
      )}
    </div>
  );
}
