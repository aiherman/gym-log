import { useEffect, useMemo, useState } from "react";
import { api } from "../api";
import { invalidateCache } from "../cache";
import { DebriefCard } from "../components/DebriefCard";
import { Icon } from "../components/Icon";
import "../styles-exp.css";
import type {
  CycleContext,
  ExerciseProgression,
  PlanItem,
  PostWorkoutFeedback,
  SetType,
  WorkoutPlanDetail,
} from "../types";

const SET_TYPE_CYCLE: SetType[] = ["working", "warmup", "dropset", "superset"];

const SET_TYPE_UI: Record<SetType, { short: string; label: string }> = {
  working: { short: "N", label: "正式" },
  warmup: { short: "W", label: "热身" },
  dropset: { short: "D", label: "递减" },
  superset: { short: "S", label: "超级" },
  other: { short: "O", label: "其他" },
};

const JOINT_OPTIONS = ["肩", "肘", "腕", "腰", "膝", "踝"] as const;

const WARMUP_MODULE_RE = /训练准备|神经肌肉激活|训练恢复|热身|激活|恢复|放松|拉伸/i;
const WARMUP_EXERCISE_RE = /^(SMR-|静态拉伸|动态拉伸)/i;

function inferDefaultSetType(moduleName: string, item: PlanItem): SetType {
  if (
    item.set_type === "working" ||
    item.set_type === "warmup" ||
    item.set_type === "dropset" ||
    item.set_type === "superset"
  ) {
    return item.set_type;
  }
  if (WARMUP_MODULE_RE.test(moduleName) || WARMUP_EXERCISE_RE.test(item.name || "")) {
    return "warmup";
  }
  return "working";
}

function formatPlanTarget(item: PlanItem): string | null {
  const parts: string[] = [];
  if (Array.isArray(item.reps_range) && item.reps_range.length >= 2) {
    parts.push(`${item.reps_range[0]}-${item.reps_range[1]}次`);
  } else if (typeof item.reps_range === "string" && item.reps_range.trim()) {
    parts.push(item.reps_range.trim().endsWith("次") ? item.reps_range.trim() : `${item.reps_range.trim()}次`);
  }
  const rir = item.rir ?? item.target_rir;
  if (rir != null && String(rir).trim()) {
    parts.push(`RIR ${String(rir).trim()}`);
  }
  return parts.length > 0 ? parts.join(" · ") : null;
}

function formatFallbackLastSummary(prog: ExerciseProgression): string | null {
  if (prog.last_summary) return prog.last_summary;
  const last = prog.sessions?.[0];
  if (!last || !last.sets?.length) return null;
  const setsText = last.sets
    .slice(0, 6)
    .map((s) => {
      const w = s.load_kg != null ? `${s.load_kg}kg` : "";
      const r = s.reps != null ? `×${s.reps}` : "";
      const rir = s.rir != null ? `@RIR${s.rir}` : "";
      return `${w}${r}${rir}`;
    })
    .filter(Boolean)
    .join(", ");
  return setsText ? `${last.date} · ${setsText}` : null;
}

interface SetRecordRow {
  rm_kg: number | string | null;
  times: number | string | null;
  second: number | string | null;
  interval_s: number | string | null;
  set_type: SetType;
  rir: string;
  checked: boolean;
}

interface RecordItem {
  motion_id: number;
  motion_name: string;
  motion_image: string | null;
  unilateral?: number | null;
  target_muscle?: string | null;
  primary_muscles?: string[];
  target_hint?: string | null;
  is_warmup_module: boolean;
  rows: SetRecordRow[];
}

interface RecordModule {
  name: string;
  items: RecordItem[];
}

