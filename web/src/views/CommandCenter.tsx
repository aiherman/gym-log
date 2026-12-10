import { Component, type ReactNode, Suspense, lazy, useCallback, useEffect, useMemo, useState } from "react";
import { api } from "../api";
import { cachedApi, getCached, invalidateCache } from "../cache";
import { BodyMap } from "../components/BodyMap";
import type { Muscle3DStat } from "../components/BodyMap3D";
import { HealthReadinessCard, type ReadinessApiResponse } from "../components/HealthReadinessCard";
import { Icon } from "../components/Icon";
import Modal from "../components/Modal";
import "../styles-exp.css";
import {
  VOLUME_POOL_MUSCLES,
  type JointDiscomfortItem,
  type JointSeverity,
  type RecoveryLog,
  type RecoverySummary7d,
  type TrainingCycle,
  type VolumePoolStat,
} from "../types";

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
  status: "fresh" | "ready" | "should-train" | "streak-risk" | "broken" | "rest";
  status_text: string;
  recent_parts_hit: { key: string; label: string }[];
  recommend_parts: { key: string; label: string; days_since: number }[];
  part_days_since?: Record<string, number>;
}
interface Weekly {
  this_week: { sessions: number; capacity_kg: number; sets: number; working_sets?: number };
  last_week: { sessions: number; capacity_kg: number; sets: number; working_sets?: number };
  delta: { sessions: number; capacity_kg: number; sets: number; working_sets?: number };
  radar: { key: string; label: string; value: number }[];
  week_start: string;
  week_end: string;
}
interface PRItem { motion_id: number; motion_name: string; date: string; pr_kg: number; previous_max_kg: number | null; delta_kg: number | null }
interface ChaseItem { motion_id: number; motion_name: string; peak_kg: number; next_milestone_kg: number; gap_kg: number; days: number; last_date: string }
interface PRData { new_prs: PRItem[]; new_pr_count: number; chase_list: ChaseItem[] }
interface Muscles3DData { today: string; week_start: string; muscles: Record<string, Muscle3DStat> }

type VolumePools7dField =
  | VolumePoolStat[]
  | {
      total_working_sets?: number;
      total_warmup_sets?: number;
      pools?: VolumePoolStat[];
    };

interface CCOverview {
  briefing: Briefing;
  weekly: Weekly;
  prs: PRData;
  muscles_3d?: Muscles3DData;
  active_cycle?: TrainingCycle | null;
  volume_pools_7d?: VolumePools7dField | null;
  recovery_7d?: RecoverySummary7d | null;
}

function normalizePools7d(raw: VolumePools7dField | null | undefined): {
  pools: VolumePoolStat[];
  totalWorkingSets: number | null;
} {
  if (!raw) return { pools: [], totalWorkingSets: null };
  if (Array.isArray(raw)) {
    const sum = raw.reduce((s, p) => s + (Number(p.direct_sets) || 0), 0);
    return { pools: raw, totalWorkingSets: sum > 0 ? sum : null };
  }
  const pools = Array.isArray(raw.pools) ? raw.pools : [];
  const totalWorkingSets =
    typeof raw.total_working_sets === "number"
      ? raw.total_working_sets
      : pools.length > 0
      ? pools.reduce((s, p) => s + (Number(p.direct_sets) || 0), 0)
      : null;
  return { pools, totalWorkingSets };
}

function sanitizeCalmStatus(statusText: string | undefined, daysSince: number | null): string {
  if (!statusText || /断档|状态在流失|掉肌肉|退步/.test(statusText)) {
    if (daysSince === null) return "建立循序渐进的周期节奏，高质量优先于盲目堆量";
    if (daysSince === 0) return "今日已完成训练 · 休息与恢复也是增肌的一部分";
    if (daysSince <= 2) return `距上次训练 ${daysSince} 天 · 恢复节奏正好`;
    return "休息与恢复也是增肌的一部分 · 身体已充分休整，随时可从容开练";
  }
  return statusText;
}

