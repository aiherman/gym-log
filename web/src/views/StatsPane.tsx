import { useEffect, useMemo, useState } from "react";
import { cachedApi, getCached } from "../cache";
import { OneRMChart, type OneRMMotion } from "../components/OneRMChart";
import "../styles-exp.css";
import {
  VOLUME_POOL_MUSCLES,
  type CycleAdjustmentLog,
  type CycleIterationPoint,
  type CycleIterationsResponse,
  type VolumePoolsResponse,
} from "../types";

interface MonthlyStat {
  month: string;
  session_count: number;
  pt_count: number;
  group_count: number;
  total_capacity_kg: number;
  _empty?: boolean;
}

interface BodyLoadStat {
  body_part: string;
  high_cnt: number;
  mid_cnt: number;
  low_cnt: number;
  total: number;
}

interface MuscleStat {
  name: string;
  n: number;
}

interface GrowthItem {
  motion_id: number;
  motion_name: string;
  first_kg: number;
  peak_kg: number;
  delta_kg: number;
  days: number;
}

interface HotMotionItem {
  motion_name: string;
  days: number;
  total_sets: number;
  total_capacity_kg: number;
  peak_kg: number | null;
  score: number;
}

interface TopClassItem {
  class_name: string;
  n: number;
}

interface TopTrainerItem {
  trainer: string;
  n: number;
  pt_count: number;
  group_count: number;
  first_date: string;
  last_date: string;
}

interface StatsOverview {
  monthly: MonthlyStat[];
  body_part: BodyLoadStat[];
  muscles: MuscleStat[];
  strength_growth: { upper: GrowthItem[]; lower: GrowthItem[] };
  hot_motions: { upper: HotMotionItem[]; lower: HotMotionItem[] };
  top_classes: TopClassItem[];
  top_trainers: TopTrainerItem[];
  one_rm_motions?: OneRMMotion[];
}

const VOLUME_POOLS_PATH = "/api/stats/volume-pools?days=28";
const CYCLE_ITER_PATH = "/api/stats/cycle-iterations";

