import { useCallback, useEffect, useMemo, useState } from "react";
import { api } from "../api";
import { invalidateCache } from "../cache";
import { Icon } from "../components/Icon";
import Modal from "../components/Modal";
import type {
  CycleContext,
  CycleDay,
  CycleReviewDiagnosis,
  CycleReviewResponse,
  CycleValidationReport,
  DiagnosisCase,
  PlanItem,
  TrainingCycle,
  WorkoutPlanDetail,
} from "../types";
import { PlanRunner } from "./PlanRunner";
import { TrainingProfileView } from "./TrainingProfile";
import { CycleImportModal } from "./cycle/CycleImportModal";
import { PromptExportModal } from "./cycle/PromptExportModal";
import { SplitMatrixView } from "./cycle/SplitMatrixView";

const LENGTH_TEXT: Record<string, string> = {
  lengthened: "拉长位",
  mid: "中间位",
  shortened: "缩短位",
  mixed: "复合位",
};

const COST_TEXT: Record<string, string> = {
  low: "低恢复成本",
  medium: "中恢复成本",
  high: "高恢复成本",
};

const CASE_LABELS: Record<DiagnosisCase, { title: string; hint: string }> = {
  A: { title: "情况 A · 持续进步且恢复良好", hint: "建议保持当前容量不变，继续渐进超负荷" },
  B: { title: "情况 B · 进度停滞但恢复充分", hint: "先核查饮食/睡眠/技术/RIR，稳定后可 +1~2 组/周" },
  C: { title: "情况 C · 局部恢复不足", hint: "建议 −1~2 组/周，拉长间隔或换低损伤动作" },
  D: { title: "情况 D · 全身恢复不足", hint: "建议插入 1 周减量周 (Deload，正式组降 40–50%)" },
  E: { title: "情况 E · 肌腱或关节持续不适", hint: "替换高关节负荷动作；连续 ≥2 轮持续痛请及时就医评估" },
};

const CASE_B_CHECKLIST = [
  "过去 2–3 周热量与蛋白质摄入稳定，无明显断档",
  "睡眠时长与质量基本稳定，无长期严重熬夜",
  "动作轨迹与离心控制稳定，未因借力掩盖停滞",
  "目标 RIR (1–2) 接近真实力竭余量，未明显留力",
  "所有训练组均完整记录（含超猩与自训）",
];

function isWorkingItem(item: PlanItem, modName?: string): boolean {
  if (item.set_type === "warmup" || item.set_type === "other") return false;
  if (item.set_type === "working" || item.set_type === "dropset" || item.set_type === "superset") return true;
  if (/(热身|准备|激活|恢复|拉伸|放松)/.test(modName || "")) return false;
  return true;
}

function countDayWorkingSets(day: CycleDay): number {
  let sum = 0;
  for (const mod of day.modules || []) {
    for (const item of mod.items || []) {
      if (isWorkingItem(item, mod.name)) {
        sum += Math.max(0, Number(item.sets) || 0);
      }
    }
  }
  return sum > 0 ? sum : Number(day.working_sets) || 0;
}

function normalizeCycleDetail(raw: any): TrainingCycle | null {
  if (!raw) return null;
  const base = raw.cycle || raw;
  if (!base || typeof base.id !== "number") return null;
  const daysRaw = Array.isArray(raw.days) ? raw.days : Array.isArray(base.days) ? base.days : [];
  const days: CycleDay[] = daysRaw.map((d: any) => ({
    id: d.id,
    cycle_id: d.cycle_id ?? base.id,
    day_index: Number(d.day_index),
    day_type: d.day_type === "rest" ? "rest" : "train",
    title: String(d.title || `D${d.day_index}`),
    priority_muscles: Array.isArray(d.priority_muscles) ? d.priority_muscles : [],
    estimated_duration_min: d.estimated_duration_min ?? null,
    workout_plan_id: d.workout_plan_id ?? null,
    modules: Array.isArray(d.modules) ? d.modules : [],
    working_sets: d.working_sets,
    completed_in_current_round: Boolean(d.completed_in_current_round),
  }));
  const matrix = raw.matrix ?? base.matrix ?? null;
  const musclePools =
    raw.muscle_pools ??
    base.muscle_pools ??
    (Array.isArray(matrix) ? matrix : matrix?.muscle_pools) ??
    [];
  return {
    ...base,
    days,
    matrix,
    muscle_pools: musclePools,
    validation: raw.validation ?? base.validation ?? null,
    adjustment_logs: raw.adjustment_logs ?? base.adjustment_logs ?? [],
    next_day_index: raw.next_day_index ?? base.next_day_index ?? null,
    completed_days_in_round: raw.completed_days_in_round ?? base.completed_days_in_round ?? 0,
  };
}