export default function CommandCenter({ onNavigate }: { onNavigate?: (path: string) => void }) {
  const [overview, setOverview] = useState<CCOverview | null>(() => getCached<CCOverview>("/api/cc/overview"));
  const [error, setError] = useState<string | null>(null);
  const [todayLog, setTodayLog] = useState<RecoveryLog | null>(null);
  const [checkinChecked, setCheckinChecked] = useState(false);
  const [showCheckin, setShowCheckin] = useState(false);
  const [readiness, setReadiness] = useState<ReadinessApiResponse | null>(null);

  const loadOverview = useCallback((force = false) => {
    return cachedApi<CCOverview>("/api/cc/overview", { ttlMs: 60_000, force })
      .then((d) => {
        setOverview(d);
        setError(null);
      })
      .catch((e) => {
        if (!getCached<CCOverview>("/api/cc/overview")) {
          setError(e?.message || "加载失败");
        }
      });
  }, []);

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

  const todayStr = overview?.briefing?.today;
  useEffect(() => {
    if (!todayStr) return;
    let cancelled = false;
    api<{ items?: RecoveryLog[] }>("/api/recovery/logs?days=2")
      .then((res) => {
        if (cancelled) return;
        const found = (res?.items || []).find((it) => it.date === todayStr) || null;
        setTodayLog(found);
      })
      .catch(() => {
        // Ignore gracefully if recovery endpoint is not yet populated
      })
      .finally(() => {
        if (!cancelled) setCheckinChecked(true);
      });
    return () => {
      cancelled = true;
    };
  }, [todayStr]);

  if (error) return <div className="err">{error}</div>;
  if (!overview) return <div className="loading">加载中…</div>;

  const {
    briefing: brief,
    weekly,
    prs,
    muscles_3d: muscles3D,
    active_cycle: activeCycle,
    volume_pools_7d: rawPools7d,
    recovery_7d: recovery7d,
  } = overview;

  const { pools: pools7d, totalWorkingSets: workingSets7d } = normalizePools7d(rawPools7d);
  const todayLogged = Boolean(todayLog || recovery7d?.today_logged);
  const nav = (p: string) => (onNavigate ? onNavigate(p) : (location.hash = p));
  const fitbitTodaySleep =
    readiness &&
    !readiness.is_fallback_yesterday &&
    readiness.date === brief.today &&
    readiness.metrics?.sleep?.totalMin &&
    readiness.metrics.sleep.totalMin > 0
      ? {
          hours: Math.round((readiness.metrics.sleep.totalMin / 60) * 10) / 10,
          efficiencyPct: readiness.metrics.sleep.efficiencyPct ?? null,
        }
      : null;

  return (
    <>
      {/* ============ Hero: 去焦虑化 · 周期与恢复优先 ============ */}
      <HeroBriefing
        brief={brief}
        activeCycle={activeCycle || null}
        recovery7d={recovery7d || null}
        onGoAI={() => nav("ai")}
        onGoPlans={() => nav("plans")}
        onOpenCheckin={() => setShowCheckin(true)}
      />

      {/* ============ 今日生理就绪度（Fitbit Air，含融合打卡入口） ============ */}
      <HealthReadinessCard
        checkinChecked={checkinChecked}
        todayLog={todayLog}
        todayLogged={todayLogged}
        onOpenCheckin={() => setShowCheckin(true)}
        onReadinessLoaded={setReadiness}
      />

      {/* ============ 10 秒恢复打卡条（无 Fitbit 数据时的降级独立入口） ============ */}
      {!readiness &&
        (checkinChecked && !todayLogged ? (
          <button type="button" className="exp-checkin-cta" onClick={() => setShowCheckin(true)}>
            <div>
              <div className="exp-checkin-cta-title">🌙 10 秒今日恢复打卡</div>
              <div className="exp-checkin-cta-sub">记录睡眠、压力、疲劳与关节状态，帮周期保持最佳恢复节奏</div>
            </div>
            <span className="exp-pill rir">去打卡 →</span>
          </button>
        ) : todayLogged ? (
          <button type="button" className="exp-checkin-done" onClick={() => setShowCheckin(true)}>
            <span>
              <b style={{ color: "var(--accent)" }}>✓ 今日恢复已打卡</b>
              {todayLog && (
                <span className="num" style={{ marginLeft: 8, color: "var(--text-3)" }}>
                  {todayLog.sleep_hours != null ? `睡眠 ${todayLog.sleep_hours}h` : ""}
                  {todayLog.fatigue_level != null ? ` · 疲劳 ${todayLog.fatigue_level}/5` : ""}
                  {todayLog.stress_level != null ? ` · 压力 ${todayLog.stress_level}/5` : ""}
                </span>
              )}
            </span>
            <span style={{ fontSize: 11, color: "var(--text-3)" }}>更新</span>
          </button>
        ) : null)}

      {/* ============ 本周报 ============ */}
      <WeeklyBlock
        weekly={weekly}
        workingSets7d={workingSets7d}
        targetWeeklySets={activeCycle?.target_weekly_sets ?? null}
        recovery7d={recovery7d || null}
      />

      {/* ============ PR 榜 ============ */}
      <PRBlock prs={prs} />

      {/* ============ 3D 肌肉 / 2D 人体图 / 部位平衡雷达 + 16 肌群有效组进度条 ============ */}
      <RadarBlock
        weekly={weekly}
        recommend={brief.recommend_parts}
        partDaysSince={brief.part_days_since}
        muscles3D={muscles3D?.muscles || {}}
        pools7d={pools7d}
        onTrainPart={(part) => nav("ai/" + encodeURIComponent(part))}
      />

      {showCheckin && (
        <RecoveryCheckinModal
          today={brief.today}
          initial={todayLog}
          fitbitSleep={fitbitTodaySleep}
          onClose={() => setShowCheckin(false)}
          onSaved={(saved) => {
            setTodayLog(saved);
            setShowCheckin(false);
            invalidateCache("/api/cc/overview");
            loadOverview(true);
          }}
        />
      )}

      <div style={{ height: 40 }} />
    </>
  );
}