export default function StatsPane() {
  const [data, setData] = useState<StatsOverview | null>(() => getCached<StatsOverview>("/api/stats/overview"));
  const [volPools, setVolPools] = useState<VolumePoolsResponse | null>(() =>
    getCached<VolumePoolsResponse>(VOLUME_POOLS_PATH),
  );
  const [iterations, setIterations] = useState<CycleIterationsResponse | null>(() =>
    getCached<CycleIterationsResponse>(CYCLE_ITER_PATH),
  );
  const [selected1RMId, setSelected1RMId] = useState<number | null>(null);

  useEffect(() => {
    let cancelled = false;
    cachedApi<StatsOverview>("/api/stats/overview", { ttlMs: 60_000 })
      .then((d) => {
        if (!cancelled) setData(d);
      })
      .catch(() => {});
    cachedApi<VolumePoolsResponse>(VOLUME_POOLS_PATH, { ttlMs: 60_000 })
      .then((d) => {
        if (!cancelled) setVolPools(d);
      })
      .catch(() => {});
    cachedApi<CycleIterationsResponse>(CYCLE_ITER_PATH, { ttlMs: 60_000 })
      .then((d) => {
        if (!cancelled) setIterations(d);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const monthly = data?.monthly || [];
  const body = data?.body_part || [];
  const muscles = data?.muscles || [];
  const growth = data?.strength_growth || { upper: [], lower: [] };
  const hot = data?.hot_motions || { upper: [], lower: [] };
  const classes = data?.top_classes || [];
  const trainers = data?.top_trainers || [];

  const totalSessions = monthly.reduce((s, m) => s + (m.session_count || 0), 0);
  const totalPT = monthly.reduce((s, m) => s + (m.pt_count || 0), 0);
  const totalGroup = monthly.reduce((s, m) => s + (m.group_count || 0), 0);
  const totalCap = monthly.reduce((s, m) => s + (m.total_capacity_kg || 0), 0);

  const now = new Date();
  const currentMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
  const monthlyMap = new Map<string, MonthlyStat>(monthly.map((m) => [m.month, m]));
  const recentM: MonthlyStat[] = [];
  for (let i = 11; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
    const row = monthlyMap.get(key);
    recentM.push(
      row
        ? { ...row, _empty: false }
        : { month: key, session_count: 0, pt_count: 0, group_count: 0, total_capacity_kg: 0, _empty: true },
    );
  }
  const maxCount = Math.max(...recentM.map((m) => m.session_count || 0), 1);
  const maxBodyLoad = Math.max(...body.map((x) => x.total), 1);
  const maxMuscleCount = muscles[0]?.n || 1;
  const maxClassCount = classes[0]?.n || 1;
  const maxTrainerCount = trainers[0]?.n || 1;

  const currentWeeklyWorkingSets = useMemo(() => {
    if (!volPools) return null;
    if (typeof volPools.weekly_avg_working_sets === "number") return volPools.weekly_avg_working_sets;
    if (typeof volPools.total_working_sets === "number") {
      const weeks = Math.max(1, (volPools.days || 28) / 7);
      return Math.round((volPools.total_working_sets / weeks) * 10) / 10;
    }
    return null;
  }, [volPools]);

  return (
    <>
      <div className="hero">
        <div className="lab">TOTAL VOLUME · 累计训练容量</div>
        <div className="big num">{(totalCap / 1000).toFixed(1)}<small>t</small></div>
        <p style={{ marginTop: 8, fontSize: 12, color: "var(--text-3)" }}>生涯全景 · 所有训练数据与长期周期归档</p>
      </div>

      <div className="statstrip">
        <div><div className="k">总次数</div><div className="v">{totalSessions}</div></div>
        <div><div className="k">私教</div><div className="v">{totalPT}</div></div>
        <div><div className="k">团课</div><div className="v">{totalGroup}</div></div>
      </div>

      {/* ============ 1. 16 肌群刺激频率热力图（近 28 天） ============ */}
      <MuscleFrequencyHeatmap volPools={volPools} />

      {/* ============ 2. 容量与净收益概念曲线（概念示意 + ≥3 周期历史散点） ============ */}
      <VolumeNetBenefitCurve
        currentWeeklySets={currentWeeklyWorkingSets}
        points={iterations?.points || []}
      />

      {/* ============ 3. 每周期训练反馈与容量调整记录表 ============ */}
      <CycleAdjustmentLogTable logs={iterations?.adjustment_logs || []} />

      <div className="slabel">近 12 个月 MONTHLY</div>
      <div className="chart">
        <div className="chart-row">
          {recentM.map((m) => {
            const heightPct = m._empty ? 100 : Math.max(6, (m.session_count / maxCount) * 100);
            return (
              <div
                key={m.month}
                className={`bar ${m.month === currentMonth ? "now" : ""} ${m._empty ? "empty" : ""}`}
                style={{ height: `${heightPct}%` }}
                title={m._empty ? `${m.month} · 无训练` : `${m.month} · ${m.session_count} 次`}
              />
            );
          })}
        </div>
        <div className="axis">
          {recentM.map((m, i) => (
            <span key={m.month} className={i % 3 !== 0 && i !== recentM.length - 1 ? "hid" : ""}>
              {i === recentM.length - 1 ? "今" : m.month.slice(5)}
            </span>
          ))}
        </div>
      </div>

      <div className="slabel">部位负荷 BODY LOAD</div>
      {body.slice(0, 12).map((b) => (
        <div key={b.body_part} className="hbar-row">
          <span className="hbar-name">{b.body_part}</span>
          <div className="hbar-track">
            <div className="hbar-fill" style={{ width: `${(b.high_cnt / maxBodyLoad) * 100}%` }} title={`high ${b.high_cnt}`} />
            <div className="hbar-fill mid" style={{ width: `${(b.mid_cnt / maxBodyLoad) * 100}%` }} title={`mid ${b.mid_cnt}`} />
            <div className="hbar-fill low" style={{ width: `${(b.low_cnt / maxBodyLoad) * 100}%` }} title={`low ${b.low_cnt}`} />
          </div>
          <span className="hbar-num">{b.total}</span>
        </div>
      ))}

      <div className="slabel">练过的肌群 MUSCLES</div>
      {muscles.slice(0, 15).map((m) => (
        <div key={m.name} className="hbar-row">
          <span className="hbar-name">{m.name}</span>
          <div className="hbar-track">
            <div className="hbar-fill" style={{ width: `${(m.n / maxMuscleCount) * 100}%` }} />
          </div>
          <span className="hbar-num">{m.n}</span>
        </div>
      ))}

      <div className="slabel">估算 1RM 曲线 ESTIMATED 1RM</div>
      <div className="growth-sub">Epley 公式估算单次最大重量（实线）· 实际最大负重（虚线）</div>
      <OneRMChart
        selectedMotionId={selected1RMId}
        onSelectMotion={setSelected1RMId}
        initialMotions={data?.one_rm_motions}
        disableAutoFetchMotions
      />

      {(growth.upper.length > 0 || growth.lower.length > 0) && (
        <>
          <div className="slabel">力量增长 STRENGTH GROWTH</div>
          <div className="growth-sub">同动作历史首次 → 峰值对比 · 点击查看 1RM 曲线</div>
          {(["upper", "lower"] as const).map((zone) => {
            const list = growth[zone];
            if (list.length === 0) return null;
            const maxDelta = Math.max(...list.map((g) => g.delta_kg), 1);
            return (
              <div key={zone} className="zone-block">
                <div className="zone-title">
                  <span className={`zone-dot ${zone}`} />
                  {zone === "upper" ? "上肢 UPPER BODY" : "下肢 LOWER BODY"}
                </div>
                {list.map((g) => (
                  <div
                    key={g.motion_id}
                    className="growth-row"
                    style={{ cursor: "pointer" }}
                    onClick={() => setSelected1RMId(g.motion_id)}
                  >
                    <div className="growth-head">
                      <span className="growth-name">{g.motion_name}</span>
                      <span className="growth-delta num">+{g.delta_kg}<em>kg</em></span>
                    </div>
                    <div className="growth-track">
                      <div className="growth-fill" style={{ width: `${(g.delta_kg / maxDelta) * 100}%` }} />
                    </div>
                    <div className="growth-meta num">
                      {g.first_kg}kg → {g.peak_kg}kg · {g.days} 次训练
                    </div>
                  </div>
                ))}
              </div>
            );
          })}
        </>
      )}

      {(hot.upper.length > 0 || hot.lower.length > 0) && (
        <>
          <div className="slabel">最近半年热门 HOT MOTIONS</div>
          <div className="growth-sub">按训练容量 · 频次综合排序</div>
          {(["upper", "lower"] as const).map((zone) => {
            const list = hot[zone];
            if (list.length === 0) return null;
            const maxScore = list[0]?.score || 100;
            return (
              <div key={zone} className="zone-block">
                <div className="zone-title">
                  <span className={`zone-dot ${zone}`} />
                  {zone === "upper" ? "上肢 UPPER BODY" : "下肢 LOWER BODY"}
                </div>
                {list.map((h, idx) => (
                  <div key={h.motion_name} className="hot-row">
                    <span className="hot-rank num">{idx + 1}</span>
                    <div className="hot-body">
                      <div className="hot-name">{h.motion_name}</div>
                      <div className="hot-track">
                        <div className="hot-fill" style={{ width: `${(h.score / maxScore) * 100}%` }} />
                      </div>
                      <div className="hot-meta num">
                        {h.days} 天 · {h.total_sets} 组
                        {h.total_capacity_kg > 0 && ` · ${(h.total_capacity_kg / 1000).toFixed(1)}t`}
                        {h.peak_kg && ` · 峰值 ${h.peak_kg}kg`}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            );
          })}
        </>
      )}

      {classes.length > 0 && (
        <>
          <div className="slabel">训练地图 TOP CLASSES</div>
          <div className="growth-sub">最爱的 5 节团课</div>
          {classes.map((c, idx) => (
            <div key={c.class_name} className="klass-row">
              <span className="klass-rank num">#{idx + 1}</span>
              <div className="klass-body">
                <div className="klass-name">{c.class_name}</div>
                <div className="klass-track">
                  <div className="klass-fill" style={{ width: `${(c.n / maxClassCount) * 100}%` }} />
                </div>
              </div>
              <span className="klass-n num">{c.n}<em>次</em></span>
            </div>
          ))}
        </>
      )}

      {trainers.length > 0 && (
        <>
          <div className="slabel">常跟教练 TOP TRAINERS</div>
          <div className="growth-sub">带你练得最多的 5 位教练</div>
          {trainers.map((t, idx) => (
            <div key={t.trainer} className="klass-row">
              <span className="klass-rank num">#{idx + 1}</span>
              <div className="klass-body">
                <div className="klass-name">
                  {t.trainer}
                  <span className="trainer-type num">
                    {t.pt_count > 0 && `私教×${t.pt_count}`}
                    {t.pt_count > 0 && t.group_count > 0 && " · "}
                    {t.group_count > 0 && `团课×${t.group_count}`}
                  </span>
                </div>
                <div className="klass-track">
                  <div className="klass-fill trainer" style={{ width: `${(t.n / maxTrainerCount) * 100}%` }} />
                </div>
                <div className="trainer-meta num">
                  {t.first_date} → {t.last_date}
                </div>
              </div>
              <span className="klass-n num">{t.n}<em>次</em></span>
            </div>
          ))}
        </>
      )}

      <div style={{ height: 20 }} />
    </>
  );
}

// ==================== 1. 16-Muscle Stimulation Frequency Heatmap ====================
function buildLast28Days(): string[] {
  const days: string[] = [];
  const now = new Date();
  for (let i = 27; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i);
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const dd = String(d.getDate()).padStart(2, "0");
    days.push(`${y}-${m}-${dd}`);
  }
  return days;
}

function heatLevel(sets: number): string {
  if (sets <= 0) return "";
  if (sets <= 2) return "lv1";
  if (sets <= 5) return "lv2";
  if (sets <= 8) return "lv3";
  return "lv4";
}

function MuscleFrequencyHeatmap({ volPools }: { volPools: VolumePoolsResponse | null }) {
  const [selectedCell, setSelectedCell] = useState<{ muscle: string; date: string; sets: number } | null>(null);

  const { dates, lookup, freqByMuscle } = useMemo(() => {
    const hmRows = volPools?.heatmap || [];
    const baseDates = hmRows.length >= 28
      ? hmRows.slice(-28).map((r) => r.date)
      : buildLast28Days();

    const map = new Map<string, Record<string, number>>();
    for (const row of hmRows) {
      map.set(row.date, row.muscles || {});
    }

    const poolMap = new Map((volPools?.pools || []).map((p) => [p.muscle, p]));
    const freq: Record<string, number> = {};
    for (const m of VOLUME_POOL_MUSCLES) {
      let hitDays = 0;
      for (const dt of baseDates) {
        if ((map.get(dt)?.[m] || 0) > 0) hitDays++;
      }
      const fallbackDays = poolMap.get(m)?.frequency_days || 0;
      freq[m] = Math.max(hitDays, fallbackDays);
    }

    return { dates: baseDates, lookup: map, freqByMuscle: freq };
  }, [volPools]);

  const cardio = volPools?.group_cardio;

  return (
    <>
      <div className="slabel">16 肌群刺激频率热力图 FREQUENCY · 近 28 天</div>
      <div className="growth-sub">
        融合超猩私教（已去热身、单侧 1:1 归并）与自训正式组 · 识别连续刺激冲突与长期遗漏
      </div>

      <div className="exp-viz-card">
        <div className="exp-hm-scroll">
          <div className="exp-hm-table">
            <div className="exp-hm-header">
              <span>肌群</span>
              {dates.map((dt, idx) => (
                <span key={dt} className="exp-hm-day-lab">
                  {idx === 27 ? "今" : idx % 7 === 0 ? dt.slice(5) : ""}
                </span>
              ))}
              <span style={{ textAlign: "right" }}>次/周</span>
            </div>

            {VOLUME_POOL_MUSCLES.map((muscle) => {
              const hitDays = freqByMuscle[muscle] || 0;
              const perWeek = (hitDays / 4).toFixed(1);
              return (
                <div key={muscle} className="exp-hm-row">
                  <span className="exp-hm-muscle" title={muscle}>{muscle}</span>
                  {dates.map((dt, di) => {
                    const sets = Number(lookup.get(dt)?.[muscle] || 0);
                    const lv = heatLevel(sets);
                    const isSel = selectedCell?.muscle === muscle && selectedCell?.date === dt;
                    return (
                      <button
                        key={dt}
                        type="button"
                        className={`exp-hm-cell ${lv} ${di > 0 && di % 7 === 0 ? "week-sep" : ""} ${isSel ? "sel" : ""}`}
                        title={`${dt} · ${muscle}：${sets > 0 ? `${sets} 正式组` : "无直接刺激"}`}
                        onClick={() => setSelectedCell({ muscle, date: dt, sets })}
                      />
                    );
                  })}
                  <span className="exp-hm-freq num">
                    <b>{perWeek}</b>
                  </span>
                </div>
              );
            })}
          </div>
        </div>

        <div className="exp-hm-footer">
          <div className="num">
            {selectedCell ? (
              <>
                <b style={{ color: "var(--text)" }}>{selectedCell.date}</b> · {selectedCell.muscle}：
                <b style={{ color: selectedCell.sets > 0 ? "var(--accent)" : "var(--text-3)" }}>
                  {selectedCell.sets > 0 ? `${selectedCell.sets} 组正式刺激` : "当日无直接刺激"}
                </b>
              </>
            ) : (
              <span style={{ color: "var(--text-3)" }}>
                {volPools
                  ? `近 28 天共 ${volPools.total_working_sets} 组有效正式组${
                      volPools.total_warmup_sets ? `（已剥离 ${volPools.total_warmup_sets} 组热身）` : ""
                    } · 点格子查看明细`
                  : "点击任意格子查看单日肌群刺激组数"}
              </span>
            )}
          </div>
          <div className="exp-hm-legend">
            <span>少</span>
            <i style={{ background: "rgba(255,255,255,.06)" }} />
            <i style={{ background: "rgba(205,255,87,.25)" }} />
            <i style={{ background: "rgba(205,255,87,.55)" }} />
            <i style={{ background: "var(--accent)" }} />
            <i style={{ background: "#ff8c00" }} />
            <span>高(&gt;8组)</span>
          </div>
        </div>

        {cardio && cardio.total_sessions > 0 && (
          <div className="exp-cardio-note num">
            <b style={{ color: "var(--text)" }}>超猩团课有氧负荷（近 28 天）：</b>
            {cardio.summary_text ||
              `共 ${cardio.total_sessions} 节（周均 ${cardio.weekly_avg.toFixed(1)} 节 · 高全身疲劳 ${cardio.high_fatigue_count} 节），仅作恢复上下文，不虚构增肌组数。`}
          </div>
        )}
      </div>
    </>
  );
}

// ==================== 2. Volume vs. Net Benefit Conceptual Curve ====================
function VolumeNetBenefitCurve({
  currentWeeklySets,
  points,
}: {
  currentWeeklySets: number | null;
  points: CycleIterationPoint[];
}) {
  const [activePoint, setActivePoint] = useState<CycleIterationPoint | null>(null);

  const W = 420;
  const H = 215;
  const padL = 34;
  const padR = 16;
  const padT = 24;
  const padB = 34;
  const innerW = W - padL - padR;
  const innerH = H - padT - padB;

  const maxX = useMemo(() => {
    const pointMax = points.reduce((m, p) => Math.max(m, p.weekly_working_sets || 0), 0);
    return Math.max(150, Math.ceil((Math.max(currentWeeklySets || 0, pointMax) + 15) / 20) * 20);
  }, [currentWeeklySets, points]);

  const toX = (sets: number) => padL + (Math.min(maxX, Math.max(0, sets)) / maxX) * innerW;
  const toY = (norm: number) => padT + (1 - Math.min(1.05, Math.max(-0.08, norm))) * innerH;

  // Mathematical conceptual curves (explicitly conceptual, NOT measured personal peak)
  const { stimPath, fatiguePath, netPath, netAt } = useMemo(() => {
    const stimFn = (x: number) => 0.96 * (1 - Math.exp(-x / 46));
    const fatFn = (x: number) => Math.min(1.05, Math.pow(x / 138, 2.15) * 0.92);
    const netFn = (x: number) => Math.max(0, stimFn(x) - fatFn(x) * 0.78);

    const steps = 48;
    const sPts: string[] = [];
    const fPts: string[] = [];
    const nPts: string[] = [];
    for (let i = 0; i <= steps; i++) {
      const x = (i / steps) * maxX;
      const sx = toX(x).toFixed(1);
      sPts.push(`${i === 0 ? "M" : "L"}${sx},${toY(stimFn(x)).toFixed(1)}`);
      fPts.push(`${i === 0 ? "M" : "L"}${sx},${toY(fatFn(x)).toFixed(1)}`);
      nPts.push(`${i === 0 ? "M" : "L"}${sx},${toY(netFn(x)).toFixed(1)}`);
    }
    return {
      stimPath: sPts.join(" "),
      fatiguePath: fPts.join(" "),
      netPath: nPts.join(" "),
      netAt: netFn,
    };
  }, [maxX]);

  const showScatter = points.length >= 3;
  const scatterDots = useMemo(() => {
    if (!showScatter) return [];
    return points.map((pt, idx) => {
      // Map growth % + recovery score (1-5 scale from backend, or 0-100 fallback) onto 0.14..0.92
      const growthTerm = pt.e1rm_growth_pct != null ? Math.max(-0.2, Math.min(0.45, pt.e1rm_growth_pct / 12)) : 0.2;
      const recNorm =
        pt.avg_recovery_score != null
          ? pt.avg_recovery_score <= 5
            ? pt.avg_recovery_score / 5
            : pt.avg_recovery_score / 100
          : 0.7;
      const recTerm = Math.max(0, Math.min(1, recNorm)) * 0.48;
      const yNorm = Math.max(0.14, Math.min(0.92, 0.22 + growthTerm + recTerm));
      return {
        pt,
        label: `C${idx + 1}`,
        cx: toX(pt.weekly_working_sets),
        cy: toY(yNorm),
      };
    });
  }, [points, showScatter, maxX]);

  const ticks = [0, 30, 60, 90, 120, maxX].filter((v, i, arr) => v <= maxX && arr.indexOf(v) === i);

  return (
    <>
      <div className="slabel">容量与净收益曲线 VOLUME vs NET BENEFIT</div>
      <div className="exp-viz-card">
        <div className="exp-viz-top">
          <div style={{ fontSize: 12.5, fontWeight: 600, color: "var(--text)" }}>
            边际增肌收益 vs 疲劳恢复成本
          </div>
          <span className="exp-viz-badge">概念示意 · 非个人实测峰值</span>
        </div>

        <svg viewBox={`0 0 ${W} ${H}`} className="exp-curve-svg" role="img" aria-label="容量与净收益概念曲线">
          {/* MAV ideal zone shading */}
          <rect
            x={toX(55)}
            y={padT}
            width={Math.max(8, toX(105) - toX(55))}
            height={innerH}
            fill="rgba(205,255,87,0.06)"
          />
          <text x={(toX(55) + toX(105)) / 2} y={padT + 11} textAnchor="middle" fill="rgba(205,255,87,0.55)" fontSize="9">
            概念高效区间 (MAV)
          </text>

          {/* MRV overload shading */}
          <rect
            x={toX(118)}
            y={padT}
            width={Math.max(4, toX(maxX) - toX(118))}
            height={innerH}
            fill="rgba(255,96,96,0.06)"
          />

          {/* Axes */}
          <line x1={padL} y1={padT + innerH} x2={W - padR} y2={padT + innerH} stroke="rgba(255,255,255,0.14)" />
          <line x1={padL} y1={padT} x2={padL} y2={padT + innerH} stroke="rgba(255,255,255,0.14)" />

          {/* Horizontal guides */}
          {[0.25, 0.5, 0.75].map((g) => (
            <line
              key={g}
              x1={padL}
              y1={toY(g)}
              x2={W - padR}
              y2={toY(g)}
              stroke="rgba(255,255,255,0.05)"
              strokeDasharray="3 3"
            />
          ))}

          {/* Curves */}
          <path d={stimPath} fill="none" stroke="rgba(205,255,87,0.48)" strokeWidth="1.6" strokeDasharray="4 3" />
          <path d={fatiguePath} fill="none" stroke="#FF6060" strokeWidth="1.6" strokeDasharray="4 3" />
          <path d={netPath} fill="none" stroke="#CDFF57" strokeWidth="2.4" />

          {/* Current weekly working-set vertical marker */}
          {currentWeeklySets != null && currentWeeklySets > 0 && (
            <g>
              <line
                x1={toX(currentWeeklySets)}
                y1={padT}
                x2={toX(currentWeeklySets)}
                y2={padT + innerH}
                stroke="#60c8ff"
                strokeWidth="1.4"
                strokeDasharray="3 2"
              />
              <circle
                cx={toX(currentWeeklySets)}
                cy={toY(netAt(currentWeeklySets))}
                r="4.5"
                fill="#60c8ff"
                stroke="#0A0A0C"
                strokeWidth="1.5"
              />
              <text
                x={Math.min(W - padR - 42, Math.max(padL + 42, toX(currentWeeklySets)))}
                y={padT - 7}
                textAnchor="middle"
                fill="#60c8ff"
                fontSize="10"
                fontWeight="700"
              >
                当前 {Math.round(currentWeeklySets)} 组/周
              </text>
            </g>
          )}

          {/* Historical cycle scatter dots when >= 3 cycles exist */}
          {scatterDots.map((d) => (
            <g
              key={d.pt.cycle_id}
              style={{ cursor: "pointer" }}
              onClick={() => setActivePoint(d.pt)}
            >
              <circle
                cx={d.cx}
                cy={d.cy}
                r={activePoint?.cycle_id === d.pt.cycle_id ? 6 : 4.5}
                fill="#ff8c00"
                stroke="#0A0A0C"
                strokeWidth="1.5"
              />
              <text x={d.cx} y={d.cy - 8} textAnchor="middle" fill="#ffb347" fontSize="9" fontWeight="600">
                {d.label}
              </text>
            </g>
          ))}

          {/* X-axis ticks */}
          {ticks.map((t) => (
            <text key={t} x={toX(t)} y={H - 14} textAnchor="middle" fill="var(--text-3)" fontSize="9.5">
              {t}
            </text>
          ))}
          <text x={(padL + W - padR) / 2} y={H - 2} textAnchor="middle" fill="var(--text-3)" fontSize="9.5">
            每周有效正式总组数（组/周）
          </text>
          <text
            x={11}
            y={padT + innerH / 2}
            textAnchor="middle"
            fill="var(--text-3)"
            fontSize="9.5"
            transform={`rotate(-90 11 ${padT + innerH / 2})`}
          >
            相对收益 / 成本
          </text>
        </svg>

        <div className="exp-curve-legend">
          <span><i style={{ background: "#CDFF57" }} />净收益</span>
          <span><i style={{ background: "rgba(205,255,87,0.55)" }} />增肌刺激（边际递减）</span>
          <span><i style={{ background: "#FF6060" }} />疲劳与恢复成本</span>
          {currentWeeklySets != null && currentWeeklySets > 0 && (
            <span><i style={{ background: "#60c8ff" }} />你近 4 周均值</span>
          )}
          {showScatter && (
            <span><i style={{ background: "#ff8c00", height: 7, width: 7, borderRadius: "50%" }} />历史周期实测散点</span>
          )}
        </div>

        {activePoint ? (
          <div className="exp-curve-note num" style={{ color: "var(--text-2)" }}>
            <b style={{ color: "#ff8c00" }}>{activePoint.cycle_name}</b>（共 {activePoint.round_count} 轮）· 周容量{" "}
            <b>{activePoint.weekly_working_sets} 组</b>
            {activePoint.e1rm_growth_pct != null ? ` · 核心 e1RM 变化 ${activePoint.e1rm_growth_pct > 0 ? "+" : ""}${activePoint.e1rm_growth_pct}%` : ""}
            {activePoint.avg_recovery_score != null
              ? ` · 恢复分 ${activePoint.avg_recovery_score}${activePoint.avg_recovery_score <= 5 ? "/5" : ""}`
              : ""}
          </div>
        ) : (
          <div className="exp-curve-note">
            {showScatter
              ? `已叠加 ${points.length} 个历史周期的实测散点（点击橙色圆点查看该周期的容量、e1RM 增长与恢复分）。`
              : `当前为方法论概念曲线（非个人实测峰值）；完成 ≥ 3 个训练周期后（当前 ${points.length}/3），将自动叠加你的真实周期散点以定位个人最优区间。`}
          </div>
        )}
      </div>
    </>
  );
}

// ==================== 3. Cycle Feedback & Capacity Adjustment Log Table ====================
const CASE_LABELS: Record<string, string> = {
  A: "A · 保持",
  B: "B · 停滞加量",
  C: "C · 局部减量",
  D: "D · 全身减载",
  E: "E · 关节保护",
};

function CycleAdjustmentLogTable({ logs }: { logs: CycleAdjustmentLog[] }) {
  return (
    <>
      <div className="slabel">每周期训练反馈与容量调整记录表 CYCLE LOGS</div>
      <div className="growth-sub">每 3–4 个周期按 A–E 反馈微调 1–2 个肌群容量，沉淀可归因的个人化迭代档案</div>

      <div className="exp-viz-card">
        {logs.length === 0 ? (
          <div style={{ padding: "12px 4px", fontSize: 12.5, color: "var(--text-3)", lineHeight: 1.65 }}>
            暂无调容记录。持续执行同一训练周期 <b style={{ color: "var(--text-2)" }}>3–4 轮</b> 后，可在「计划 · 当前周期」运行 A/B/C/D/E 诊断并记录微调理由，所有调整会自动归档在此表。
          </div>
        ) : (
          <div className="exp-log-wrap">
            <table className="exp-log-table">
              <thead>
                <tr>
                  <th>时间 / 轮次</th>
                  <th>诊断</th>
                  <th>肌群</th>
                  <th>周容量调整</th>
                  <th>反馈与依据</th>
                </tr>
              </thead>
              <tbody>
                {logs.map((row) => {
                  const code = String(row.diagnosis_case || "A").toUpperCase().slice(0, 1);
                  const oldSets = row.old_weekly_sets;
                  const newSets = row.new_weekly_sets;
                  const delta = oldSets != null && newSets != null ? newSets - oldSets : null;
                  return (
                    <tr key={row.id}>
                      <td className="num" style={{ whiteSpace: "nowrap" }}>
                        <div style={{ color: "var(--text)" }}>{(row.created_at || "").slice(0, 10)}</div>
                        {row.round_from != null && (
                          <div style={{ fontSize: 10.5, color: "var(--text-3)" }}>
                            R{row.round_from} → R{row.round_to ?? row.round_from + 1}
                          </div>
                        )}
                      </td>
                      <td>
                        <span className={`exp-case-badge exp-case-${code}`}>
                          {CASE_LABELS[code] || row.diagnosis_case}
                        </span>
                      </td>
                      <td style={{ color: "var(--text)", fontWeight: 550, whiteSpace: "nowrap" }}>{row.muscle}</td>
                      <td className="num" style={{ whiteSpace: "nowrap" }}>
                        {oldSets != null && newSets != null ? (
                          <>
                            {oldSets} → <b style={{ color: "var(--text)" }}>{newSets}</b> 组
                            {delta !== null && delta !== 0 && (
                              <span
                                style={{
                                  marginLeft: 5,
                                  fontWeight: 700,
                                  color: delta > 0 ? "var(--accent)" : "#ff8c00",
                                }}
                              >
                                ({delta > 0 ? `+${delta}` : delta})
                              </span>
                            )}
                          </>
                        ) : (
                          "—"
                        )}
                      </td>
                      <td>{row.rationale || "—"}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </>
  );
}

