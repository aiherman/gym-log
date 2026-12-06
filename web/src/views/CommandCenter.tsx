import { Component, type ReactNode, Suspense, lazy, useEffect, useState } from "react";
import { cachedApi, getCached } from "../cache";
import { BodyMap } from "../components/BodyMap";
import type { Muscle3DStat } from "../components/BodyMap3D";
import { Icon } from "../components/Icon";

const BodyMap3D = lazy(() => import("../components/BodyMap3D"));

class Body3DErrorBoundary extends Component<
  { onFallback: () => void; children: ReactNode },
  { hasError: boolean }
> {
  state = { hasError: false };
  static getDerivedStateFromError() {
    return { hasError: true };
  }
  componentDidCatch() {
    // Fall back quietly to 2D body map if 3D chunk or WebGL throws
  }
  render() {
    if (this.state.hasError) {
      return (
        <div className="bm-card">
          <div className="bm3d-fallback">
            <div style={{ fontSize: 13, fontWeight: 600 }}>3D 视图加载失败</div>
            <button
              type="button"
              className="btn-g bm3d-fallback-btn"
              onClick={() => {
                this.setState({ hasError: false });
                this.props.onFallback();
              }}
            >
              切换至 2D 人体图
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

interface Briefing {
  today: string;
  total_train_days: number;
  current_streak: number;
  longest_streak: number;
  last_train_date: string | null;
  days_since_last: number | null;
  status: "fresh" | "ready" | "should-train" | "streak-risk" | "broken";
  status_text: string;
  recent_parts_hit: { key: string; label: string }[];
  recommend_parts: { key: string; label: string; days_since: number }[];
  part_days_since?: Record<string, number>;
}
interface Weekly {
  this_week: { sessions: number; capacity_kg: number; sets: number };
  last_week: { sessions: number; capacity_kg: number; sets: number };
  delta: { sessions: number; capacity_kg: number; sets: number };
  radar: { key: string; label: string; value: number }[];
  week_start: string;
  week_end: string;
}
interface PRItem { motion_id: number; motion_name: string; date: string; pr_kg: number; previous_max_kg: number | null; delta_kg: number | null }
interface ChaseItem { motion_id: number; motion_name: string; peak_kg: number; next_milestone_kg: number; gap_kg: number; days: number; last_date: string }
interface PRData { new_prs: PRItem[]; new_pr_count: number; chase_list: ChaseItem[] }
interface Muscles3DData { today: string; week_start: string; muscles: Record<string, Muscle3DStat> }
interface CCOverview { briefing: Briefing; weekly: Weekly; prs: PRData; muscles_3d?: Muscles3DData }

export default function CommandCenter({ onNavigate }: { onNavigate?: (path: string) => void }) {
  const [overview, setOverview] = useState<CCOverview | null>(() => getCached<CCOverview>("/api/cc/overview"));
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    cachedApi<CCOverview>("/api/cc/overview", { ttlMs: 60_000 })
      .then((d) => {
        if (!cancelled) setOverview(d);
      })
      .catch((e) => {
        if (!cancelled && !getCached<CCOverview>("/api/cc/overview")) {
          setError(e?.message || "加载失败");
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  if (error) return <div className="err">{error}</div>;
  if (!overview) return <div className="loading">加载中…</div>;

  const { briefing: brief, weekly, prs, muscles_3d: muscles3D } = overview;
  const nav = (p: string) => onNavigate ? onNavigate(p) : (location.hash = p);

  return (
    <>
      {/* ============ Hero: 今日战况 ============ */}
      <HeroBriefing brief={brief} onGoAI={() => nav("ai")} />

      {/* ============ 本周报 ============ */}
      <WeeklyBlock weekly={weekly} />

      {/* ============ PR 榜 ============ */}
      <PRBlock prs={prs} />

      {/* ============ 3D 肌肉 / 2D 人体图 / 部位平衡雷达 ============ */}
      <RadarBlock
        weekly={weekly}
        recommend={brief.recommend_parts}
        partDaysSince={brief.part_days_since}
        muscles3D={muscles3D?.muscles || {}}
        onTrainPart={(part) => nav("ai/" + encodeURIComponent(part))}
      />

      <div style={{ height: 40 }} />
    </>
  );
}

// ---------- Hero ----------
function HeroBriefing({ brief, onGoAI }: { brief: Briefing; onGoAI: () => void }) {
  const statusColor = {
    fresh: "var(--accent)",
    ready: "var(--accent)",
    "should-train": "#ff8c00",
    "streak-risk": "#ff6060",
    broken: "#ff6060",
  }[brief.status];

  return (
    <div className="cc-hero">
      <div className="lab">TODAY · {formatDate(brief.today)}</div>
      <div className="cc-hero-title">
        {brief.days_since_last === null ? (
          <>开启你的<em>第一次</em>训练</>
        ) : brief.days_since_last === 0 ? (
          <>已训练 <em>{brief.current_streak || 1}</em> 天连击</>
        ) : brief.current_streak > 0 ? (
          <>连续训练 <em>{brief.current_streak}</em> 天</>
        ) : (
          <>已 <em style={{ color: statusColor }}>{brief.days_since_last}</em> 天没练</>
        )}
      </div>
      <div className="cc-hero-sub" style={{ color: statusColor }}>{brief.status_text}</div>

      <div className="cc-hero-stats">
        <div className="cc-stat">
          <div className="cc-stat-n num">{brief.total_train_days}</div>
          <div className="cc-stat-l">累计训练</div>
        </div>
        <div className="cc-stat">
          <div className="cc-stat-n num">{brief.current_streak}</div>
          <div className="cc-stat-l">当前连击</div>
        </div>
        <div className="cc-stat">
          <div className="cc-stat-n num">{brief.longest_streak}</div>
          <div className="cc-stat-l">最长连击</div>
        </div>
      </div>

      {brief.recommend_parts.length > 0 && (
        <div className="cc-recommend">
          <div className="cc-recommend-lab">今日建议练</div>
          <div className="cc-recommend-parts">
            {brief.recommend_parts.map((p) => (
              <span key={p.key} className="cc-part-chip">
                {p.label}<em>{p.days_since >= 999 ? "从未" : `${p.days_since}天前`}</em>
              </span>
            ))}
          </div>
        </div>
      )}

      <button className="btn-p cc-cta" onClick={onGoAI}>
        <Icon name="bolt" size={16} />
        {brief.status === "broken" ? "重新开始" : brief.status === "streak-risk" ? "立刻恢复训练" : "开始今日训练"}
      </button>
    </div>
  );
}

// ---------- 周报 ----------
function WeeklyBlock({ weekly }: { weekly: Weekly }) {
  const deltaBadge = (v: number, unit = "") => {
    if (v === 0) return <span className="wk-delta zero">持平</span>;
    const isUp = v > 0;
    const abs = Math.abs(v);
    return (
      <span className={`wk-delta ${isUp ? "up" : "down"}`}>
        {isUp ? "↑" : "↓"} {abs}{unit}
      </span>
    );
  };

  return (
    <>
      <div className="slabel">本周报 THIS WEEK</div>
      <div className="wk-grid">
        <div className="wk-cell">
          <div className="wk-n num">{weekly.this_week.sessions}</div>
          <div className="wk-l">训练次数</div>
          {deltaBadge(weekly.delta.sessions, "次")}
        </div>
        <div className="wk-cell">
          <div className="wk-n num">{(weekly.this_week.capacity_kg / 1000).toFixed(1)}<em>t</em></div>
          <div className="wk-l">训练容量</div>
          {deltaBadge(Math.round(weekly.delta.capacity_kg / 100) / 10, "t")}
        </div>
        <div className="wk-cell">
          <div className="wk-n num">{weekly.this_week.sets}</div>
          <div className="wk-l">总组数</div>
          {deltaBadge(weekly.delta.sets, "组")}
        </div>
      </div>
      <div className="growth-sub">{weekly.week_start} → {weekly.week_end} · 对比上周</div>
    </>
  );
}

// ---------- PR 榜 ----------
function PRBlock({ prs }: { prs: PRData }) {
  return (
    <>
      <div className="slabel">
        本月新 PR <span className="slabel-extra num">{prs.new_pr_count}</span>
      </div>

      {prs.new_prs.length === 0 && (
        <div className="empty" style={{ padding: 20, margin: "0 0 20px" }}>
          <div style={{ fontSize: 13, color: "var(--text-3)" }}>本月还没破 PR，去创造一个！</div>
        </div>
      )}

      {prs.new_prs.map((pr) => (
        <div key={pr.motion_id} className="pr-row new">
          <div className="pr-star">⭐</div>
          <div className="pr-body">
            <div className="pr-name">{pr.motion_name}</div>
            <div className="pr-meta num">
              {pr.date} · 从 {pr.previous_max_kg || 0}kg → <b className="pr-highlight">{pr.pr_kg}kg</b>
              {pr.delta_kg !== null && <span className="pr-delta">+{pr.delta_kg}kg</span>}
            </div>
          </div>
        </div>
      ))}

      {prs.chase_list.length > 0 && (
        <>
          <div className="slabel" style={{ marginTop: 22 }}>冲关推荐 CHASE</div>
          <div className="growth-sub">距下一个整数关卡就差几 kg</div>
          {prs.chase_list.map((c) => (
            <div key={c.motion_id} className="pr-row chase">
              <div className="pr-star chase">🎯</div>
              <div className="pr-body">
                <div className="pr-name">{c.motion_name}</div>
                <div className="pr-meta num">
                  当前 <b>{c.peak_kg}kg</b> → 目标 <b className="pr-highlight">{c.next_milestone_kg}kg</b>
                  <span className="pr-gap">差 {c.gap_kg}kg</span>
                </div>
              </div>
            </div>
          ))}
        </>
      )}
    </>
  );
}

// ---------- 3D 肌肉 / 2D 人体图 & 部位雷达 ----------
function RadarBlock({
  weekly,
  recommend,
  partDaysSince,
  muscles3D,
  onTrainPart,
}: {
  weekly: Weekly;
  recommend: Briefing["recommend_parts"];
  partDaysSince?: Record<string, number>;
  muscles3D: Record<string, Muscle3DStat>;
  onTrainPart: (part: string) => void;
}) {
  const [view, setView] = useState<"3d" | "bodymap" | "radar">("3d");
  const parts = weekly.radar;
  const total = parts.reduce((s, p) => s + p.value, 0);
  const maxVal = Math.max(...parts.map((p) => p.value), 1);

  // SVG 雷达图（7 边形）
  const cx = 130, cy = 130, R = 100;
  const n = parts.length;
  const angleFor = (i: number) => (i * 2 * Math.PI) / n - Math.PI / 2;
  const point = (i: number, r: number) => [
    cx + r * Math.cos(angleFor(i)),
    cy + r * Math.sin(angleFor(i)),
  ];

  // 外圈网格（4 层）
  const rings = [0.25, 0.5, 0.75, 1].map((rr) =>
    Array.from({ length: n }, (_, i) => point(i, R * rr)),
  );
  const dataPolygon = parts.map((p, i) => point(i, (p.value / maxVal) * R * 0.95));

  return (
    <>
      <div className="slabel" style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
        <span>肌群热力 · 部位平衡 BALANCE</span>
        <div className="bm-view-tabs">
          <button
            type="button"
            className={`bm-view-tab ${view === "3d" ? "active" : ""}`}
            onClick={() => setView("3d")}
          >
            3D 肌肉
          </button>
          <button
            type="button"
            className={`bm-view-tab ${view === "bodymap" ? "active" : ""}`}
            onClick={() => setView("bodymap")}
          >
            2D 人体
          </button>
          <button
            type="button"
            className={`bm-view-tab ${view === "radar" ? "active" : ""}`}
            onClick={() => setView("radar")}
          >
            雷达图
          </button>
        </div>
      </div>

      {view === "3d" ? (
        <Body3DErrorBoundary onFallback={() => setView("bodymap")}>
          <Suspense
            fallback={
              <div className="bm-card">
                <div className="bm3d-stage" style={{ display: "flex", alignItems: "center", justifyContent: "center" }}>
                  <div className="bm3d-loading" style={{ background: "transparent" }}>
                    <div className="bm3d-spinner" />
                    <span>加载 3D 渲染器…</span>
                  </div>
                </div>
              </div>
            }
          >
            <BodyMap3D
              muscles={muscles3D}
              onTrainPart={onTrainPart}
              onFallback2D={() => setView("bodymap")}
            />
          </Suspense>
        </Body3DErrorBoundary>
      ) : view === "bodymap" ? (
        <BodyMap radar={parts} partDaysSince={partDaysSince} />
      ) : (
        <>
          <div className="growth-sub">目标：各部位相对均衡分布</div>
          {total === 0 ? (
            <div className="empty" style={{ padding: 20, margin: "0 0 20px" }}>
              <div style={{ fontSize: 13, color: "var(--text-3)" }}>本周还没有训练数据</div>
            </div>
          ) : (
            <div className="cc-radar-wrap">
              <svg viewBox="0 0 260 260" className="cc-radar">
            {/* 网格环 */}
            {rings.map((ring, ri) => (
              <polygon
                key={ri}
                points={ring.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(" ")}
                fill="none"
                stroke="rgba(255,255,255,.08)"
                strokeWidth="1"
              />
            ))}
            {/* 辐射线 */}
            {parts.map((_, i) => {
              const [x, y] = point(i, R);
              return <line key={i} x1={cx} y1={cy} x2={x} y2={y} stroke="rgba(255,255,255,.06)" strokeWidth="1" />;
            })}
            {/* 数据多边形 */}
            <polygon
              points={dataPolygon.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(" ")}
              fill="rgba(205,255,87,.22)"
              stroke="var(--accent)"
              strokeWidth="2"
            />
            {/* 数据点 */}
            {dataPolygon.map(([x, y], i) => (
              <circle key={i} cx={x} cy={y} r={parts[i].value > 0 ? 3 : 0} fill="var(--accent)" />
            ))}
            {/* 顶点标签 */}
            {parts.map((p, i) => {
              const [lx, ly] = point(i, R + 22);
              return (
                <text key={p.key} x={lx} y={ly}
                      textAnchor="middle" dominantBaseline="middle"
                      fill={p.value > 0 ? "var(--text)" : "var(--text-3)"}
                      fontSize="11" fontWeight={p.value > 0 ? 600 : 400}>
                  {p.label}
                </text>
              );
            })}
          </svg>
        </div>
      )}
        </>
      )}

      {recommend.length > 0 && total > 0 && (
        <div className="cc-radar-tip">
          <Icon name="bolt" size={14} />
          最久没练：<b>{recommend[0].label}</b>（{recommend[0].days_since >= 999 ? "从未" : `${recommend[0].days_since} 天前`}），今天可以加进训练
        </div>
      )}
    </>
  );
}

function formatDate(d: string): string {
  const [y, m, day] = d.split("-");
  const dt = new Date(Number(y), Number(m) - 1, Number(day));
  const weekday = "日一二三四五六"[dt.getDay()];
  return `${m}月${day}日 · 星期${weekday}`;
}