export function CycleWorkspace({ mode = "full" }: { mode?: "full" | "ai-collab" }) {
  const [cycles, setCycles] = useState<TrainingCycle[]>([]);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [detail, setDetail] = useState<TrainingCycle | null>(null);
  const [loading, setLoading] = useState(true);
  const [detailLoading, setDetailLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Expanded day cards & active runner
  const [expandedDay, setExpandedDay] = useState<number | null>(null);
  const [running, setRunning] = useState<{ plan: WorkoutPlanDetail; ctx: CycleContext } | null>(null);
  const [openingDay, setOpeningDay] = useState<number | null>(null);

  // Modals
  const [showExport, setShowExport] = useState(false);
  const [showImport, setShowImport] = useState(false);
  const [showProfile, setShowProfile] = useState<"profile" | "recovery" | null>(null);
  const [showReview, setShowReview] = useState(false);
  const [revalidating, setRevalidating] = useState(false);

  const loadList = useCallback(async (preferredId?: number | null) => {
    setLoading(true);
    setError(null);
    try {
      const res = await api<{ items?: TrainingCycle[]; cycles?: TrainingCycle[]; active?: TrainingCycle | null }>(
        "/api/cycles",
      );
      const list = res?.items || res?.cycles || [];
      setCycles(list);
      const activeId =
        preferredId ??
        res?.active?.id ??
        list.find((c) => c.status === "active")?.id ??
        list[0]?.id ??
        null;
      setSelectedId(activeId);
      if (!activeId) setDetail(null);
    } catch (e: any) {
      setError(e?.message || "加载训练周期失败");
    } finally {
      setLoading(false);
    }
  }, []);

  const loadDetail = useCallback(async (id: number) => {
    setDetailLoading(true);
    setError(null);
    try {
      const res = await api<any>(`/api/cycles/${id}`);
      const norm = normalizeCycleDetail(res);
      setDetail(norm);
    } catch (e: any) {
      setError(e?.message || "加载周期详情失败");
    } finally {
      setDetailLoading(false);
    }
  }, []);

  useEffect(() => {
    loadList();
  }, [loadList]);

  useEffect(() => {
    if (selectedId != null) {
      loadDetail(selectedId);
    }
  }, [selectedId, loadDetail]);

  const sortedDays = useMemo(
    () => [...(detail?.days || [])].sort((a, b) => a.day_index - b.day_index),
    [detail?.days],
  );

  const suggestedDayIndex = useMemo(() => {
    if (detail?.next_day_index != null) return detail.next_day_index;
    const firstUncompleted = sortedDays.find((d) => d.day_type === "train" && !d.completed_in_current_round);
    return firstUncompleted?.day_index ?? sortedDays[0]?.day_index ?? null;
  }, [detail?.next_day_index, sortedDays]);

  const startDayTraining = async (day: CycleDay) => {
    if (!detail) return;
    setOpeningDay(day.day_index);
    setError(null);
    const ctx: CycleContext = {
      cycleId: detail.id,
      dayIndex: day.day_index,
      round: (detail.round_count || 0) + 1,
      cycleName: detail.name,
      dayTitle: day.title,
    };
    try {
      let plan: WorkoutPlanDetail;
      if (day.workout_plan_id) {
        plan = await api<WorkoutPlanDetail>(`/api/plans/${day.workout_plan_id}`);
        api(`/api/plans/${day.workout_plan_id}/use`, { method: "POST" }).catch(() => {});
      } else {
        plan = {
          id: 0,
          name: `${detail.name} · ${day.title}`,
          stage: "P3",
          stage_name: "容量切割周期",
          goal_parts: day.priority_muscles || [],
          duration_min: day.estimated_duration_min ?? 60,
          source: "cycle_import",
          modules: day.modules || [],
        };
      }
      setRunning({ plan, ctx });
    } catch (e: any) {
      setError(e?.message || "无法打开该日训练计划");
    } finally {
      setOpeningDay(null);
    }
  };

  const activateCycle = async (id: number) => {
    try {
      await api(`/api/cycles/${id}/activate`, { method: "POST" });
      invalidateCache("/api/cycles");
      invalidateCache("/api/cc/");
      await loadList(id);
      await loadDetail(id);
    } catch (e: any) {
      setError(e?.message || "切换活跃周期失败");
    }
  };

  const renameCycle = async () => {
    if (!detail) return;
    const nextName = prompt("重命名当前周期", detail.name);
    if (!nextName || nextName.trim() === detail.name) return;
    try {
      await api(`/api/cycles/${detail.id}`, {
        method: "PATCH",
        body: JSON.stringify({ name: nextName.trim() }),
      });
      await loadList(detail.id);
      await loadDetail(detail.id);
    } catch (e: any) {
      setError(e?.message || "修改名称失败");
    }
  };

  const deleteCycle = async () => {
    if (!detail) return;
    if (!confirm(`确定删除训练周期「${detail.name}」？此操作不可撤销。`)) return;
    try {
      await api(`/api/cycles/${detail.id}`, { method: "DELETE" });
      invalidateCache("/api/cycles");
      invalidateCache("/api/cc/");
      setDetail(null);
      setSelectedId(null);
      await loadList(null);
    } catch (e: any) {
      setError(e?.message || "删除失败");
    }
  };

  const revalidateCycle = async () => {
    if (!detail) return;
    setRevalidating(true);
    try {
      const payload = {
        schema_version: "1.0",
        cycle: {
          name: detail.name,
          split_label: detail.split_label,
          train_days: detail.train_days,
          rest_days: detail.rest_days,
          target_weekly_working_sets: detail.target_weekly_sets,
          notes: detail.notes,
        },
        muscle_pools: detail.muscle_pools || [],
        days: sortedDays.map((d) => ({
          day_index: d.day_index,
          day_type: d.day_type,
          title: d.title,
          priority_muscles: d.priority_muscles || [],
          estimated_duration_min: d.estimated_duration_min ?? 60,
          modules: d.modules || [],
        })),
      };
      const res = await api<{ validation: CycleValidationReport }>("/api/cycles/validate", {
        method: "POST",
        body: JSON.stringify({ payload }),
      });
      if (res?.validation) {
        setDetail((prev) => (prev ? { ...prev, validation: res.validation } : prev));
      }
    } catch (e: any) {
      setError(e?.message || "校验失败");
    } finally {
      setRevalidating(false);
    }
  };

  if (running) {
    return (
      <PlanRunner
        plan={running.plan}
        cycleContext={running.ctx}
        onBack={() => {
          setRunning(null);
          if (selectedId != null) loadDetail(selectedId);
          loadList(selectedId);
        }}
      />
    );
  }

  return (
    <div style={{ marginTop: 14 }}>
      {mode === "ai-collab" && (
        <div className="hero" style={{ marginTop: 16, marginBottom: 18 }}>
          <div className="lab">AI COLLAB · 零 NEURONS 周期容量切割</div>
          <div className="big" style={{ fontSize: 34, lineHeight: 1.18 }}>
            高频容量切割<em>工作台</em>
          </div>
          <p>
            融合超猩历史与 16 解剖肌群容量池，一键导出预填充 7水 Prompt 给外部旗舰大模型规划，再通过 JSON 一键校验导入开练。
          </p>
        </div>
      )}

      {error && <div className="err">{error}</div>}
      {loading && <div className="loading">加载训练周期中…</div>}

      {/* Empty state: clean 3-step onboarding */}
      {!loading && cycles.length === 0 && (
        <div className="vol-card accent">
          <div className="vol-title" style={{ fontSize: 17 }}>开启你的首个科学容量切割周期</div>
          <div className="vol-sub" style={{ marginTop: 6 }}>
            以「恢复优先 · 高频小容量 · 生物力学互补 · 3–4 周期动态调容」为核心，无缝融合你的超猩私教与自训数据。
          </div>

          <div className="vol-kpis" style={{ marginTop: 14 }}>
            <div className="vol-kpi">
              <div className="vol-kpi-k">STEP 1</div>
              <div style={{ fontSize: 13, fontWeight: 600, marginTop: 4 }}>完善档案与 16 肌群</div>
              <div style={{ fontSize: 11.5, color: "var(--text-3)", marginTop: 3 }}>设定节奏、上限与优先级</div>
            </div>
            <div className="vol-kpi">
              <div className="vol-kpi-k">STEP 2</div>
              <div style={{ fontSize: 13, fontWeight: 600, marginTop: 4 }}>导出预填充 Prompt</div>
              <div style={{ fontSize: 11.5, color: "var(--text-3)", marginTop: 3 }}>自动带入90天超猩历史</div>
            </div>
            <div className="vol-kpi">
              <div className="vol-kpi-k">STEP 3</div>
              <div style={{ fontSize: 13, fontWeight: 600, marginTop: 4 }}>JSON 一键导入</div>
              <div style={{ fontSize: 11.5, color: "var(--text-3)", marginTop: 3 }}>6项校验 + 生成 D1–Dn</div>
            </div>
          </div>

          <div className="vol-cta-grid cols-3">
            <button type="button" className="vol-btn primary" onClick={() => setShowExport(true)}>
              <Icon name="copy" size={15} />
              导出预填充 Prompt
            </button>
            <button type="button" className="vol-btn" onClick={() => setShowImport(true)}>
              <Icon name="bolt" size={15} />
              JSON 一键导入
            </button>
            <button type="button" className="vol-btn" onClick={() => setShowProfile("profile")}>
              <Icon name="set" size={15} />
              编辑档案 / 恢复
            </button>
          </div>
        </div>
      )}

      {/* Active Cycle Header & Controls */}
      {!loading && detail && (
        <>
          <div className="vol-card accent">
            <div className="vol-head">
              <div style={{ flex: 1, minWidth: 180 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap", marginBottom: 6 }}>
                  <span className={`vol-badge ${detail.status === "active" ? "acc" : "muted"}`}>
                    {detail.status === "active" ? "当前活跃周期" : "已归档周期"}
                  </span>
                  {detail.split_label && <span className="vol-badge num">{detail.split_label}</span>}
                  <span className="vol-badge num">已完成 {detail.round_count || 0} 轮</span>
                </div>
                <div className="vol-title" style={{ fontSize: 18 }}>{detail.name}</div>
                {detail.notes && <div className="vol-sub">{detail.notes}</div>}
              </div>

              <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                {detail.status !== "active" && (
                  <button type="button" className="vol-btn sm primary" onClick={() => activateCycle(detail.id)}>
                    设为活跃
                  </button>
                )}
                <button type="button" className="icon-btn" style={{ height: 34, width: 34, borderRadius: 9 }} onClick={renameCycle} title="重命名">
                  <Icon name="edit" size={15} />
                </button>
                <button type="button" className="icon-btn red" style={{ height: 34, width: 34, borderRadius: 9 }} onClick={deleteCycle} title="删除周期">
                  <Icon name="trash" size={15} />
                </button>
              </div>
            </div>

            {cycles.length > 1 && (
              <div style={{ marginTop: 12 }}>
                <select
                  className="vol-select"
                  value={selectedId ?? ""}
                  onChange={(e) => setSelectedId(Number(e.target.value))}
                >
                  {cycles.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.status === "active" ? "★ [活跃] " : ""}
                      {c.name} ({c.split_label || `${c.train_days}练${c.rest_days}休`} · {c.round_count}轮)
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div className="vol-kpis cols-4">
              <div className="vol-kpi">
                <div className="vol-kpi-k">分化节奏</div>
                <div className="vol-kpi-v acc num">
                  {detail.train_days}练{detail.rest_days}休
                </div>
              </div>
              <div className="vol-kpi">
                <div className="vol-kpi-k">周期轮次</div>
                <div className="vol-kpi-v num">
                  第 {(detail.round_count || 0) + 1}
                  <small>轮</small>
                </div>
              </div>
              <div className="vol-kpi">
                <div className="vol-kpi-k">周目标组数</div>
                <div className="vol-kpi-v num">
                  {detail.target_weekly_sets ?? "—"}
                  <small>组</small>
                </div>
              </div>
              <div className="vol-kpi">
                <div className="vol-kpi-k">本轮进度</div>
                <div className="vol-kpi-v num">
                  {detail.completed_days_in_round ?? 0}
                  <small>/ {detail.train_days}练</small>
                </div>
              </div>
            </div>

            {/* Primary CTA Bar */}
            <div className="vol-cta-grid cols-4">
              <button type="button" className="vol-btn primary" onClick={() => setShowExport(true)}>
                <Icon name="copy" size={14} />
                导出预填充 Prompt
              </button>
              <button type="button" className="vol-btn" onClick={() => setShowImport(true)}>
                <Icon name="bolt" size={14} />
                JSON 一键导入
              </button>
              <button type="button" className="vol-btn" onClick={() => setShowProfile("profile")}>
                <Icon name="set" size={14} />
                编辑档案/恢复
              </button>
              <button
                type="button"
                className={`vol-btn ${(detail.round_count || 0) >= 3 ? "warn" : ""}`}
                onClick={() => setShowReview(true)}
              >
                <Icon name="chart" size={14} />
                3–4轮复盘调容
              </button>
            </div>
          </div>

          {detailLoading && <div className="loading">刷新周期详情…</div>}

          {/* D1-Dn Day Cards */}
          <div className="slabel" style={{ marginTop: 22 }}>
            每日安排 SPLIT DAYS
            <span className="slabel-extra num">{sortedDays.length} 天循环</span>
          </div>

          <div className="vol-days-list">
            {sortedDays.map((day) => {
              const isToday = day.day_index === suggestedDayIndex;
              const isRest = day.day_type === "rest";
              const isExpanded = expandedDay === day.day_index;
              const workSets = countDayWorkingSets(day);
              const overCap = workSets > 18;

              return (
                <div
                  key={day.day_index}
                  id={`cycle-day-${day.day_index}`}
                  className={`vol-day-card ${isToday ? "today" : ""} ${isRest ? "rest" : ""} ${
                    day.completed_in_current_round ? "done" : ""
                  }`}
                >
                  <div className="vol-day-top">
                    <span className="vol-day-idx">D{day.day_index}</span>
                    <span className="vol-day-title">{day.title}</span>
                    {isToday && !isRest && <span className="vol-badge acc">今日推荐</span>}
                    {isRest && <span className="vol-badge muted">计划休息日</span>}
                    {day.completed_in_current_round && (
                      <span className="vol-badge acc">
                        <Icon name="check" size={11} />本轮已练
                      </span>
                    )}
                  </div>

                  {isRest ? (
                    <div className="vol-day-meta" style={{ color: "var(--text-2)" }}>
                      休息与恢复也是增肌的一部分 · 建议保证充足睡眠、轻度步行与关节放松，不必因休息日产生愧疚感。
                    </div>
                  ) : (
                    <>
                      <div className="vol-day-meta">
                        {(day.priority_muscles || []).map((m) => (
                          <span key={m} className="tag acc">
                            {m}
                          </span>
                        ))}
                        <span className={`vol-badge num ${overCap ? "warn" : ""}`}>
                          正式 {workSets} 组{overCap ? " · 偏高" : ""}
                        </span>
                        {day.estimated_duration_min ? (
                          <span className="num">约 {day.estimated_duration_min} min</span>
                        ) : null}
                      </div>

                      {isExpanded && (day.modules || []).length > 0 && (
                        <div className="vol-day-ex-list">
                          {(day.modules || []).map((mod, mIdx) => (
                            <div key={mIdx}>
                              <div
                                style={{
                                  fontSize: 11,
                                  letterSpacing: "0.08em",
                                  color: "var(--text-3)",
                                  margin: "4px 0 6px",
                                  fontWeight: 600,
                                }}
                              >
                                {mod.name}
                              </div>
                              {(mod.items || []).map((item, iIdx) => {
                                const warm = !isWorkingItem(item, mod.name);
                                const cost = item.recovery_cost || item.recovery_cost_tier;
                                const repsText = item.reps_range
                                  ? Array.isArray(item.reps_range)
                                    ? `${item.reps_range[0]}–${item.reps_range[1]}次`
                                    : `${item.reps_range}次`
                                  : item.reps
                                    ? `${item.reps}次`
                                    : item.duration_s
                                      ? `${item.duration_s}s`
                                      : "";
                                return (
                                  <div key={iIdx} className={`vol-day-ex-item ${warm ? "warmup" : ""}`}>
                                    <div style={{ minWidth: 0, flex: 1 }}>
                                      <div style={{ fontWeight: 550 }}>
                                        {warm && (
                                          <span className="vol-badge muted" style={{ marginRight: 6, fontSize: 10 }}>
                                            热身
                                          </span>
                                        )}
                                        {item.name}
                                      </div>
                                      <div style={{ display: "flex", gap: 4, flexWrap: "wrap", marginTop: 4 }}>
                                        {item.target_muscle && <span className="tag">{item.target_muscle}</span>}
                                        {item.muscle_length_bias && (
                                          <span className="tag acc">
                                            {LENGTH_TEXT[item.muscle_length_bias] || item.muscle_length_bias}
                                          </span>
                                        )}
                                        {cost && <span className="tag">{COST_TEXT[cost] || cost}</span>}
                                        {(item.rir ?? item.target_rir) != null && (
                                          <span className="tag num">RIR {item.rir ?? item.target_rir}</span>
                                        )}
                                      </div>
                                    </div>
                                    <div className="num" style={{ textAlign: "right", color: "var(--text-2)", flexShrink: 0 }}>
                                      <b>{item.sets} 组</b>
                                      {item.unilateral ? <div style={{ fontSize: 10.5 }}>每侧{item.sets}组</div> : null}
                                      {repsText && <div style={{ fontSize: 11, color: "var(--text-3)" }}>{repsText}</div>}
                                    </div>
                                  </div>
                                );
                              })}
                            </div>
                          ))}
                        </div>
                      )}

                      <div className="vol-day-actions">
                        <button
                          type="button"
                          className="btn-p"
                          style={{ height: 42, fontSize: 13.5, flex: 1 }}
                          onClick={() => startDayTraining(day)}
                          disabled={openingDay === day.day_index}
                        >
                          <Icon name="play" size={15} />
                          {openingDay === day.day_index ? "打开中…" : "开始训练"}
                        </button>
                        <button
                          type="button"
                          className="vol-btn"
                          style={{ height: 42 }}
                          onClick={() => setExpandedDay(isExpanded ? null : day.day_index)}
                        >
                          {isExpanded ? "收起动作" : "预览动作"}
                        </button>
                      </div>
                    </>
                  )}
                </div>
              );
            })}
          </div>

          {/* Embedded SplitMatrixView */}
          <div className="slabel" style={{ marginTop: 28 }}>
            容量切割矩阵与质量核查 SPLIT MATRIX
          </div>
          <SplitMatrixView
            cycle={detail}
            onSelectDay={(dayIdx) => {
              setExpandedDay(dayIdx);
              const el = document.getElementById(`cycle-day-${dayIdx}`);
              el?.scrollIntoView({ behavior: "smooth", block: "center" });
            }}
            onRevalidate={revalidateCycle}
            revalidating={revalidating}
          />

          {/* Past Adjustment Logs on this Cycle */}
          {detail.adjustment_logs && detail.adjustment_logs.length > 0 && (
            <>
              <div className="slabel" style={{ marginTop: 22 }}>
                本周期调容记录 ADJUSTMENT LOGS
              </div>
              <div className="vol-card">
                {detail.adjustment_logs.map((log) => (
                  <div
                    key={log.id}
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "flex-start",
                      gap: 10,
                      padding: "9px 0",
                      borderBottom: "1px solid var(--border)",
                      fontSize: 12.5,
                    }}
                  >
                    <div style={{ display: "flex", gap: 8, alignItems: "flex-start" }}>
                      <span className={`vol-diag-case ${log.diagnosis_case}`}>{log.diagnosis_case}</span>
                      <div>
                        <div>
                          <b>{log.muscle}</b>{" "}
                          <span className="num" style={{ color: "var(--accent)" }}>
                            {log.old_weekly_sets ?? "?"} → {log.new_weekly_sets ?? "?"} 组/周
                          </span>
                        </div>
                        {log.rationale && (
                          <div style={{ fontSize: 12, color: "var(--text-3)", marginTop: 2 }}>{log.rationale}</div>
                        )}
                      </div>
                    </div>
                    <span className="num" style={{ fontSize: 11, color: "var(--text-3)", flexShrink: 0 }}>
                      R{log.round_from ?? "?"}→R{log.round_to ?? "?"} · {log.created_at?.slice(0, 10)}
                    </span>
                  </div>
                ))}
              </div>
            </>
          )}
        </>
      )}

      {/* Modals */}
      {showExport && (
        <PromptExportModal
          onClose={() => setShowExport(false)}
          onSwitchToImport={() => {
            setShowExport(false);
            setShowImport(true);
          }}
        />
      )}

      {showImport && (
        <CycleImportModal
          onClose={() => setShowImport(false)}
          onImported={async (cycleId) => {
            setShowImport(false);
            await loadList(cycleId);
            await loadDetail(cycleId);
          }}
        />
      )}

      {showProfile && (
        <Modal onClose={() => setShowProfile(null)}>
          <TrainingProfileView
            initialTab={showProfile}
            onSaved={() => {
              if (selectedId != null) loadDetail(selectedId);
            }}
          />
        </Modal>
      )}

      {showReview && detail && (
        <CycleReviewModal
          cycle={detail}
          onClose={() => setShowReview(false)}
          onAdjusted={async () => {
            setShowReview(false);
            await loadDetail(detail.id);
            await loadList(detail.id);
          }}
        />
      )}

      <div style={{ height: 24 }} />
    </div>
  );
}

/* ==================== 3-4 Round A/B/C/D/E Cycle Review & Adjustment Modal ==================== */

function CycleReviewModal({
  cycle,
  onClose,
  onAdjusted,
}: {
  cycle: TrainingCycle;
  onClose: () => void;
  onAdjusted: () => void;
}) {
  const [review, setReview] = useState<CycleReviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [guardrailNotice, setGuardrailNotice] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // Selected adjustments keyed by muscle (strictly max 2 muscles!)
  const [selected, setSelected] = useState<
    Record<string, { delta: number; diagnosis_case: DiagnosisCase; rationale: string }>
  >({});
  const [caseBChecks, setCaseBChecks] = useState<Record<string, boolean[]>>({});

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    api<CycleReviewResponse>(`/api/cycles/${cycle.id}/review`)
      .then((res) => {
        if (!cancelled) setReview(res);
      })
      .catch((e: any) => {
        if (!cancelled) setError(e?.message || "加载周期复盘诊断失败");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [cycle.id]);

  const maxMuscles = Math.min(2, review?.guardrail_max_muscles ?? 2);
  const selectedKeys = Object.keys(selected);

  const toggleSelectMuscle = (diag: CycleReviewDiagnosis) => {
    setGuardrailNotice(null);
    setSelected((prev) => {
      if (prev[diag.muscle]) {
        const next = { ...prev };
        delete next[diag.muscle];
        return next;
      }
      if (Object.keys(prev).length >= maxMuscles) {
        setGuardrailNotice(
          `调容防抖护栏已生效：每次 3–4 周期复盘最多调整 ${maxMuscles} 个肌群，避免同时变动过多变量导致无法归因。请先取消一个已选肌群。`,
        );
        return prev;
      }
      const defaultDelta =
        diag.suggested_delta !== 0
          ? diag.suggested_delta
          : diag.diagnosis_case === "B"
            ? 2
            : diag.diagnosis_case === "C"
              ? -2
              : 0;
      return {
        ...prev,
        [diag.muscle]: {
          delta: defaultDelta,
          diagnosis_case: diag.diagnosis_case,
          rationale: diag.summary || CASE_LABELS[diag.diagnosis_case]?.hint || "",
        },
      };
    });
  };

  const toggleChecklist = (muscle: string, idx: number) => {
    setCaseBChecks((prev) => {
      const cur = prev[muscle] ? [...prev[muscle]] : CASE_B_CHECKLIST.map(() => false);
      cur[idx] = !cur[idx];
      return { ...prev, [muscle]: cur };
    });
  };

  const submitAdjustments = async () => {
    if (selectedKeys.length === 0) return;
    if (selectedKeys.length > maxMuscles) {
      setGuardrailNotice(`最多仅可调整 ${maxMuscles} 个肌群`);
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const diagMap = new Map((review?.diagnoses || []).map((d) => [d.muscle, d]));
      const adjustments = selectedKeys.map((muscle) => {
        const pick = selected[muscle];
        const orig = diagMap.get(muscle);
        const oldSets = orig?.current_weekly_sets ?? 0;
        const newSets = Math.max(0, oldSets + pick.delta);
        return {
          muscle,
          diagnosis_case: pick.diagnosis_case,
          old_weekly_sets: oldSets,
          new_weekly_sets: newSets,
          delta: pick.delta,
          rationale: pick.rationale,
        };
      });

      await api(`/api/cycles/${cycle.id}/adjust`, {
        method: "POST",
        body: JSON.stringify({ adjustments, enforce_guardrail: true }),
      });
      invalidateCache("/api/cycles");
      invalidateCache("/api/stats/cycle-iterations");
      onAdjusted();
    } catch (e: any) {
      setError(e?.data?.message || e?.data?.error || e?.message || "应用调容失败");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal onClose={onClose}>
      <div className="vol-head" style={{ marginBottom: 10 }}>
        <div>
          <div className="vol-title">3–4 周期复盘与动态调容 (A–E 诊断)</div>
          <div className="vol-sub">
            {cycle.name} · 当前已完成 <b className="num">{review?.round_count ?? cycle.round_count}</b> 轮
          </div>
        </div>
        <span className={`vol-badge ${selectedKeys.length > 0 ? "acc" : ""}`}>
          护栏 {selectedKeys.length} / {maxMuscles} 肌群
        </span>
      </div>

      {(review?.round_count ?? cycle.round_count) < 3 && (
        <div className="vol-note-banner warn">
          <span>
            当前仅完成 {review?.round_count ?? cycle.round_count} 轮周期。方法论建议先固定执行 <b>3–4 个完整周期</b>再做系统调容，以下诊断供提前观察趋势。
          </span>
        </div>
      )}

      {review?.systemic_recovery && (
        <div
          className={`vol-note-banner ${review.systemic_recovery.deload_recommended ? "danger" : ""}`}
          style={{ flexDirection: "column", gap: 4 }}
        >
          <div style={{ display: "flex", justifyContent: "space-between", width: "100%", flexWrap: "wrap", gap: 6 }}>
            <b>全身恢复概况</b>
            <span className="num" style={{ fontSize: 12 }}>
              睡眠 {review.systemic_recovery.avg_sleep_hours ?? "—"}h · 疲劳{" "}
              {review.systemic_recovery.avg_fatigue ?? "—"}/5 · 压力 {review.systemic_recovery.avg_stress ?? "—"}/5
            </span>
          </div>
          {review.systemic_recovery.deload_recommended && (
            <span>
              <b>情况 D 提示</b>：近期全身疲劳偏高或睡眠持续不足，建议优先安排 1 周减量周（Deload，正式组降低 40–50%）后再考虑加量。
            </span>
          )}
        </div>
      )}

      {loading && <div className="loading">正在聚合近 3–4 轮核心动作进步与恢复数据…</div>}
      {error && <div className="err">{error}</div>}
      {guardrailNotice && <div className="vol-note-banner warn">{guardrailNotice}</div>}

      {!loading && review && (
        <>
          {(review.diagnoses || []).length === 0 ? (
            <div className="vol-card calm" style={{ textAlign: "center", color: "var(--text-3)", fontSize: 13 }}>
              暂无足够肌群训练记录生成诊断，先完成几次周期训练与恢复打卡吧。
            </div>
          ) : (
            <div>
              {review.diagnoses.map((diag) => {
                const isSel = Boolean(selected[diag.muscle]);
                const disabledSelect = !isSel && selectedKeys.length >= maxMuscles;
                const meta = CASE_LABELS[diag.diagnosis_case] || CASE_LABELS.A;
                const checks = caseBChecks[diag.muscle] || CASE_B_CHECKLIST.map(() => false);
                const pick = selected[diag.muscle];

                return (
                  <div key={diag.muscle} className={`vol-diag-card ${isSel ? "selected" : ""}`}>
                    <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 8 }}>
                      <div style={{ display: "flex", gap: 9, alignItems: "flex-start", flex: 1 }}>
                        <span className={`vol-diag-case ${diag.diagnosis_case}`}>{diag.diagnosis_case}</span>
                        <div>
                          <div style={{ fontSize: 14, fontWeight: 650 }}>
                            {diag.muscle}
                            <span className="num" style={{ fontSize: 12, color: "var(--text-3)", marginLeft: 8 }}>
                              当前 {diag.current_weekly_sets} 组/周
                            </span>
                          </div>
                          <div style={{ fontSize: 11.5, color: "var(--text-2)", marginTop: 2 }}>
                            {diag.title || meta.title}
                          </div>
                        </div>
                      </div>

                      <button
                        type="button"
                        className={`vol-btn sm ${isSel ? "primary" : ""}`}
                        onClick={() => toggleSelectMuscle(diag)}
                        disabled={disabledSelect}
                      >
                        {isSel ? "已选微调" : "选择微调"}
                      </button>
                    </div>

                    <div style={{ fontSize: 12.5, color: "var(--text-2)", marginTop: 8, lineHeight: 1.55 }}>
                      {diag.summary || meta.hint}
                    </div>

                    {diag.joint_warning && (
                      <div className="vol-note-banner danger" style={{ margin: "8px 0 0", padding: "8px 10px" }}>
                        <span>{diag.joint_warning}</span>
                      </div>
                    )}

                    {(diag.diagnosis_case === "C" || diag.diagnosis_case === "E") &&
                      diag.alternatives &&
                      diag.alternatives.length > 0 && (
                        <div style={{ marginTop: 8 }}>
                          <span style={{ fontSize: 11, color: "var(--text-3)", marginRight: 6 }}>低/中恢复成本替代参考：</span>
                          <div style={{ display: "inline-flex", flexWrap: "wrap", gap: 4 }}>
                            {diag.alternatives.map((alt) => (
                              <span key={alt} className="tag acc">
                                {alt}
                              </span>
                            ))}
                          </div>
                        </div>
                      )}

                    {diag.diagnosis_case === "B" && isSel && (
                      <div style={{ marginTop: 10, padding: "8px 10px", borderRadius: 10, background: "rgba(255,255,255,0.03)" }}>
                        <div style={{ fontSize: 11.5, color: "var(--indirect)", fontWeight: 600, marginBottom: 6 }}>
                          情况 B 加量前 5 项自检清单：
                        </div>
                        {(diag.checklist && diag.checklist.length > 0 ? diag.checklist : CASE_B_CHECKLIST).map(
                          (item, idx) => (
                            <label
                              key={idx}
                              style={{
                                display: "flex",
                                alignItems: "center",
                                gap: 7,
                                fontSize: 12,
                                color: "var(--text-2)",
                                marginBottom: 4,
                                cursor: "pointer",
                              }}
                            >
                              <input
                                type="checkbox"
                                checked={Boolean(checks[idx])}
                                onChange={() => toggleChecklist(diag.muscle, idx)}
                              />
                              <span>{item}</span>
                            </label>
                          ),
                        )}
                      </div>
                    )}

                    {isSel && pick && (
                      <div style={{ marginTop: 10, paddingTop: 10, borderTop: "1px solid var(--border)" }}>
                        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
                          <span style={{ fontSize: 12, color: "var(--text-2)" }}>
                            周容量调整：
                            <b className="num" style={{ color: "var(--accent)", marginLeft: 4 }}>
                              {diag.current_weekly_sets} → {Math.max(0, diag.current_weekly_sets + pick.delta)} 组/周
                            </b>
                          </span>
                          <div style={{ display: "inline-flex", gap: 4 }}>
                            {[-2, -1, 0, 1, 2].map((d) => (
                              <button
                                key={d}
                                type="button"
                                className={`vol-btn sm num ${pick.delta === d ? "primary" : ""}`}
                                onClick={() =>
                                  setSelected((prev) => ({
                                    ...prev,
                                    [diag.muscle]: { ...prev[diag.muscle], delta: d },
                                  }))
                                }
                              >
                                {d > 0 ? `+${d}` : d}
                              </button>
                            ))}
                          </div>
                        </div>
                        <input
                          className="vol-input"
                          style={{ marginTop: 8, fontSize: 12.5, padding: "8px 10px" }}
                          placeholder="记录本次调容理由（写入调容日志，供 3–4 轮后复盘对比）"
                          value={pick.rationale}
                          onChange={(e) =>
                            setSelected((prev) => ({
                              ...prev,
                              [diag.muscle]: { ...prev[diag.muscle], rationale: e.target.value },
                            }))
                          }
                        />
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          <div style={{ display: "flex", gap: 8, marginTop: 14 }}>
            <button type="button" className="btn-g" style={{ height: 46 }} onClick={onClose}>
              取消
            </button>
            <button
              type="button"
              className="btn-p"
              style={{ flex: 1, height: 46 }}
              disabled={selectedKeys.length === 0 || submitting}
              onClick={submitAdjustments}
            >
              <Icon name="check" size={16} />
              {submitting
                ? "应用中…"
                : selectedKeys.length === 0
                  ? "请选择 1–2 个肌群微调"
                  : `应用 ${selectedKeys.length} 个肌群调容并记录日志`}
            </button>
          </div>
        </>
      )}
    </Modal>
  );
}

export default CycleWorkspace;