// ---------- De-anxietized Hero ----------
function HeroBriefing({
  brief,
  activeCycle,
  recovery7d,
  onGoAI,
  onGoPlans,
  onOpenCheckin,
}: {
  brief: Briefing;
  activeCycle: TrainingCycle | null;
  recovery7d: RecoverySummary7d | null;
  onGoAI: () => void;
  onGoPlans: () => void;
  onOpenCheckin: () => void;
}) {
  const nextDay =
    activeCycle?.next_day ||
    (activeCycle?.days && activeCycle.next_day_index != null
      ? activeCycle.days.find((d) => d.day_index === activeCycle.next_day_index) || null
      : null);
  const isPlannedRest = nextDay?.day_type === "rest";
  const trainedToday = brief.days_since_last === 0;
  const isCalmRestMode = isPlannedRest || trainedToday;
  const currentRound = activeCycle ? (activeCycle.round_count || 0) + 1 : 1;

  const calmSub = isPlannedRest
    ? "休息与恢复也是增肌的一部分 — 补充睡眠与蛋白，让肌腱和神经系统充分回血"
    : trainedToday
    ? "今日已完成有效刺激 · 休息与恢复也是增肌的一部分，今晚早点睡"
    : sanitizeCalmStatus(brief.status_text, brief.days_since_last);

  return (
    <div className={`cc-hero ${isCalmRestMode ? "exp-hero-rest" : ""}`}>
      <div className="lab">TODAY · {formatDate(brief.today)}</div>

      {activeCycle && (
        <div className="exp-cycle-head">
          <span className={`exp-cycle-tag ${isPlannedRest ? "rest" : ""} num`}>
            当前周期 第{currentRound}轮
            {activeCycle.completed_days_in_round != null && activeCycle.train_days
              ? ` · ${activeCycle.completed_days_in_round}/${activeCycle.train_days} 练`
              : ""}
          </span>
          {activeCycle.split_label && <span className="exp-pill bio">{activeCycle.split_label}</span>}
          {activeCycle.name && (
            <span style={{ fontSize: 11.5, color: "var(--text-3)" }}>{activeCycle.name}</span>
          )}
        </div>
      )}

      <div className="cc-hero-title">
        {activeCycle ? (
          isPlannedRest ? (
            <>今日推荐 <em style={{ color: "#60c8ff" }}>计划休息日</em></>
          ) : trainedToday ? (
            <>今日已练 · <em>专注恢复</em></>
          ) : nextDay ? (
            <>今日推荐 <em>D{nextDay.day_index}</em> · {nextDay.title.replace(/^D\d+\s*[·\-]?\s*/i, "")}</>
          ) : (
            <>当前周期 <em>第 {currentRound} 轮</em> 进行中</>
          )
        ) : brief.days_since_last === null ? (
          <>开启你的<em>科学训练</em>周期</>
        ) : trainedToday ? (
          <>今日已完成 · <em>专注恢复</em></>
        ) : brief.days_since_last <= 2 ? (
          <>状态正好 · <em>从容开练</em></>
        ) : (
          <>已休整 <em>{brief.days_since_last}</em> 天 · 充分恢复</>
        )}
      </div>

      <div
        className="cc-hero-sub"
        style={{ color: isCalmRestMode ? "#8ad6ff" : "var(--text-2)" }}
      >
        {calmSub}
      </div>

      {recovery7d && recovery7d.days_logged > 0 && (
        <div className="exp-recovery-bar">
          <div className="exp-recovery-metrics">
            {recovery7d.avg_sleep_hours != null && (
              <span>近7天均睡 <b>{recovery7d.avg_sleep_hours.toFixed(1)}h</b></span>
            )}
            {recovery7d.avg_fatigue_level != null && (
              <span>疲劳 <b>{recovery7d.avg_fatigue_level.toFixed(1)}/5</b></span>
            )}
            {recovery7d.readiness_score != null && (
              <span>就绪度 <b style={{ color: "var(--accent)" }}>{Math.round(recovery7d.readiness_score)}</b></span>
            )}
          </div>
          {recovery7d.recent_joint_alerts && recovery7d.recent_joint_alerts.length > 0 && (
            <span className="exp-pill cost-medium">
              关注关节：{recovery7d.recent_joint_alerts.map((j) => j.joint).slice(0, 3).join("·")}
            </span>
          )}
        </div>
      )}

      {/* Calm positive milestones */}
      <div className="cc-hero-stats">
        <div className="cc-stat">
          <div className="cc-stat-n num">{brief.total_train_days}</div>
          <div className="cc-stat-l">累计训练天</div>
        </div>
        <div className="cc-stat">
          <div className="cc-stat-n num">{brief.current_streak}</div>
          <div className="cc-stat-l">近期节奏</div>
        </div>
        <div className="cc-stat">
          <div className="cc-stat-n num">{brief.longest_streak}</div>
          <div className="cc-stat-l">最长纪录</div>
        </div>
      </div>

      {nextDay && nextDay.priority_muscles && nextDay.priority_muscles.length > 0 && !isPlannedRest ? (
        <div className="cc-recommend">
          <div className="cc-recommend-lab">今日周期目标肌群</div>
          <div className="cc-recommend-parts">
            {nextDay.priority_muscles.map((m) => (
              <span key={m} className="cc-part-chip">{m}</span>
            ))}
          </div>
        </div>
      ) : brief.recommend_parts.length > 0 && !isPlannedRest ? (
        <div className="cc-recommend">
          <div className="cc-recommend-lab">充分恢复 · 可优先安排</div>
          <div className="cc-recommend-parts">
            {brief.recommend_parts.map((p) => (
              <span key={p.key} className="cc-part-chip">
                {p.label}<em>{p.days_since >= 999 ? "待激活" : `已休 ${p.days_since}天`}</em>
              </span>
            ))}
          </div>
        </div>
      ) : null}

      <div className="exp-hero-actions">
        {activeCycle ? (
          isPlannedRest ? (
            <>
              <button type="button" className="btn-g" style={{ flex: 1 }} onClick={onOpenCheckin}>
                🌙 记录今日恢复状态
              </button>
              <button type="button" className="btn-g" onClick={onGoPlans}>
                查看周期
              </button>
            </>
          ) : (
            <>
              <button type="button" className="btn-p" onClick={onGoPlans}>
                <Icon name="play" size={16} />
                {nextDay ? `前往周期 · 开练 D${nextDay.day_index}` : "查看当前周期"}
              </button>
              <button type="button" className="btn-g" onClick={onGoAI}>
                排单次课
              </button>
            </>
          )
        ) : (
          <button type="button" className="btn-p cc-cta" onClick={onGoAI}>
            <Icon name="bolt" size={16} />
            {trainedToday ? "查看或规划下次训练" : "开始今日训练"}
          </button>
        )}
      </div>
    </div>
  );
}

