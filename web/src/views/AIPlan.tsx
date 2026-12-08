import { useEffect, useState } from "react";
import { api } from "../api";
import { Icon } from "../components/Icon";
import type { CandidateItem, WorkoutPlanDetail } from "../types";
import { CycleWorkspace } from "./CycleWorkspace";
import { PlanResultCard } from "./PlanResultCard";
import { CandidatesView } from "./ai-plan/CandidatesView";
import { ThinkingOverlay } from "./ai-plan/ThinkingOverlay";

const PARTS = ["胸", "背", "肩", "手臂", "腹核心", "臀", "腿", "全身"];
const EQUIPMENT = [
  "自重", "杠铃", "哑铃", "壶铃", "龙门架", "绳索", "TRX",
  "弹力带", "药球", "平衡软垫", "泡沫轴", "按摩球", "瑜伽垫",
  "史密斯", "地雷管", "罗马椅",
  "高位下拉机", "坐姿划船机", "坐姿推胸机", "腿举机",
];
const SORENESS = ["胸", "背", "肩", "手臂", "腿", "臀", "腰"];
const INJURIES = ["肩", "腰", "膝", "肘"];
const DEFAULT_EQUIP = ["自重", "杠铃", "哑铃", "龙门架", "泡沫轴", "按摩球", "瑜伽垫", "罗马椅", "高位下拉机", "坐姿划船机"];

const STAGES = [
  { code: "P1", name: "稳定耐力", desc: "1–3 组 × 12–20 次 · 新手 / 康复期" },
  { code: "P2", name: "力量耐力", desc: "2–3 组 × 8–12 次 · 夯实基础" },
  { code: "P3", name: "肌肉发展", desc: "3–4 组 × 6–12 次 · 增肌塑形（推荐）" },
  { code: "P4", name: "最大力量", desc: "4–6 组 × 1–5 次 · 冲击重量" },
  { code: "P5", name: "爆发力",   desc: "力量 + 爆发超级组 · 运动表现" },
];

const ENERGY_TXT = ["", "很疲惫", "偏低", "还行", "充沛", "满电"];