export function FinishTrainingPanel({
  plan,
  cycleContext,
  onCancel,
  onDone,
}: {
  plan: WorkoutPlanDetail;
  cycleContext?: CycleContext;
  onCancel: () => void;
  onDone: () => void;
}) {
  const [savedTrainingId, setSavedTrainingId] = useState<number | null>(null);
  const initialModules: RecordModule[] = (plan.modules || []).map((m) => {
    const isWarmupMod = WARMUP_MODULE_RE.test(m.name || "");
    return {
      name: m.name,
      items: (m.items || []).map((it) => {
        const setCount = Math.max(1, Number(it.sets) || 3);
        const defType = inferDefaultSetType(m.name || "", it);
        const defaultReps =
          it.reps ??
          (Array.isArray(it.reps_range) && it.reps_range.length >= 2 ? it.reps_range[0] : null);
        const rows: SetRecordRow[] = Array.from({ length: setCount }, () => ({
          rm_kg: it.load_kg ?? null,
          times: defaultReps,
          second: it.duration_s ?? null,
          interval_s: it.rest_s ?? 60,
          set_type: defType,
          rir: "",
          checked: true,
        }));
        const resolvedId = Number(it.motion_id ?? it.id) || 0;
        return {
          motion_id: resolvedId,
          motion_name: it.name,
          motion_image: it.image,
          unilateral: it.unilateral,
          target_muscle: it.target_muscle ?? null,
          primary_muscles: it.primary_muscles || [],
          target_hint: formatPlanTarget(it),
          is_warmup_module: isWarmupMod || defType === "warmup",
          rows,
        };
      }),
    };
  });

  const [modules, setModules] = useState<RecordModule[]>(initialModules);
  const [progressionMap, setProgressionMap] = useState<Record<number, ExerciseProgression>>({});
  const [note, setNote] = useState("");
  const [durationMin, setDurationMin] = useState<number>(Number(plan.duration_min) || 60);

  // Lightweight post-workout feedback state
  const [pumpScore, setPumpScore] = useState<number | null>(null);
  const [fatigueScore, setFatigueScore] = useState<number | null>(null);
  const [jointAlerts, setJointAlerts] = useState<string[]>([]);

  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Lazily fetch exercise progression for main/working exercises (passing prescribed reps_range & rir targets)
  const progressionTargets = useMemo(() => {
    const map = new Map<number, { min?: number; max?: number; rirMax?: number }>();
    for (const m of plan.modules || []) {
      const isWarmupMod = WARMUP_MODULE_RE.test(m.name || "");
      for (const it of m.items || []) {
        if (isWarmupMod || inferDefaultSetType(m.name || "", it) === "warmup") continue;
        const mid = Number(it.motion_id ?? it.id) || 0;
        if (mid === 0 || map.has(mid)) continue;
        let min: number | undefined;
        let max: number | undefined;
        if (Array.isArray(it.reps_range) && it.reps_range.length >= 2) {
          const a = Number(it.reps_range[0]);
          const b = Number(it.reps_range[1]);
          if (Number.isFinite(a) && Number.isFinite(b) && a > 0 && b >= a) {
            min = Math.round(a);
            max = Math.round(b);
          }
        } else if (typeof it.reps_range === "string") {
          const match = it.reps_range.match(/(\d+)\s*[-–~]\s*(\d+)/);
          if (match) {
            min = Number(match[1]);
            max = Number(match[2]);
          }
        } else if (it.reps && it.reps > 0) {
          min = Math.max(1, it.reps - 2);
          max = it.reps;
        }
        let rirMax: number | undefined;
        const rawRir = it.rir ?? it.target_rir;
        if (rawRir != null) {
          const nums = String(rawRir).match(/\d+/g);
          if (nums && nums.length > 0) {
            rirMax = Number(nums[nums.length - 1]);
          }
        }
        map.set(mid, { min, max, rirMax });
      }
    }
    return Array.from(map.entries());
  }, [plan.modules]);

  const progressionTargetsKey = useMemo(
    () => progressionTargets.map(([id, t]) => `${id}:${t.min ?? ""}-${t.max ?? ""}@${t.rirMax ?? ""}`).join(","),
    [progressionTargets],
  );

  useEffect(() => {
    if (!progressionTargetsKey) return;
    let cancelled = false;
    Promise.all(
      progressionTargets.map(([mid, t]) => {
        const qs = new URLSearchParams();
        if (t.min != null) qs.set("target_min", String(t.min));
        if (t.max != null) qs.set("target_max", String(t.max));
        if (t.rirMax != null) qs.set("target_rir_max", String(t.rirMax));
        const suffix = qs.toString() ? `?${qs.toString()}` : "";
        return api<ExerciseProgression>(`/api/exercises/${mid}/progression${suffix}`)
          .then((res) => (res ? ([mid, res] as const) : null))
          .catch(() => null);
      }),
    ).then((results) => {
      if (cancelled) return;
      const next: Record<number, ExerciseProgression> = {};
      for (const entry of results) {
        if (entry) next[entry[0]] = entry[1];
      }
      setProgressionMap(next);
    });
    return () => {
      cancelled = true;
    };
  }, [progressionTargetsKey]);

  const updateRow = (
    mi: number,
    ii: number,
    ri: number,
    field: keyof SetRecordRow,
    value: string | boolean | SetType | null,
  ) => {
    setModules((prev) => {
      const next = [...prev];
      const item = { ...next[mi].items[ii] };
      item.rows = [...item.rows];
      item.rows[ri] = { ...item.rows[ri], [field]: value };
      next[mi] = { ...next[mi], items: [...next[mi].items] };
      next[mi].items[ii] = item;
      return next;
    });
  };

  const cycleSetType = (mi: number, ii: number, ri: number, current: SetType) => {
    const idx = SET_TYPE_CYCLE.indexOf(current);
    const nextType = SET_TYPE_CYCLE[(idx + 1) % SET_TYPE_CYCLE.length];
    updateRow(mi, ii, ri, "set_type", nextType);
  };

  const addRow = (mi: number, ii: number) => {
    setModules((prev) => {
      const next = [...prev];
      const item = { ...next[mi].items[ii] };
      const last = item.rows[item.rows.length - 1] || {
        rm_kg: null,
        times: null,
        second: null,
        interval_s: 60,
        set_type: item.is_warmup_module ? ("warmup" as SetType) : ("working" as SetType),
        rir: "",
        checked: true,
      };
      item.rows = [...item.rows, { ...last, checked: true }];
      next[mi] = { ...next[mi], items: [...next[mi].items] };
      next[mi].items[ii] = item;
      return next;
    });
  };

  const removeRow = (mi: number, ii: number, ri: number) => {
    setModules((prev) => {
      const next = [...prev];
      const item = { ...next[mi].items[ii] };
      item.rows = item.rows.filter((_, i) => i !== ri);
      next[mi] = { ...next[mi], items: [...next[mi].items] };
      next[mi].items[ii] = item;
      return next;
    });
  };

  const toggleJoint = (joint: string) => {
    setJointAlerts((prev) =>
      prev.includes(joint) ? prev.filter((j) => j !== joint) : [...prev, joint],
    );
  };

  // Live effective working sets & per-muscle diminishing-returns calculation
  const stats = useMemo(() => {
    let totalActions = 0;
    let totalChecked = 0;
    let savableCheckedSets = 0;
    let savableWorkingSets = 0;
    let savableWarmupSets = 0;
    let unlinkedCheckedSets = 0;
    let effectiveWorkingSets = 0;
    let warmupSets = 0;
    let totalCap = 0;
    const perMuscle: Record<string, number> = {};

    for (const m of modules) {
      totalActions += m.items.length;
      for (const it of m.items) {
        const isSavable = Number.isInteger(it.motion_id) && it.motion_id !== 0;
        let itemWorking = 0;
        for (const r of it.rows) {
          if (!r.checked) continue;
          totalChecked++;
          if (isSavable) {
            savableCheckedSets++;
            if (r.set_type === "warmup") {
              savableWarmupSets++;
            } else {
              savableWorkingSets++;
            }
          } else {
            unlinkedCheckedSets++;
          }
          totalCap += (Number(r.rm_kg) || 0) * (Number(r.times) || 0);
          if (r.set_type === "warmup") {
            warmupSets++;
          } else {
            effectiveWorkingSets++;
            itemWorking++;
          }
        }
        if (itemWorking > 0) {
          const muscleKey = it.target_muscle || it.primary_muscles?.[0] || "";
          if (muscleKey) {
            perMuscle[muscleKey] = (perMuscle[muscleKey] || 0) + itemWorking;
          }
        }
      }
    }

    const overloadedMuscles = Object.entries(perMuscle)
      .filter(([, count]) => count > 10)
      .sort((a, b) => b[1] - a[1]);

    return {
      totalActions,
      totalChecked,
      savableCheckedSets,
      savableWorkingSets,
      savableWarmupSets,
      unlinkedCheckedSets,
      effectiveWorkingSets,
      warmupSets,
      totalCap,
      overloadedMuscles,
    };
  }, [modules]);

  const showDiminishingWarning = stats.effectiveWorkingSets > 18 || stats.overloadedMuscles.length > 0;

  const submit = async () => {
    if (stats.savableCheckedSets === 0) {
      setError("请至少勾选 1 组已关联动作库的训练记录");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const hasFeedback = pumpScore !== null || fatigueScore !== null || jointAlerts.length > 0;
      const postFeedback: PostWorkoutFeedback | undefined = hasFeedback
        ? {
            ...(pumpScore !== null ? { pump: pumpScore, local_recovery: pumpScore } : {}),
            ...(fatigueScore !== null ? { overall_fatigue: fatigueScore } : {}),
            joint_discomfort: jointAlerts.map((joint) => ({ joint, severity: "mild" as const })),
          }
        : undefined;

      const payload: Record<string, unknown> = {
        name: plan.name,
        duration_min: durationMin,
        goal_parts: plan.goal_parts || [],
        stage: plan.stage || null,
        note: note.trim() || null,
        ...(cycleContext
          ? {
              cycle_id: cycleContext.cycleId,
              cycle_day_index: cycleContext.dayIndex,
              cycle_round: cycleContext.round,
            }
          : {}),
        ...(postFeedback ? { post_feedback: postFeedback } : {}),
        modules: modules
          .map((m) => ({
            name: m.name,
            items: m.items
              .filter((it) => Number.isInteger(it.motion_id) && it.motion_id !== 0)
              .map((it) => ({
                motion_id: it.motion_id,
                sets: it.rows
                  .filter((r) => r.checked)
                  .map((r) => ({
                    rm_kg: r.rm_kg === "" || r.rm_kg == null ? null : Number(r.rm_kg),
                    times: r.times === "" || r.times == null ? null : Number(r.times),
                    second: r.second === "" || r.second == null ? null : Number(r.second),
                    interval_s: r.interval_s === "" || r.interval_s == null ? null : Number(r.interval_s),
                    set_type: r.set_type,
                    rir: r.rir === "" ? null : Number(r.rir),
                    required: true,
                  })),
              }))
              .filter((it) => it.motion_id !== 0 && it.sets.length > 0),
          }))
          .filter((m) => m.items.length > 0),
      };
      const r = await api<{ training_id: number }>("/api/self-training/from-plan", {
        method: "POST",
        body: JSON.stringify(payload),
      });
      invalidateCache();
      setSavedTrainingId(r.training_id);
    } catch (e: any) {
      setError(e?.data?.message || e?.data?.error || e?.message || "保存失败");
    } finally {
      setSaving(false);
    }
  };

  if (savedTrainingId !== null) {
    return (
      <div>
        <div className="hero" style={{ padding: "20px 18px 16px" }}>
          <div className="lab">WORKOUT COMPLETE · 训练已记录</div>
          <h2 style={{ margin: "6px 0 4px", fontSize: 20 }}>✅ {plan.name}</h2>
          <p style={{ margin: 0, fontSize: 12, color: "var(--text-3)" }}>
            {cycleContext
              ? `已关联周期第 ${cycleContext.round} 轮 · D${cycleContext.dayIndex}，正在生成练后复盘…`
              : "已写入训练日志，正在为你生成练后复盘…"}
          </p>
        </div>
        <DebriefCard trainingId={savedTrainingId} autoLoad />
        <div className="cta-bar">
          <button className="btn-p" onClick={onDone}>
            <Icon name="check" size={16} />
            完成并返回
          </button>
        </div>
      </div>
    );
  }

  return (
    <div>
      <div style={{ display: "flex", gap: 8, marginBottom: 12, alignItems: "center" }}>
        <button className="btn-g" style={{ height: 40, padding: "0 14px", fontSize: 13 }} onClick={onCancel}>
          <Icon name="arrow-left" size={16} />返回
        </button>
        <div style={{ flex: 1, textAlign: "right", fontSize: 14, fontWeight: 600 }}>
          完成训练 · {plan.name}
        </div>
      </div>

      {cycleContext && (
        <div className="exp-cycle-banner">
          <span>
            周期记录 · <b className="num">第 {cycleContext.round} 轮 · D{cycleContext.dayIndex}</b>
          </span>
          <span style={{ fontSize: 11, color: "var(--text-3)" }}>完训自动计入本轮周期进度</span>
        </div>
      )}

      <div className="hero" style={{ padding: "18px 18px 16px" }}>
        <div className="lab">RECORD · 质量记录</div>

        <div className="exp-vol-strip">
          <div className="exp-vol-kpi primary">
            <div className="k">有效正式组</div>
            <div className="v num">{stats.effectiveWorkingSets} <span style={{ fontSize: 12, fontWeight: 500 }}>组</span></div>
          </div>
          <div className="exp-vol-kpi">
            <div className="k">热身/激活</div>
            <div className="v num">{stats.warmupSets} <span style={{ fontSize: 12, fontWeight: 500, color: "var(--text-3)" }}>组</span></div>
          </div>
          <div className="exp-vol-kpi">
            <div className="k">动作 · 容量</div>
            <div className="v num" style={{ fontSize: 15 }}>
              {stats.totalActions} 项 · {Math.round(stats.totalCap)}kg
            </div>
          </div>
        </div>

        {showDiminishingWarning && (
          <div className="exp-warn-banner">
            <b>容量边际收益提示 · </b>
            {stats.effectiveWorkingSets > 18 && (
              <>本场有效正式组已达 <span className="num">{stats.effectiveWorkingSets}</span> 组（建议单次 ≤ 18 组）。</>
            )}
            {stats.overloadedMuscles.length > 0 && (
              <>
                {" "}单肌群超过 10 组：
                {stats.overloadedMuscles.map(([m, n]) => `${m} ${n} 组`).join("、")}。
              </>
            )}
            {" "}过多单次组数易进入收益递减区，建议将热身组切为 W 或通过高频容量切割拆至其他训练日。
          </div>
        )}

        <div style={{ display: "flex", gap: 10, marginTop: 12 }}>
          <label style={{ flex: 1 }}>
            <div style={{ fontSize: 11, color: "var(--text-3)", marginBottom: 4, letterSpacing: ".08em" }}>训练时长（分钟）</div>
            <input
              type="number"
              className="auth-input"
              min={5}
              max={240}
              value={durationMin}
              onChange={(e) => setDurationMin(Number(e.target.value) || 60)}
              style={{ fontFamily: "var(--num)" }}
            />
          </label>
        </div>
      </div>

      <div className="exp-set-legend">
        <span>组型点击切换：</span>
        <span><b style={{ color: "var(--accent)" }}>N</b> 正式</span>
        <span><b style={{ color: "var(--text-2)" }}>W</b> 热身（不计容量）</span>
        <span><b style={{ color: "#ff8c00" }}>D</b> 递减</span>
        <span><b style={{ color: "#60c8ff" }}>S</b> 超级</span>
      </div>

      {modules.map((m, mi) => (
        <div key={mi} className="plan-module">
          <h4>{m.name}</h4>
          {m.items.map((it, ii) => {
            const prog = progressionMap[it.motion_id];
            const lastText = prog ? formatFallbackLastSummary(prog) : null;
            const workingCount = it.rows.filter((r) => r.checked && r.set_type !== "warmup").length;

            return (
              <div key={ii} className="record-item">
                <div className="record-item-head">
                  {it.motion_image
                    ? <img src={it.motion_image} alt="" loading="lazy" />
                    : <div className="record-item-noimg" />}
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div className="record-item-name">{it.motion_name}</div>
                    <div className="exp-meta-row" style={{ marginTop: 3 }}>
                      {(!Number.isInteger(it.motion_id) || it.motion_id === 0) && (
                        <span
                          className="exp-pill set-warmup"
                          title="该指引/热身项未关联动作库，保存训练时不会作为动作记录入库"
                        >
                          未关联动作库 · 仅指引不入库
                        </span>
                      )}
                      {it.unilateral ? (
                        <span className="exp-pill bio num">
                          {workingCount || it.rows.length} 组（单侧，每侧 {workingCount || it.rows.length} 组）
                        </span>
                      ) : null}
                      {it.target_hint && <span className="exp-pill rir num">目标 {it.target_hint}</span>}
                    </div>
                  </div>
                </div>

                {(lastText || prog?.ready_to_progress) && (
                  <div className="exp-prog-wrap">
                    {lastText && (
                      <div className="exp-prog-last num">
                        <b>上次表现：</b>{lastText}
                        {prog?.best_e1rm ? <> · e1RM <b>{prog.best_e1rm}kg</b></> : null}
                      </div>
                    )}
                    {prog?.ready_to_progress && (
                      <div className="exp-prog-ready">
                        <Icon name="bolt" size={14} style={{ flexShrink: 0, marginTop: 1 }} />
                        <span>
                          双进展可进阶：{prog.suggestion || "上次已达目标次数上限，本次可小幅加片或同 RIR 提升质量"}
                        </span>
                      </div>
                    )}
                  </div>
                )}

                <div className="exp-sets-head">
                  <span />
                  <span>组型</span>
                  <span>重量kg</span>
                  <span>次数</span>
                  <span>RIR</span>
                  <span>歇s</span>
                  <span />
                </div>
                {it.rows.map((r, ri) => {
                  const typeMeta = SET_TYPE_UI[r.set_type] || SET_TYPE_UI.working;
                  return (
                    <div
                      key={ri}
                      className={`exp-set-row ${r.checked ? "" : "off"} ${r.set_type === "warmup" ? "warmup-row" : ""}`}
                    >
                      <label className="record-check">
                        <input
                          type="checkbox"
                          checked={r.checked}
                          onChange={(e) => updateRow(mi, ii, ri, "checked", e.target.checked)}
                        />
                        <span className="num">{ri + 1}</span>
                      </label>

                      <button
                        type="button"
                        className={`exp-type-btn ${r.set_type}`}
                        title={`当前：${typeMeta.label}(${typeMeta.short})，点击切换`}
                        onClick={() => cycleSetType(mi, ii, ri, r.set_type)}
                        disabled={!r.checked}
                      >
                        {typeMeta.short}
                      </button>

                      <input
                        type="number"
                        step="0.5"
                        className="record-input num"
                        value={r.rm_kg ?? ""}
                        onChange={(e) => updateRow(mi, ii, ri, "rm_kg", e.target.value === "" ? null : e.target.value)}
                        disabled={!r.checked}
                      />
                      <input
                        type="number"
                        className="record-input num"
                        value={r.times ?? ""}
                        onChange={(e) => updateRow(mi, ii, ri, "times", e.target.value === "" ? null : e.target.value)}
                        disabled={!r.checked}
                      />

                      <select
                        className={`exp-rir-sel ${r.rir !== "" ? "has-val" : ""}`}
                        value={r.rir}
                        onChange={(e) => updateRow(mi, ii, ri, "rir", e.target.value)}
                        disabled={!r.checked}
                        aria-label="RIR"
                      >
                        <option value="">—</option>
                        <option value="0">0</option>
                        <option value="1">1</option>
                        <option value="2">2</option>
                        <option value="3">3+</option>
                      </select>

                      <input
                        type="number"
                        className="record-input num"
                        value={r.interval_s ?? ""}
                        onChange={(e) => updateRow(mi, ii, ri, "interval_s", e.target.value === "" ? null : e.target.value)}
                        disabled={!r.checked}
                      />
                      <button
                        type="button"
                        className="record-del"
                        onClick={() => removeRow(mi, ii, ri)}
                        disabled={it.rows.length <= 1}
                      >
                        ×
                      </button>
                    </div>
                  );
                })}
                <button type="button" className="btn-g record-add" onClick={() => addRow(mi, ii)}>
                  <Icon name="plus" size={13} />加一组
                </button>
              </div>
            );
          })}
        </div>
      ))}

      {/* Post-workout lightweight feedback strip */}
      <div className="slabel" style={{ marginTop: 22 }}>练后体感反馈 FEEDBACK（选填）</div>
      <div className="exp-feedback-card">
        <div className="exp-fb-row">
          <div className="exp-fb-label">
            <b>目标肌群充血 / 恢复感</b>
            <span>1 偏弱 · 5 极佳</span>
          </div>
          <div className="exp-scale-btns">
            {[1, 2, 3, 4, 5].map((n) => (
              <button
                key={n}
                type="button"
                className={`exp-scale-btn ${pumpScore === n ? "on" : ""}`}
                onClick={() => setPumpScore((prev) => (prev === n ? null : n))}
              >
                {n}
              </button>
            ))}
          </div>
        </div>

        <div className="exp-fb-row">
          <div className="exp-fb-label">
            <b>整体疲劳度</b>
            <span>1 轻松 · 5 极累</span>
          </div>
          <div className="exp-scale-btns">
            {[1, 2, 3, 4, 5].map((n) => (
              <button
                key={n}
                type="button"
                className={`exp-scale-btn ${
                  fatigueScore === n ? (n >= 5 ? "on-danger" : n >= 4 ? "on-warn" : "on") : ""
                }`}
                onClick={() => setFatigueScore((prev) => (prev === n ? null : n))}
              >
                {n}
              </button>
            ))}
          </div>
        </div>

        <div className="exp-fb-row">
          <div className="exp-fb-label">
            <b>关节 / 肌腱不适</b>
            <span>无不适可直接跳过</span>
          </div>
          <div className="exp-joint-chips">
            <button
              type="button"
              className={`exp-joint-chip ${jointAlerts.length === 0 ? "ok-on" : ""}`}
              onClick={() => setJointAlerts([])}
            >
              无不适
            </button>
            {JOINT_OPTIONS.map((j) => {
              const active = jointAlerts.includes(j);
              return (
                <button
                  key={j}
                  type="button"
                  className={`exp-joint-chip ${active ? "warn-on" : ""}`}
                  onClick={() => toggleJoint(j)}
                >
                  {j}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      <div className="slabel" style={{ marginTop: 20 }}>备注 NOTE</div>
      <textarea
        className="auth-input"
        value={note}
        onChange={(e) => setNote(e.target.value.slice(0, 200))}
        maxLength={200}
        rows={2}
        style={{ minHeight: 56, resize: "vertical", fontFamily: "inherit" }}
        placeholder="今日感受、地点、伤病情况…（选填）"
      />

      {error && <div className="err" style={{ marginTop: 12 }}>{error}</div>}

      {stats.savableCheckedSets === 0 && stats.unlinkedCheckedSets > 0 && (
        <div className="exp-warn-banner">
          当前仅勾选了未关联动作库的指引/热身项（不会作为动作记录入库），请至少勾选 1 组已关联动作后再保存。
        </div>
      )}
      {stats.savableCheckedSets > 0 && stats.unlinkedCheckedSets > 0 && (
        <div style={{ fontSize: 11.5, color: "var(--text-3)", marginTop: 10 }}>
          提示：{stats.unlinkedCheckedSets} 组未关联动作库的指引/热身项仅作本场参考，保存时不会写入动作记录。
        </div>
      )}

      <div className="cta-bar">
        <button className="btn-p" onClick={submit} disabled={saving || stats.savableCheckedSets === 0}>
          <Icon name="save" size={16} />
          {saving
            ? "保存中…"
            : stats.savableCheckedSets === 0
              ? "请至少勾选 1 组已关联动作"
              : `保存本次训练（${stats.savableWorkingSets} 正式组${stats.savableWarmupSets > 0 ? ` + ${stats.savableWarmupSets} 热身` : ""}）`}
        </button>
      </div>
    </div>
  );
}

