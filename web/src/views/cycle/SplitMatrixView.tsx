import { useMemo, useState } from "react";
import { Icon } from "../../components/Icon";
import {
  VOLUME_POOL_MUSCLES,
  type CycleDay,
  type CycleMusclePoolPlan,
  type CycleValidationReport,
  type PlanItem,
  type RecoveryCostTier,
  type TrainingCycle,
} from "../../types";

const LENGTH_LABEL: Record<string, string> = {
  lengthened: "拉长位",
  mid: "中间位",
  shortened: "缩短位",
  mixed: "复合位",
};

const RESIST_LABEL: Record<string, string> = {
  descending: "下降阻力",
  constant: "恒定阻力",
  ascending: "上升阻力",
  nonlinear: "非线性",
};

function isWorkingItem(item: PlanItem, moduleName?: string): boolean {
  if (item.set_type === "warmup" || item.set_type === "other") return false;
  if (item.set_type === "working" || item.set_type === "dropset" || item.set_type === "superset") return true;
  const mod = (moduleName || "").trim();
  if (/(热身|准备|激活|恢复|拉伸|放松)/.test(mod)) return false;
  return true;
}

function resolveMusclePool(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const s = raw.trim();
  if ((VOLUME_POOL_MUSCLES as readonly string[]).includes(s)) return s;
  if (/胸/.test(s)) return "胸肌";
  if (/前束/.test(s)) return "三角肌前束";
  if (/中束/.test(s)) return "三角肌中束";
  if (/后束/.test(s)) return "三角肌后束";
  if (/三头/.test(s)) return "肱三头肌";
  if (/二头/.test(s)) return "肱二头肌";
  if (/背阔|大圆/.test(s)) return "背阔肌";
  if (/上背|菱形|斜方/.test(s)) return "上背肌群";
  if (/竖脊|下背/.test(s)) return "竖脊肌";
  if (/股四/.test(s)) return "股四头肌";
  if (/腘绳|股二/.test(s)) return "腘绳肌";
  if (/臀中|臀小/.test(s)) return "臀中小肌";
  if (/臀/.test(s)) return "臀大肌";
  if (/内收/.test(s)) return "大腿内收肌";
  if (/小腿|腓肠|比目鱼/.test(s)) return "小腿";
  if (/腹|核心/.test(s)) return "腹肌";
  return null;
}

function getItemTargetMuscle(item: PlanItem): string | null {
  const fromTarget = resolveMusclePool(item.target_muscle);
  if (fromTarget) return fromTarget;
  for (const m of item.primary_muscles || []) {
    const resolved = resolveMusclePool(m);
    if (resolved) return resolved;
  }
  return null;
}

interface MatrixExerciseRef {
  dayIndex: number;
  dayTitle: string;
  name: string;
  muscle: string;
  sets: number;
  repsRange?: [number, number] | string | null;
  rir?: string | number | null;
  lengthBias?: string | null;
  resistanceProfile?: string | null;
  recoveryCost: RecoveryCostTier;
}

function extractPools(cycle: TrainingCycle): Map<string, CycleMusclePoolPlan> {
  const map = new Map<string, CycleMusclePoolPlan>();
  const list: CycleMusclePoolPlan[] = Array.isArray(cycle.muscle_pools)
    ? cycle.muscle_pools
    : Array.isArray(cycle.matrix)
      ? cycle.matrix
      : Array.isArray((cycle.matrix as any)?.muscle_pools)
        ? (cycle.matrix as any).muscle_pools
        : [];
  for (const p of list) {
    const m = resolveMusclePool(p.muscle) || p.muscle;
    if (m) map.set(m, { ...p, muscle: m });
  }
  return map;
}