// ---------- Inline 10s Recovery Check-in Modal ----------
const CHECKIN_JOINTS = ["肩", "肘", "腕", "腰", "膝", "踝"] as const;

function suggestQualityFromEfficiency(eff: number | null | undefined): number {
  if (eff == null || !Number.isFinite(eff)) return 4;
  if (eff >= 92) return 5;
  if (eff >= 85) return 4;
  if (eff >= 75) return 3;
  return 2;
}

function RecoveryCheckinModal({
  today,
  initial,
  fitbitSleep,
  onClose,
  onSaved,
}: {
  today: string;
  initial: RecoveryLog | null;
  fitbitSleep?: { hours: number; efficiencyPct: number | null } | null;
  onClose: () => void;
  onSaved: (log: RecoveryLog) => void;
}) {
  const [sleepHours, setSleepHours] = useState<string>(() => {
    if (initial?.sleep_hours != null) return String(initial.sleep_hours);
    if (fitbitSleep) return String(fitbitSleep.hours);
    return "7.5";
  });
  const [sleepQuality, setSleepQuality] = useState<number>(() => {
    if (initial?.sleep_quality != null) return initial.sleep_quality;
    if (fitbitSleep) return suggestQualityFromEfficiency(fitbitSleep.efficiencyPct);
    return 4;
  });
  const [stressLevel, setStressLevel] = useState<number>(initial?.stress_level ?? 2);
  const [fatigueLevel, setFatigueLevel] = useState<number>(initial?.fatigue_level ?? 2);
  const [bodyweight, setBodyweight] = useState<string>(
    initial?.bodyweight_kg != null ? String(initial.bodyweight_kg) : "",
  );
  const [joints, setJoints] = useState<string[]>(() =>
    (initial?.joint_discomfort || []).filter((j) => j.severity !== "none").map((j) => j.joint),
  );
  const [jointSeverity, setJointSeverity] = useState<JointSeverity>(() => {
    const first = (initial?.joint_discomfort || []).find((j) => j.severity !== "none");
    return first?.severity || "mild";
  });
  const [cardioNote, setCardioNote] = useState<string>(initial?.cardio_note || "");
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const toggleJoint = (j: string) => {
    setJoints((prev) => (prev.includes(j) ? prev.filter((x) => x !== j) : [...prev, j]));
  };

  const submit = async () => {
    setSaving(true);
    setErr(null);
    const parsedSleep = sleepHours.trim() === "" ? null : Number(sleepHours);
    const parsedBw = bodyweight.trim() === "" ? null : Number(bodyweight);
    const jointList: JointDiscomfortItem[] = joints.map((joint) => ({
      joint,
      severity: jointSeverity,
    }));

    const payload = {
      date: today,
      sleep_hours: Number.isFinite(parsedSleep) ? parsedSleep : null,
      sleep_quality: sleepQuality,
      stress_level: stressLevel,
      fatigue_level: fatigueLevel,
      bodyweight_kg: Number.isFinite(parsedBw) ? parsedBw : null,
      soreness: initial?.soreness || [],
      joint_discomfort: jointList,
      cardio_note: cardioNote.trim() || null,
    };

    try {
      await api("/api/recovery/logs", {
        method: "POST",
        body: JSON.stringify(payload),
      });
      onSaved({ ...payload, updated_at: new Date().toISOString() });
    } catch (e: any) {
      setErr(e?.data?.message || e?.data?.error || e?.message || "保存失败");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal onClose={onClose}>
      <div style={{ marginBottom: 14 }}>
        <div className="lab" style={{ fontSize: 11, color: "var(--text-3)", letterSpacing: ".12em" }}>
          RECOVERY CHECK-IN · {today}
        </div>
        <h2 style={{ fontSize: 18, fontWeight: 650, marginTop: 4 }}>10 秒今日恢复打卡</h2>
        <div style={{ fontSize: 12, color: "var(--text-3)", marginTop: 3 }}>
          休息与恢复 ＞ 训练 ＞ 饮食 — 持续记录用于周期复盘与关节保护。
        </div>
      </div>

      <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
        <div className="exp-fb-row">
          <div className="exp-fb-label">
            <b>
              昨晚睡眠时长（小时）
              {fitbitSleep && <span className="gh-fitbit-tag">已同步 Fitbit Air</span>}
            </b>
            <span>
              {fitbitSleep
                ? `Fitbit 记录 ${fitbitSleep.hours}h${fitbitSleep.efficiencyPct != null ? ` · 效率 ${Math.round(fitbitSleep.efficiencyPct)}%` : ""}，可按体感微调`
                : "快捷点选或微调"}
            </span>
          </div>
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
            {["6", "7", "7.5", "8", "8.5"].map((h) => (
              <button
                key={h}
                type="button"
                className={`exp-joint-chip num ${sleepHours === h ? "ok-on" : ""}`}
                onClick={() => setSleepHours(h)}
              >
                {h}h
              </button>
            ))}
            {fitbitSleep && sleepHours !== String(fitbitSleep.hours) && (
              <button
                type="button"
                className="exp-joint-chip num"
                onClick={() => setSleepHours(String(fitbitSleep.hours))}
              >
                填入 Fitbit {fitbitSleep.hours}h
              </button>
            )}
            <input
              type="number"
              step="0.5"
              min={0}
              max={16}
              className="exp-mini-input num"
              style={{ width: 72 }}
              value={sleepHours}
              onChange={(e) => setSleepHours(e.target.value)}
            />
          </div>
        </div>

        <div className="exp-fb-row">
          <div className="exp-fb-label">
            <b>睡眠质量</b>
            <span>1 很差 · 5 极佳</span>
          </div>
          <div className="exp-scale-btns">
            {[1, 2, 3, 4, 5].map((n) => (
              <button
                key={n}
                type="button"
                className={`exp-scale-btn ${sleepQuality === n ? "on" : ""}`}
                onClick={() => setSleepQuality(n)}
              >
                {n}
              </button>
            ))}
          </div>
        </div>

        <div className="exp-fb-row">
          <div className="exp-fb-label">
            <b>生活 / 工作压力</b>
            <span>1 轻松 · 5 高压</span>
          </div>
          <div className="exp-scale-btns">
            {[1, 2, 3, 4, 5].map((n) => (
              <button
                key={n}
                type="button"
                className={`exp-scale-btn ${
                  stressLevel === n ? (n >= 5 ? "on-danger" : n >= 4 ? "on-warn" : "on") : ""
                }`}
                onClick={() => setStressLevel(n)}
              >
                {n}
              </button>
            ))}
          </div>
        </div>

        <div className="exp-fb-row">
          <div className="exp-fb-label">
            <b>全身疲劳感</b>
            <span>1 精力充沛 · 5 极度疲劳</span>
          </div>
          <div className="exp-scale-btns">
            {[1, 2, 3, 4, 5].map((n) => (
              <button
                key={n}
                type="button"
                className={`exp-scale-btn ${
                  fatigueLevel === n ? (n >= 5 ? "on-danger" : n >= 4 ? "on-warn" : "on") : ""
                }`}
                onClick={() => setFatigueLevel(n)}
              >
                {n}
              </button>
            ))}
          </div>
        </div>

        <div className="exp-fb-row">
          <div className="exp-fb-label">
            <b>肌腱 / 关节状态</b>
            <span>可多选</span>
          </div>
          <div className="exp-joint-chips">
            <button
              type="button"
              className={`exp-joint-chip ${joints.length === 0 ? "ok-on" : ""}`}
              onClick={() => setJoints([])}
            >
              无不适
            </button>
            {CHECKIN_JOINTS.map((j) => (
              <button
                key={j}
                type="button"
                className={`exp-joint-chip ${
                  joints.includes(j) ? (jointSeverity === "severe" ? "bad-on" : "warn-on") : ""
                }`}
                onClick={() => toggleJoint(j)}
              >
                {j}
              </button>
            ))}
          </div>
          {joints.length > 0 && (
            <div style={{ display: "flex", gap: 6, marginTop: 4 }}>
              {(
                [
                  { v: "mild", label: "轻微紧绷" },
                  { v: "moderate", label: "中度不适" },
                  { v: "severe", label: "明显疼痛" },
                ] as { v: JointSeverity; label: string }[]
              ).map((opt) => (
                <button
                  key={opt.v}
                  type="button"
                  className={`exp-joint-chip ${
                    jointSeverity === opt.v ? (opt.v === "severe" ? "bad-on" : "warn-on") : ""
                  }`}
                  onClick={() => setJointSeverity(opt.v)}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          )}
        </div>

        <div style={{ display: "grid", gridTemplateColumns: "110px 1fr", gap: 8 }}>
          <div className="exp-field">
            <label>晨重 kg（选填）</label>
            <input
              type="number"
              step="0.1"
              className="exp-mini-input num"
              placeholder="如 72.5"
              value={bodyweight}
              onChange={(e) => setBodyweight(e.target.value)}
            />
          </div>
          <div className="exp-field">
            <label>额外有氧 / 备注（选填）</label>
            <input
              type="text"
              className="exp-mini-input"
              placeholder="例如：慢跑30分、下背轻微酸"
              value={cardioNote}
              onChange={(e) => setCardioNote(e.target.value.slice(0, 120))}
            />
          </div>
        </div>

        {err && <div className="err">{err}</div>}

        <button type="button" className="btn-p" style={{ height: 46 }} onClick={submit} disabled={saving}>
          <Icon name="check" size={16} />
          {saving ? "保存中…" : "保存今日恢复打卡"}
        </button>
      </div>
    </Modal>
  );
}

// ---------- 周报 ----------
function WeeklyBlock({
  weekly,
  workingSets7d,
  targetWeeklySets,
  recovery7d,
}: {
  weekly: Weekly;
  workingSets7d: number | null;
  targetWeeklySets: number | null;
  recovery7d: RecoverySummary7d | null;
}) {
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

  const displayWorkingSets = weekly.this_week.working_sets ?? workingSets7d ?? weekly.this_week.sets;
  const hasEffectiveSets = weekly.this_week.working_sets != null || workingSets7d != null;

  return (
    <>
      <div className="slabel">本周报 THIS WEEK</div>
      <div className="wk-grid">
        <div className="wk-cell">
          <div className="wk-n num">
            {Math.round(displayWorkingSets)}
            {targetWeeklySets ? <em>/{targetWeeklySets}</em> : null}
          </div>
          <div className="wk-l">{hasEffectiveSets ? "有效正式组" : "总组数"}</div>
          {targetWeeklySets ? (
            <span className="wk-delta up">
              完成 {Math.min(100, Math.round((displayWorkingSets / Math.max(1, targetWeeklySets)) * 100))}%
            </span>
          ) : (
            deltaBadge(weekly.delta.working_sets ?? weekly.delta.sets, "组")
          )}
        </div>
        <div className="wk-cell">
          <div className="wk-n num">{weekly.this_week.sessions}</div>
          <div className="wk-l">训练次数</div>
          {deltaBadge(weekly.delta.sessions, "次")}
        </div>
        <div className="wk-cell">
          {recovery7d && recovery7d.days_logged > 0 && recovery7d.avg_sleep_hours != null ? (
            <>
              <div className="wk-n num">{recovery7d.avg_sleep_hours.toFixed(1)}<em>h</em></div>
              <div className="wk-l">周均睡眠</div>
              <span className="wk-delta zero">
                疲劳 {recovery7d.avg_fatigue_level != null ? `${recovery7d.avg_fatigue_level.toFixed(1)}/5` : "—"}
              </span>
            </>
          ) : (
            <>
              <div className="wk-n num">{(weekly.this_week.capacity_kg / 1000).toFixed(1)}<em>t</em></div>
              <div className="wk-l">训练容量</div>
              {deltaBadge(Math.round(weekly.delta.capacity_kg / 100) / 10, "t")}
            </>
          )}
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
          <div style={{ fontSize: 13, color: "var(--text-3)" }}>本月还没破 PR，稳扎稳打推进双进展！</div>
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

// ---------- 3D 肌肉 / 2D 人体图 / 部位雷达 + 16 肌群有效组进度条 ----------
function RadarBlock({
  weekly,
  recommend,
  partDaysSince,
  muscles3D,
  pools7d,
  onTrainPart,
}: {
  weekly: Weekly;
  recommend: Briefing["recommend_parts"];
  partDaysSince?: Record<string, number>;
  muscles3D: Record<string, Muscle3DStat>;
  pools7d: VolumePoolStat[];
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
                {rings.map((ring, ri) => (
                  <polygon
                    key={ri}
                    points={ring.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(" ")}
                    fill="none"
                    stroke="rgba(255,255,255,.08)"
                    strokeWidth="1"
                  />
                ))}
                {parts.map((_, i) => {
                  const [x, y] = point(i, R);
                  return <line key={i} x1={cx} y1={cy} x2={x} y2={y} stroke="rgba(255,255,255,.06)" strokeWidth="1" />;
                })}
                <polygon
                  points={dataPolygon.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(" ")}
                  fill="rgba(205,255,87,.22)"
                  stroke="var(--accent)"
                  strokeWidth="2"
                />
                {dataPolygon.map(([x, y], i) => (
                  <circle key={i} cx={x} cy={y} r={parts[i].value > 0 ? 3 : 0} fill="var(--accent)" />
                ))}
                {parts.map((p, i) => {
                  const [lx, ly] = point(i, R + 22);
                  return (
                    <text
                      key={p.key}
                      x={lx}
                      y={ly}
                      textAnchor="middle"
                      dominantBaseline="middle"
                      fill={p.value > 0 ? "var(--text)" : "var(--text-3)"}
                      fontSize="11"
                      fontWeight={p.value > 0 ? 600 : 400}
                    >
                      {p.label}
                    </text>
                  );
                })}
              </svg>
            </div>
          )}
        </>
      )}

      {pools7d.length > 0 && <VolumePoolsProgressStrip pools={pools7d} />}

      {recommend.length > 0 && total > 0 && (
        <div className="cc-radar-tip">
          <Icon name="bolt" size={14} />
          休整最久：<b>{recommend[0].label}</b>（{recommend[0].days_since >= 999 ? "待激活" : `已休 ${recommend[0].days_since} 天`}），可按周期安排刺激
        </div>
      )}
    </>
  );
}

// ---------- 16-Muscle Weekly Effective Sets Progress Strip ----------
function VolumePoolsProgressStrip({ pools }: { pools: VolumePoolStat[] }) {
  const [onlyActive, setOnlyActive] = useState(false);

  const ordered = useMemo(() => {
    const byName = new Map(pools.map((p) => [p.muscle, p]));
    const full: VolumePoolStat[] = VOLUME_POOL_MUSCLES.map(
      (m) =>
        byName.get(m) || {
          muscle: m,
          direct_sets: 0,
          indirect_sets: 0,
          weekly_avg_direct: 0,
          weekly_avg_indirect: 0,
          frequency_days: 0,
        },
    );
    return onlyActive ? full.filter((p) => p.direct_sets > 0 || p.indirect_sets > 0) : full;
  }, [pools, onlyActive]);

  const maxScale = useMemo(() => {
    const peak = ordered.reduce((m, p) => {
      const total = (p.direct_sets || 0) + (p.indirect_sets || 0);
      const target = p.target_weekly_sets || p.explore_range?.[1] || 0;
      return Math.max(m, total, target);
    }, 12);
    return Math.max(12, Math.ceil(peak / 2) * 2);
  }, [ordered]);

  return (
    <div className="exp-pool-card">
      <div className="exp-pool-head">
        <b>16 肌群近 7 天有效组数</b>
        <button
          type="button"
          className="exp-alt-toggle"
          onClick={() => setOnlyActive((v) => !v)}
        >
          {onlyActive ? "显示全部 16 肌群" : "仅看已刺激"}
        </button>
      </div>
      <div className="exp-pool-legend">
        <span><i style={{ background: "var(--accent)" }} />直接正式组</span>
        <span><i style={{ background: "rgba(205,255,87,.35)" }} />间接刺激 (0.5×)</span>
        <span><i style={{ background: "rgba(255,255,255,.55)", width: 2 }} />目标线</span>
      </div>

      {ordered.length === 0 ? (
        <div style={{ fontSize: 12, color: "var(--text-3)", padding: "8px 0" }}>近 7 天暂无有效正式组记录</div>
      ) : (
        <div className="exp-pool-grid">
          {ordered.map((p) => {
            const direct = Number(p.direct_sets) || 0;
            const indirect = Number(p.indirect_sets) || 0;
            const target = p.target_weekly_sets ?? p.explore_range?.[1] ?? null;
            const directPct = Math.min(100, (direct / maxScale) * 100);
            const indirectPct = Math.min(100 - directPct, (indirect / maxScale) * 100);
            const targetPct = target && target > 0 ? Math.min(98, (target / maxScale) * 100) : null;
            const isOver = target ? direct > target * 1.25 : direct > 16;
            const isHit = target ? direct >= target * 0.8 && !isOver : direct >= 6;

            return (
              <div key={p.muscle} className="exp-pool-row">
                <div className="exp-pool-row-top">
                  <span className="exp-pool-name">{p.muscle}</span>
                  <span className="exp-pool-val num">
                    <b className={isOver ? "over" : isHit ? "hit" : ""}>{round1(direct)}</b>
                    {indirect > 0 ? `+${round1(indirect)}` : ""}
                    {target ? ` / ${target}组` : " 组"}
                  </span>
                </div>
                <div className="exp-pool-track">
                  <div
                    className={`exp-pool-direct ${isOver ? "over" : ""}`}
                    style={{ width: `${directPct}%` }}
                  />
                  {indirect > 0 && (
                    <div
                      className="exp-pool-indirect"
                      style={{ width: `${indirectPct}%` }}
                    />
                  )}
                  {targetPct !== null && (
                    <div className="exp-pool-target-tick" style={{ left: `${targetPct}%` }} />
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function round1(n: number): string {
  const v = Math.round(n * 10) / 10;
  return Number.isInteger(v) ? String(v) : v.toFixed(1);
}

function formatDate(d: string): string {
  const [y, m, day] = d.split("-");
  const dt = new Date(Number(y), Number(m) - 1, Number(day));
  const weekday = "日一二三四五六"[dt.getDay()];
  return `${m}月${day}日 · 星期${weekday}`;
}