export default function AIPlanView({ initialPart }: { initialPart?: string }) {
  const [mode, setMode] = useState<"cycle" | "single">(() =>
    initialPart && PARTS.includes(initialPart) ? "single" : "cycle",
  );
  const [parts, setParts] = useState<string[]>(
    initialPart && PARTS.includes(initialPart) ? [initialPart] : ["背"],
  );
  const [duration, setDuration] = useState(60);
  const [energy, setEnergy] = useState(3);
  const [stage, setStage] = useState<string>("P3");
  const [equip, setEquip] = useState<string[]>(DEFAULT_EQUIP);
  const [soreness, setSoreness] = useState<string[]>([]);
  const [injuries, setInjuries] = useState<string[]>([]);
  const [avoidDays, setAvoidDays] = useState(3);

  const [loading, setLoading] = useState(false);
  const [loadingLabel, setLoadingLabel] = useState<"candidates" | "ai" | "reuse">("candidates");
  const [candidates, setCandidates] = useState<CandidateItem[] | null>(null);
  const [plan, setPlan] = useState<WorkoutPlanDetail | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (initialPart && PARTS.includes(initialPart)) {
      setMode("single");
      setParts([initialPart]);
    }
  }, [initialPart]);

  useEffect(() => {
    if (!error) return;
    const t = setTimeout(() => setError(null), 8000);
    return () => clearTimeout(t);
  }, [error]);

  const togglePart = (val: string) => {
    if (parts.includes(val)) {
      if (parts.length === 1) return;
      setParts(parts.filter((x) => x !== val));
    } else {
      if (parts.length >= 3) return;
      setParts([...parts, val]);
    }
  };
  const toggle = (arr: string[], set: (v: string[]) => void, val: string) => {
    set(arr.includes(val) ? arr.filter((x) => x !== val) : [...arr, val]);
  };

  const buildBody = () => ({
    goal_parts: parts,
    duration_min: duration,
    equipment: equip,
    stage,
    state: { energy, soreness, injuries },
    avoid_recent_days: avoidDays,
  });

  const generate = async () => {
    if (parts.length === 0) return;
    setLoading(true);
    setLoadingLabel("candidates");
    setError(null);
    setPlan(null);
    setCandidates(null);
    try {
      const d = await api<{ items: CandidateItem[] }>("/api/plan/candidates", {
        method: "POST",
        body: JSON.stringify(buildBody()),
      });
      const items = d.items || [];
      if (items.length > 0) {
        setCandidates(items);
        setLoading(false);
      } else {
        await aiGenerate();
      }
    } catch {
      await aiGenerate();
    }
  };

  const aiGenerate = async () => {
    setLoading(true);
    setLoadingLabel("ai");
    setError(null);
    setPlan(null);
    setCandidates(null);
    try {
      const data = await api<WorkoutPlanDetail & { ok?: boolean }>("/api/ai/plan", {
        method: "POST",
        body: JSON.stringify(buildBody()),
      });
      if (!data?.modules) setError("生成失败");
      else setPlan(data);
    } catch (e: any) {
      setError(e?.data?.message || e?.data?.error || e?.message || "生成失败");
    } finally {
      setLoading(false);
    }
  };

  const pickCandidate = async (tid: number) => {
    setLoading(true);
    setLoadingLabel("reuse");
    setError(null);
    try {
      const d = await api<WorkoutPlanDetail>(`/api/plan/reuse/${tid}`, {
        method: "POST",
        body: JSON.stringify(buildBody()),
      });
      setPlan(d);
      setCandidates(null);
    } catch (e: any) {
      setError(e?.data?.message || e?.message || String(e));
    } finally {
      setLoading(false);
    }
  };

  const modeBar = (
    <div className="seg" style={{ marginTop: 22 }}>
      <button className={mode === "cycle" ? "on" : ""} onClick={() => setMode("cycle")}>
        周期容量切割（AI协作）
      </button>
      <button className={mode === "single" ? "on" : ""} onClick={() => setMode("single")}>
        单次快速排课（超猩）
      </button>
    </div>
  );

  if (mode === "cycle") {
    return (
      <>
        {modeBar}
        <div className="pane">
          <CycleWorkspace mode="ai-collab" />
        </div>
      </>
    );
  }

  if (plan) {
    return (
      <PlanResult
        plan={plan}
        onBack={() => { setPlan(null); setCandidates(null); }}
        onRegen={generate}
        loading={loading}
      />
    );
  }

  if (candidates && candidates.length > 0) {
    return (
      <CandidatesView
        candidates={candidates}
        onBack={() => { setCandidates(null); setLoading(false); }}
        onPick={pickCandidate}
        onAI={aiGenerate}
        loading={loading}
        loadingLabel={loadingLabel}
        parts={parts}
        duration={duration}
        stage={stage}
      />
    );
  }

  const today = new Date();
  const weekday = ["日", "一", "二", "三", "四", "五", "六"][today.getDay()];
  const dateStr = `${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;

  return (
    <>
      {modeBar}

      <div className="hero">
        <div className="lab">TODAY · {dateStr} 星期{weekday}</div>
        <div className="big num">
          今天想练
          {parts.length === 0
            ? <em>?</em>
            : parts.map((p, i) => (
                <span key={p}>
                  {i > 0 && <span style={{ color: "var(--text-3)" }}>+</span>}
                  <em>{p}</em>
                </span>
              ))}
        </div>
        <p>选择目标部位（最多 3 个）、阶段、时长与状态，AI 教练给你排一节课。</p>
      </div>

      <div className="slabel">
        目标部位 TARGET
        <span className="slabel-extra num">{parts.length} / 3</span>
      </div>
      <div className="chips">
        {PARTS.map((p) => {
          const on = parts.includes(p);
          const disabled = !on && parts.length >= 3;
          return (
            <button
              key={p}
              className={`chip ${on ? "on" : ""}`}
              onClick={() => togglePart(p)}
              disabled={disabled}
              style={disabled ? { opacity: 0.35, cursor: "not-allowed" } : undefined}
            >
              {p}
            </button>
          );
        })}
      </div>

      <div className="slabel">训练阶段 NASM OPT</div>
      <div>
        {STAGES.map((s) => (
          <button key={s.code} className={`opt ${stage === s.code ? "on" : ""}`} onClick={() => setStage(s.code)}>
            <span className="pcode">{s.code}</span>
            <span className="radio" />
            <span className="t"><b>{s.name}</b><span>{s.desc}</span></span>
          </button>
        ))}
      </div>

      <div className="slabel">时长 DURATION</div>
      <div className="slider-row">
        <div className="slider-head">
          <b>本次训练时长</b><span className="val num">{duration} min</span>
        </div>
        <input
          type="range" min={20} max={120} step={5} value={duration}
          onChange={(e) => setDuration(+e.target.value)}
          style={sliderBg((duration - 20) / (120 - 20))}
        />
      </div>

      <div className="slabel">今日状态 READINESS</div>
      <div className="slider-row">
        <div className="slider-head">
          <b>精力水平</b>
          <span className="val num">{energy} / 5 · {ENERGY_TXT[energy]}</span>
        </div>
        <input
          type="range" min={1} max={5} step={1} value={energy}
          onChange={(e) => setEnergy(+e.target.value)}
          style={sliderBg((energy - 1) / 4)}
        />
      </div>
      <div className="slider-row" style={{ marginTop: 6 }}>
        <div className="slider-head">
          <b>酸痛部位 <span className="slider-note">降强度不跳过</span></b>
        </div>
        <div className="chips">
          {SORENESS.map((p) => (
            <button
              key={p}
              className={`chip sm ${soreness.includes(p) ? "on-sore on" : ""}`}
              onClick={() => toggle(soreness, setSoreness, p)}
            >
              {p}
            </button>
          ))}
        </div>
      </div>
      <div className="slider-row" style={{ marginTop: 18 }}>
        <div className="slider-head">
          <b>伤病规避 <span className="slider-note">相关动作硬避开</span></b>
        </div>
        <div className="chips">
          {INJURIES.map((p) => (
            <button
              key={p}
              className={`chip sm ${injuries.includes(p) ? "on-injury on" : ""}`}
              onClick={() => toggle(injuries, setInjuries, p)}
            >
              {p}
            </button>
          ))}
        </div>
      </div>

      <div className="slabel">
        可用器械 EQUIPMENT
        <span style={{ letterSpacing: 0, color: "var(--text-3)", marginLeft: "auto" }} className="num">{equip.length}</span>
      </div>
      <div className="chips">
        {EQUIPMENT.map((p) => (
          <button
            key={p}
            className={`chip sm ${equip.includes(p) ? "on" : ""}`}
            onClick={() => toggle(equip, setEquip, p)}
          >
            {p}
          </button>
        ))}
      </div>

      <div className="slabel">恢复间隔 RECOVERY</div>
      <div className="slider-row">
        <div className="slider-head">
          <b>排除最近练过的动作</b><span className="val num">{avoidDays === 0 ? "关闭" : `${avoidDays} 天`}</span>
        </div>
        <input
          type="range" min={0} max={14} step={1} value={avoidDays}
          onChange={(e) => setAvoidDays(+e.target.value)}
          style={sliderBg(avoidDays / 14)}
        />
      </div>

      <div className="cta-bar">
        <button className="btn-p" onClick={generate} disabled={loading || parts.length === 0}>
          <Icon name="bolt" />
          {loading && loadingLabel === "candidates" ? "匹配教练课中…" : loading ? "教练排课中…" : "生成训练计划"}
        </button>
      </div>

      {loading && loadingLabel === "ai" && <ThinkingOverlay parts={parts} duration={duration} stage={stage} />}
      {error && !loading && (
        <div className="toast-err" role="alert" onClick={() => setError(null)}>
          <span className="toast-err-ic">!</span>
          <span className="toast-err-txt">{error}</span>
          <span className="toast-err-x">×</span>
        </div>
      )}
    </>
  );
}

function sliderBg(pct: number): React.CSSProperties {
  const p = Math.round(pct * 100);
  return { background: `linear-gradient(90deg, var(--accent) ${p}%, #26262b ${p}%)` };
}