export function SplitMatrixView({
  cycle,
  onSelectDay,
  onRevalidate,
  revalidating = false,
}: {
  cycle: TrainingCycle;
  onSelectDay?: (dayIndex: number) => void;
  onRevalidate?: () => void;
  revalidating?: boolean;
}) {
  const [showAllMuscles, setShowAllMuscles] = useState(true);
  const [selectedCell, setSelectedCell] = useState<{ muscle: string; dayIndex?: number } | null>(null);

  const days: CycleDay[] = useMemo(
    () => [...(cycle.days || [])].sort((a, b) => a.day_index - b.day_index),
    [cycle.days],
  );

  const computed = useMemo(() => {
    const poolMap = extractPools(cycle);
    const byMuscleDay: Record<string, Record<number, number>> = {};
    const cellExercises: Record<string, MatrixExerciseRef[]> = {};
    const allWorkingExercises: MatrixExerciseRef[] = [];
    const dayWorkingTotals: Record<number, number> = {};
    const dayWarmupTotals: Record<number, number> = {};

    for (const m of VOLUME_POOL_MUSCLES) {
      byMuscleDay[m] = {};
    }

    for (const d of days) {
      let dayWork = 0;
      let dayWarm = 0;
      for (const mod of d.modules || []) {
        for (const item of mod.items || []) {
          const sets = Math.max(0, Number(item.sets) || 0);
          if (!isWorkingItem(item, mod.name)) {
            dayWarm += sets;
            continue;
          }
          dayWork += sets;
          const m = getItemTargetMuscle(item);
          const tier = (item.recovery_cost || item.recovery_cost_tier || "medium") as RecoveryCostTier;
          const ref: MatrixExerciseRef = {
            dayIndex: d.day_index,
            dayTitle: d.title,
            name: item.name,
            muscle: m || item.target_muscle || "其他",
            sets,
            repsRange: item.reps_range,
            rir: item.rir ?? item.target_rir,
            lengthBias: item.muscle_length_bias,
            resistanceProfile: item.resistance_profile,
            recoveryCost: tier === "low" || tier === "high" ? tier : "medium",
          };
          allWorkingExercises.push(ref);
          if (m && byMuscleDay[m]) {
            byMuscleDay[m][d.day_index] = (byMuscleDay[m][d.day_index] || 0) + sets;
            const key = `${m}__${d.day_index}`;
            if (!cellExercises[key]) cellExercises[key] = [];
            cellExercises[key].push(ref);
          }
        }
      }
      dayWorkingTotals[d.day_index] = dayWork > 0 ? dayWork : Number(d.working_sets) || 0;
      dayWarmupTotals[d.day_index] = dayWarm;
    }

    // Fallback to cycle.matrix.by_muscle when day modules are empty
    const matrixByMuscle = (cycle.matrix as any)?.by_muscle as Record<string, Record<string, number>> | undefined;
    if (matrixByMuscle && allWorkingExercises.length === 0) {
      for (const [mRaw, perDay] of Object.entries(matrixByMuscle)) {
        const m = resolveMusclePool(mRaw);
        if (!m) continue;
        for (const [dayKey, val] of Object.entries(perDay || {})) {
          const idx = Number(String(dayKey).replace(/^D/i, ""));
          if (Number.isFinite(idx) && Number(val) > 0) {
            byMuscleDay[m][idx] = Number(val);
          }
        }
      }
    }

    const muscleRows = VOLUME_POOL_MUSCLES.map((muscle) => {
      const planPool = poolMap.get(muscle);
      const dayCounts = byMuscleDay[muscle] || {};
      const directSum = Object.values(dayCounts).reduce((a, b) => a + b, 0);
      const weeklyDirect = directSum > 0 ? directSum : Number(planPool?.weekly_direct_sets) || 0;
      const freqFromDays = Object.values(dayCounts).filter((n) => n > 0).length;
      const freq = freqFromDays > 0 ? freqFromDays : Number(planPool?.suggested_freq) || 0;

      // Use backend-computed weekly_indirect_sets directly when present; only fall back if omitted
      let indirect =
        planPool?.weekly_indirect_sets !== undefined
          ? Number(planPool.weekly_indirect_sets) || 0
          : 0;
      if (planPool?.weekly_indirect_sets === undefined) {
        if (planPool?.indirect_sources?.length) {
          indirect = Math.round(planPool.indirect_sources.length * 1.5 * 10) / 10;
        } else if (muscle === "三角肌前束" || muscle === "肱三头肌") {
          indirect =
            Math.round(
              (byMuscleDay["胸肌"] ? Object.values(byMuscleDay["胸肌"]).reduce((a, b) => a + b, 0) : 0) * 0.5 * 10,
            ) / 10;
        } else if (muscle === "肱二头肌") {
          indirect =
            Math.round(
              ((byMuscleDay["背阔肌"] ? Object.values(byMuscleDay["背阔肌"]).reduce((a, b) => a + b, 0) : 0) +
                (byMuscleDay["上背肌群"] ? Object.values(byMuscleDay["上背肌群"]).reduce((a, b) => a + b, 0) : 0)) *
                0.5 *
                10,
            ) / 10;
        }
      }

      return {
        muscle,
        priority: planPool?.priority ?? null,
        dayCounts,
        weeklyDirect,
        targetWeeklySets:
          planPool?.weekly_direct_sets !== undefined ? Number(planPool.weekly_direct_sets) : null,
        weeklyIndirect: indirect,
        freq,
        exploreRange: planPool?.explore_range ?? null,
        rationale: planPool?.rationale ?? null,
      };
    });

    const totalUniqueWeeklySets = Object.values(dayWorkingTotals).reduce((a, b) => a + b, 0);

    const byCost: Record<RecoveryCostTier, MatrixExerciseRef[]> = {
      low: [],
      medium: [],
      high: [],
    };
    for (const ex of allWorkingExercises) {
      byCost[ex.recoveryCost].push(ex);
    }

    return {
      muscleRows,
      dayWorkingTotals,
      dayWarmupTotals,
      totalUniqueWeeklySets,
      cellExercises,
      byCost,
    };
  }, [cycle, days]);

  const visibleRows = useMemo(
    () =>
      showAllMuscles
        ? computed.muscleRows
        : computed.muscleRows.filter((r) => r.weeklyDirect > 0 || r.weeklyIndirect > 0 || (r.exploreRange?.[1] || 0) > 0),
    [computed.muscleRows, showAllMuscles],
  );

  const maxBarScale = useMemo(() => {
    let max = 16;
    for (const r of computed.muscleRows) {
      const total = r.weeklyDirect + r.weeklyIndirect;
      const hi = r.exploreRange?.[1] || 0;
      max = Math.max(max, total, hi);
    }
    return Math.ceil(max / 2) * 2;
  }, [computed.muscleRows]);

  const selectedExercises = useMemo(() => {
    if (!selectedCell) return [];
    if (selectedCell.dayIndex != null) {
      return computed.cellExercises[`${selectedCell.muscle}__${selectedCell.dayIndex}`] || [];
    }
    const list: MatrixExerciseRef[] = [];
    for (const d of days) {
      const found = computed.cellExercises[`${selectedCell.muscle}__${d.day_index}`];
      if (found) list.push(...found);
    }
    return list;
  }, [selectedCell, computed.cellExercises, days]);

  // Daily bar chart SVG geometry
  const dailyChart = useMemo(() => {
    const W = 560;
    const H = 190;
    const padL = 32;
    const padR = 14;
    const padT = 20;
    const padB = 34;
    const innerW = W - padL - padR;
    const innerH = H - padT - padB;
    const maxSets = Math.max(22, 0, ...days.map((d) => computed.dayWorkingTotals[d.day_index] || 0));
    const yScale = (v: number) => padT + innerH - (v / maxSets) * innerH;
    const colW = days.length > 0 ? innerW / days.length : innerW;
    return { W, H, padL, padR, padT, padB, innerW, innerH, maxSets, yScale, colW };
  }, [days, computed.dayWorkingTotals]);

  const validation: CycleValidationReport | null = cycle.validation || null;

  return (
    <div style={{ marginTop: 18 }}>
      {/* 1. 16-Muscle Weekly Volume Stacked Bar Chart */}
      <div className="vol-chart-box">
        <div className="vol-head">
          <div>
            <div className="vol-title" style={{ fontSize: 15 }}>16 肌群周容量分布</div>
            <div className="vol-sub">
              深荧光绿=直接正式组 · 蓝=0.5×间接刺激 · 虚线框=个人试运行目标区间
            </div>
          </div>
          <button
            type="button"
            className="vol-btn sm"
            onClick={() => setShowAllMuscles((v) => !v)}
          >
            {showAllMuscles ? "仅看有安排" : "显示全部 16 肌群"}
          </button>
        </div>

        <div className="vol-legend">
          <span className="vol-legend-item"><i className="vol-dot direct" />直接组</span>
          <span className="vol-legend-item"><i className="vol-dot indirect" />0.5× 间接组</span>
          <span className="vol-legend-item"><i className="vol-dot target" />试运行区间</span>
          <span className="vol-legend-item"><i className="vol-dot warn" />超出目标上限</span>
        </div>

        <div>
          {visibleRows.map((row) => {
            const directPct = Math.min(100, (row.weeklyDirect / maxBarScale) * 100);
            const indirectPct = Math.min(100 - directPct, (row.weeklyIndirect / maxBarScale) * 100);
            const overCap = row.exploreRange && row.exploreRange[1] > 0 && row.weeklyDirect > row.exploreRange[1];
            const bandLeft = row.exploreRange ? Math.min(100, (row.exploreRange[0] / maxBarScale) * 100) : null;
            const bandWidth = row.exploreRange
              ? Math.max(2, ((row.exploreRange[1] - row.exploreRange[0]) / maxBarScale) * 100)
              : null;

            return (
              <div
                key={row.muscle}
                className="vol-mbar-row"
                onClick={() => setSelectedCell({ muscle: row.muscle })}
                title={`${row.muscle}：直接 ${row.weeklyDirect} 组 + 间接 ${row.weeklyIndirect} 组`}
              >
                <span className="vol-mbar-name">
                  {row.priority === 1 && <span style={{ color: "var(--accent)", marginRight: 3 }}>●</span>}
                  {row.muscle}
                </span>
                <div className="vol-mbar-track">
                  <div className="vol-mbar-inner">
                    {row.weeklyDirect > 0 && (
                      <div
                        className={`vol-mbar-direct ${overCap ? "over" : ""}`}
                        style={{ width: `${directPct}%` }}
                      />
                    )}
                    {row.weeklyIndirect > 0 && (
                      <div className="vol-mbar-indirect" style={{ width: `${indirectPct}%` }} />
                    )}
                  </div>
                  {bandLeft != null && bandWidth != null && row.exploreRange && row.exploreRange[1] > 0 && (
                    <div
                      className="vol-mbar-target-band"
                      style={{ left: `${bandLeft}%`, width: `${Math.min(100 - bandLeft, bandWidth)}%` }}
                    />
                  )}
                </div>
                <span className="vol-mbar-val num">
                  <b style={{ color: overCap ? "var(--warn)" : "var(--text)" }}>{row.weeklyDirect}</b>
                  {row.weeklyIndirect > 0 && (
                    <span style={{ color: "var(--indirect)", fontSize: 10.5 }}>+{row.weeklyIndirect}</span>
                  )}
                </span>
              </div>
            );
          })}
        </div>
      </div>

      {/* 2. Daily Working-Set Distribution SVG Bar Chart (D1-Dn) */}
      {days.length > 0 && (
        <div className="vol-chart-box">
          <div className="vol-head" style={{ marginBottom: 8 }}>
            <div>
              <div className="vol-title" style={{ fontSize: 15 }}>每日正式工作组分布 (D1–D{days.length})</div>
              <div className="vol-sub">
                仅统计正式工作组（已剥离热身）· 橙色虚线带标示 16–18 组边际收益递减参考区
              </div>
            </div>
            <span className="vol-badge num">
              周唯一总组 {computed.totalUniqueWeeklySets || cycle.target_weekly_sets || 0}
            </span>
          </div>

          <svg
            viewBox={`0 0 ${dailyChart.W} ${dailyChart.H}`}
            style={{ width: "100%", height: "auto", display: "block" }}
            role="img"
            aria-label="每日正式工作组柱状图"
          >
            {/* Gridlines */}
            {[0, 6, 12, 18].map((tick) => {
              const y = dailyChart.yScale(tick);
              return (
                <g key={tick}>
                  <line
                    x1={dailyChart.padL}
                    x2={dailyChart.W - dailyChart.padR}
                    y1={y}
                    y2={y}
                    stroke="rgba(255,255,255,0.06)"
                    strokeWidth="1"
                  />
                  <text
                    x={dailyChart.padL - 6}
                    y={y + 3.5}
                    textAnchor="end"
                    fill="#5D5D66"
                    fontSize="10"
                    fontFamily="var(--num)"
                  >
                    {tick}
                  </text>
                </g>
              );
            })}

            {/* 16-18 diminishing returns band */}
            <rect
              x={dailyChart.padL}
              y={dailyChart.yScale(18)}
              width={dailyChart.innerW}
              height={Math.max(2, dailyChart.yScale(16) - dailyChart.yScale(18))}
              fill="rgba(255,140,0,0.12)"
            />
            <line
              x1={dailyChart.padL}
              x2={dailyChart.W - dailyChart.padR}
              y1={dailyChart.yScale(18)}
              y2={dailyChart.yScale(18)}
              stroke="#ff8c00"
              strokeWidth="1.2"
              strokeDasharray="4 4"
            />
            <text
              x={dailyChart.W - dailyChart.padR - 2}
              y={dailyChart.yScale(18) - 4}
              textAnchor="end"
              fill="#ff8c00"
              fontSize="9.5"
              fontFamily="var(--num)"
            >
              16–18 收益递减线
            </text>

            {/* Bars */}
            {days.map((d, i) => {
              const sets = computed.dayWorkingTotals[d.day_index] || 0;
              const isRest = d.day_type === "rest";
              const barW = Math.min(40, dailyChart.colW * 0.56);
              const cx = dailyChart.padL + dailyChart.colW * i + dailyChart.colW / 2;
              const x = cx - barW / 2;
              const y = isRest ? dailyChart.yScale(0) - 4 : dailyChart.yScale(sets);
              const h = isRest ? 4 : Math.max(4, dailyChart.yScale(0) - y);
              const fill = isRest
                ? "rgba(255,255,255,0.12)"
                : sets > 20
                  ? "#FF6060"
                  : sets > 18
                    ? "#ff8c00"
                    : "#CDFF57";

              return (
                <g
                  key={d.day_index}
                  style={{ cursor: onSelectDay ? "pointer" : "default" }}
                  onClick={() => onSelectDay?.(d.day_index)}
                >
                  <rect x={x} y={y} width={barW} height={h} rx="5" fill={fill} opacity={isRest ? 0.55 : 0.9} />
                  <text
                    x={cx}
                    y={y - 5}
                    textAnchor="middle"
                    fill={isRest ? "#5D5D66" : sets > 18 ? "#ffbe66" : "#F4F4F5"}
                    fontSize="11"
                    fontWeight="700"
                    fontFamily="var(--num)"
                  >
                    {isRest ? "休" : sets}
                  </text>
                  <text
                    x={cx}
                    y={dailyChart.H - 12}
                    textAnchor="middle"
                    fill="#9E9EA6"
                    fontSize="11"
                    fontWeight="600"
                    fontFamily="var(--num)"
                  >
                    D{d.day_index}
                  </text>
                </g>
              );
            })}
          </svg>
        </div>
      )}

      {/* 3. Interactive 16 Muscles x D1..Dn Split Matrix Table */}
      <div className="vol-chart-box">
        <div className="vol-head" style={{ marginBottom: 10 }}>
          <div>
            <div className="vol-title" style={{ fontSize: 15 }}>容量切割矩阵 (16 肌群 × D1–D{days.length})</div>
            <div className="vol-sub">点击任意格子查看该肌群当日具体动作与生物力学属性 · 单次＞8组标橙提示再切割</div>
          </div>
        </div>

        <div className="vol-table-wrap">
          <table className="vol-table">
            <thead>
              <tr>
                <th>解剖肌群</th>
                {days.map((d) => (
                  <th
                    key={d.day_index}
                    className="num"
                    style={{ cursor: onSelectDay ? "pointer" : "default" }}
                    onClick={() => onSelectDay?.(d.day_index)}
                  >
                    D{d.day_index}
                    {d.day_type === "rest" ? "休" : ""}
                  </th>
                ))}
                <th>周直接</th>
                <th>周间接</th>
                <th>频次</th>
                <th>目标</th>
              </tr>
            </thead>
            <tbody>
              {visibleRows.map((row) => {
                const isRowSelected = selectedCell?.muscle === row.muscle;
                return (
                  <tr key={row.muscle} className={isRowSelected ? "selected" : ""}>
                    <td onClick={() => setSelectedCell({ muscle: row.muscle })} style={{ cursor: "pointer" }}>
                      {row.muscle}
                    </td>
                    {days.map((d) => {
                      const val = row.dayCounts[d.day_index] || 0;
                      const cls =
                        val === 0
                          ? "c0"
                          : val > 8
                            ? "cover"
                            : val >= 6
                              ? "c3"
                              : val >= 4
                                ? "c2"
                                : "c1";
                      return (
                        <td key={d.day_index}>
                          <span
                            className={`vol-cell num ${cls}`}
                            onClick={() => setSelectedCell({ muscle: row.muscle, dayIndex: d.day_index })}
                          >
                            {val > 0 ? val : "·"}
                          </span>
                        </td>
                      );
                    })}
                    <td className="num" style={{ fontWeight: 700, color: row.weeklyDirect > 0 ? "var(--accent)" : "var(--text-3)" }}>
                      {row.weeklyDirect}
                    </td>
                    <td className="num" style={{ color: row.weeklyIndirect > 0 ? "var(--indirect)" : "var(--text-3)" }}>
                      {row.weeklyIndirect > 0 ? row.weeklyIndirect : "—"}
                    </td>
                    <td className="num">{row.freq > 0 ? `${row.freq}×` : "—"}</td>
                    <td className="num" style={{ color: "var(--text-3)", fontSize: 11 }}>
                      {row.targetWeeklySets != null && row.targetWeeklySets !== row.weeklyDirect ? (
                        <span style={{ color: "var(--warn)", fontWeight: 650 }}>调后 {row.targetWeeklySets}</span>
                      ) : row.exploreRange ? (
                        `${row.exploreRange[0]}–${row.exploreRange[1]}`
                      ) : row.targetWeeklySets != null ? (
                        `${row.targetWeeklySets}`
                      ) : (
                        "—"
                      )}
                    </td>
                  </tr>
                );
              })}
              <tr className="vol-table-foot">
                <td>当日唯一总组</td>
                {days.map((d) => {
                  const s = computed.dayWorkingTotals[d.day_index] || 0;
                  return (
                    <td
                      key={d.day_index}
                      className="num"
                      style={{ color: s > 18 ? "var(--warn)" : d.day_type === "rest" ? "var(--text-3)" : "var(--text)" }}
                    >
                      {d.day_type === "rest" ? "休" : s}
                    </td>
                  );
                })}
                <td className="num" style={{ color: "var(--accent)" }}>
                  {computed.totalUniqueWeeklySets || cycle.target_weekly_sets || 0}
                </td>
                <td colSpan={3} style={{ fontSize: 11, color: "var(--text-3)", fontWeight: 500 }}>
                  唯一动作组不重复计
                </td>
              </tr>
            </tbody>
          </table>
        </div>

        {selectedCell && (
          <div className="vol-note-banner" style={{ marginTop: 10, marginBottom: 0, flexDirection: "column", gap: 6 }}>
            <div style={{ display: "flex", width: "100%", justifyContent: "space-between", alignItems: "center" }}>
              <b>
                {selectedCell.muscle}
                {selectedCell.dayIndex != null ? ` · D${selectedCell.dayIndex}` : " · 全周期动作"}
              </b>
              <button
                type="button"
                style={{ fontSize: 11.5, color: "var(--text-3)" }}
                onClick={() => setSelectedCell(null)}
              >
                收起
              </button>
            </div>
            {selectedExercises.length === 0 ? (
              <span style={{ fontSize: 12, color: "var(--text-3)" }}>该格暂无直接正式工作组安排</span>
            ) : (
              selectedExercises.map((ex, idx) => (
                <div
                  key={idx}
                  style={{
                    width: "100%",
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    gap: 8,
                    flexWrap: "wrap",
                    fontSize: 12,
                  }}
                >
                  <span>
                    <span className="vol-badge num" style={{ marginRight: 6 }}>D{ex.dayIndex}</span>
                    <b>{ex.name}</b>
                  </span>
                  <span className="num" style={{ color: "var(--text-2)" }}>
                    {ex.sets}组
                    {ex.repsRange
                      ? ` × ${Array.isArray(ex.repsRange) ? `${ex.repsRange[0]}-${ex.repsRange[1]}` : ex.repsRange}`
                      : ""}
                    {ex.rir ? ` · RIR ${ex.rir}` : ""}
                    {ex.lengthBias ? ` · ${LENGTH_LABEL[ex.lengthBias] || ex.lengthBias}` : ""}
                  </span>
                </div>
              ))
            )}
          </div>
        )}
      </div>

      {/* 4. Recovery-Cost Classification Table */}
      <div className="vol-chart-box">
        <div className="vol-head" style={{ marginBottom: 10 }}>
          <div>
            <div className="vol-title" style={{ fontSize: 15 }}>动作恢复成本分类表</div>
            <div className="vol-sub">平衡高轴向/肌腱负荷与低疲劳高 SFR 孤立动作，避免连续多日堆叠高成本负荷</div>
          </div>
        </div>

        <div className="vol-cost-grid">
          {(
            [
              ["low", "较低恢复成本 · LOW", "适合高频安排与收尾补量"],
              ["medium", "中等恢复成本 · MEDIUM", "周期主力增长动作"],
              ["high", "较高恢复成本 · HIGH", "控制频次与相邻日间隔"],
            ] as [RecoveryCostTier, string, string][]
          ).map(([tier, label, hint]) => {
            const list = computed.byCost[tier];
            return (
              <div key={tier} className={`vol-cost-col ${tier}`}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 4 }}>
                  <b style={{ fontSize: 12.5 }}>{label}</b>
                  <span className="vol-badge num">{list.length}</span>
                </div>
                <div style={{ fontSize: 11, color: "var(--text-3)", marginBottom: 8 }}>{hint}</div>
                {list.length === 0 ? (
                  <div style={{ fontSize: 12, color: "var(--text-3)", padding: "6px 0" }}>暂无该级别动作</div>
                ) : (
                  list.map((ex, i) => (
                    <div key={`${ex.dayIndex}-${ex.name}-${i}`} className="vol-cost-item">
                      <div style={{ display: "flex", justifyContent: "space-between", gap: 6 }}>
                        <span style={{ fontWeight: 550 }}>{ex.name}</span>
                        <span className="num" style={{ color: "var(--text-3)", flexShrink: 0 }}>
                          D{ex.dayIndex} · {ex.sets}组
                        </span>
                      </div>
                      <div style={{ display: "flex", gap: 4, flexWrap: "wrap", marginTop: 4 }}>
                        <span className="tag">{ex.muscle}</span>
                        {ex.lengthBias && <span className="tag acc">{LENGTH_LABEL[ex.lengthBias] || ex.lengthBias}</span>}
                        {ex.resistanceProfile && (
                          <span className="tag">{RESIST_LABEL[ex.resistanceProfile] || ex.resistanceProfile}</span>
                        )}
                      </div>
                    </div>
                  ))
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* 5. 6-Rule Deterministic Validation Checklist Card */}
      <div className="vol-chart-box">
        <div className="vol-head" style={{ marginBottom: 10 }}>
          <div>
            <div className="vol-title" style={{ fontSize: 15 }}>6 项确定性质量核查 (Prompt §11)</div>
            <div className="vol-sub">纯规则实时核验周-日一致性、排他约束、连续疲劳冲突与收益递减阈值</div>
          </div>
          {onRevalidate && (
            <button type="button" className="vol-btn sm" onClick={onRevalidate} disabled={revalidating}>
              <Icon name="sync" size={14} />
              {revalidating ? "校验中…" : "重新校验"}
            </button>
          )}
        </div>

        {!validation || !validation.checks?.length ? (
          <div style={{ fontSize: 12.5, color: "var(--text-3)", padding: "8px 0" }}>
            暂无校验报告{onRevalidate ? "，点击右上角「重新校验」立即运行 6 项规则检查。" : "。"}
          </div>
        ) : (
          <>
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 10 }}>
              <span className={`vol-badge ${validation.ok ? "acc" : "danger"}`}>
                {validation.ok ? "校验通过" : "存在阻断项"}
              </span>
              <span className="vol-badge num">错误 {validation.errors}</span>
              <span className={`vol-badge num ${validation.warnings > 0 ? "warn" : ""}`}>
                提醒 {validation.warnings}
              </span>
            </div>
            <div className="vol-check-list">
              {validation.checks.map((ck, idx) => (
                <div key={ck.id || idx} className={`vol-check-item ${ck.status}`}>
                  <span className="vol-check-dot">
                    {ck.status === "pass" ? "✓" : ck.status === "warn" ? "!" : "×"}
                  </span>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 13, fontWeight: 600 }}>
                      {ck.rule ? `${ck.rule}. ` : ""}
                      {ck.name}
                    </div>
                    <div style={{ fontSize: 12, color: "var(--text-2)", marginTop: 2 }}>{ck.message}</div>
                    {ck.details && ck.details.length > 0 && (
                      <ul className="vol-checklist">
                        {ck.details.map((d, j) => (
                          <li key={j}>{d}</li>
                        ))}
                      </ul>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