function PlanResult({
  plan,
  onBack,
  onRegen,
  loading,
}: {
  plan: WorkoutPlanDetail;
  onBack: () => void;
  onRegen: () => void;
  loading: boolean;
}) {
  const [saved, setSaved] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async () => {
    const defName = `${(plan.goal_parts || []).join("+")} · ${plan.stage || ""} · ${plan.duration_min || 60}′`;
    const name = prompt("给这份训练计划起个名字", defName);
    if (!name || !name.trim()) return;
    setSaving(true);
    setError(null);
    try {
      await api("/api/plans", {
        method: "POST",
        body: JSON.stringify({
          name: name.trim(),
          stage: plan.stage,
          stage_name: plan.stage_name,
          goal_parts: plan.goal_parts,
          duration_min: plan.duration_min,
          reasoning: plan.reasoning,
          modules: plan.modules,
          source: plan.source === "coach" ? "from_session" : "ai",
        }),
      });
      setSaved(true);
    } catch (e: any) {
      setError(e?.data?.error || e?.message || "保存失败");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div>
      <div style={{ display: "flex", gap: 8, marginBottom: 4, alignItems: "center", flexWrap: "wrap" }}>
        <button className="btn-g" style={{ height: 40, padding: "0 14px", fontSize: 13 }} onClick={onBack}>
          <Icon name="arrow-left" size={16} />修改参数
        </button>
        <button className="btn-g" style={{ height: 40, padding: "0 14px", fontSize: 13 }} onClick={onRegen} disabled={loading}>
          <Icon name="sync" size={16} />{loading ? "生成中…" : "换一个"}
        </button>
        <button
          className="btn-p"
          style={{ height: 40, width: "auto", padding: "0 18px", fontSize: 13 }}
          onClick={save}
          disabled={saving || saved}
        >
          {saving ? "保存中…" : saved ? <><Icon name="check" size={16} />已保存</> : <><Icon name="save" size={16} />保存计划</>}
        </button>
      </div>
      {error && <div className="err">{error}</div>}

      <PlanResultCard plan={plan} />

      {plan.dropped && plan.dropped.length > 0 && (
        <div style={{ color: "var(--text-3)", fontSize: 12, marginTop: 12 }}>
          剔除了 {plan.dropped.length} 个不合规动作
        </div>
      )}
    </div>
  );
}
