import { useState } from "react";
import { Icon } from "../components/Icon";
import "../styles-exp.css";
import type { PlanItem, SetType } from "../types";

const LENGTH_BIAS_LABEL: Record<string, string> = {
  lengthened: "拉长位",
  mid: "中间位",
  shortened: "缩短位",
  mixed: "复合位",
};

const RESISTANCE_LABEL: Record<string, string> = {
  descending: "下降阻力",
  constant: "恒定阻力",
  ascending: "上升阻力",
  nonlinear: "非线性阻力",
};

const SET_TYPE_META: Record<SetType, { label: string; cls: string }> = {
  working: { label: "正式", cls: "set-working" },
  warmup: { label: "热身", cls: "set-warmup" },
  dropset: { label: "递减", cls: "set-dropset" },
  superset: { label: "超级", cls: "set-superset" },
  other: { label: "其他", cls: "set-other" },
};

function formatRepsOrDuration(it: PlanItem): string {
  if (it.duration_s) return `${it.duration_s}″`;
  if (Array.isArray(it.reps_range) && it.reps_range.length >= 2) {
    const [lo, hi] = it.reps_range;
    if (lo != null && hi != null) {
      return lo === hi ? `${lo}次` : `${lo}-${hi}次`;
    }
  }
  if (typeof it.reps_range === "string" && it.reps_range.trim()) {
    const raw = it.reps_range.trim();
    return raw.endsWith("次") ? raw : `${raw}次`;
  }
  if (it.reps) return `${it.reps}次`;
  return "";
}

function formatRir(it: PlanItem): string | null {
  const raw = it.rir ?? it.target_rir;
  if (raw === null || raw === undefined) return null;
  const txt = String(raw).trim();
  if (!txt) return null;
  return /^rir\b/i.test(txt) ? txt.toUpperCase() : `RIR ${txt}`;
}

function formatRecoveryCost(it: PlanItem): { label: string; cls: string } | null {
  const raw = (it.recovery_cost ?? it.recovery_cost_tier ?? "").toString().toLowerCase().trim();
  if (!raw) return null;
  if (raw === "low" || raw === "低") return { label: "恢复成本 低", cls: "cost-low" };
  if (raw === "medium" || raw === "mid" || raw === "中") return { label: "恢复成本 中", cls: "cost-medium" };
  if (raw === "high" || raw === "高") return { label: "恢复成本 高", cls: "cost-high" };
  return { label: `恢复成本 ${raw}`, cls: "bio" };
}

/** 通用训练计划展示卡 —— AI 生成结果 + 打开保存计划 + 周期训练日都用它 */
export function PlanResultCard({ plan }: { plan: any }) {
  const [expandedAlts, setExpandedAlts] = useState<Record<string, boolean>>({});

  const toggleAlt = (key: string) => {
    setExpandedAlts((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  return (
    <>
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 18, alignItems: "center" }}>
        {plan.stage && <span className="plan-tag">{plan.stage} · {plan.stage_name}</span>}
        {plan.duration_min && <span className="tag num">{plan.duration_min} min</span>}
        {(plan.goal_parts || []).map((g: string) => (
          <span key={g} className="tag acc">{g}</span>
        ))}
      </div>

      {plan.reasoning && (
        <div className="ai-reasoning">
          <b>教练思路 · </b>{plan.reasoning}
        </div>
      )}

      {(plan.modules || []).map((m: any, i: number) => (
        <div key={i} className="plan-module">
          <h4>{m.name}</h4>
          {(m.items || []).map((it: PlanItem, idx: number) => {
            const itemKey = `${i}-${idx}-${it.id ?? it.motion_id ?? it.name}`;
            const repsText = formatRepsOrDuration(it);
            const rirText = formatRir(it);
            const lengthText = it.muscle_length_bias
              ? LENGTH_BIAS_LABEL[it.muscle_length_bias] || it.muscle_length_bias
              : null;
            const resistanceText = it.resistance_profile
              ? RESISTANCE_LABEL[it.resistance_profile] || it.resistance_profile
              : null;
            const costMeta = formatRecoveryCost(it);
            const setTypeMeta = it.set_type ? SET_TYPE_META[it.set_type] : null;
            const alternatives = Array.isArray(it.alternatives)
              ? it.alternatives.filter((a) => typeof a === "string" && a.trim().length > 0)
              : [];
            const showMetaRow = Boolean(
              setTypeMeta || rirText || it.target_muscle || lengthText || resistanceText || costMeta,
            );
            const isAltOpen = Boolean(expandedAlts[itemKey]);

            return (
              <div key={itemKey} className="plan-item">
                {it.image ? (
                  <img src={it.image} alt="" loading="lazy" />
                ) : (
                  <div
                    style={{
                      width: 56,
                      height: 56,
                      background: "var(--surface-2)",
                      borderRadius: 10,
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "center",
                      flexShrink: 0,
                    }}
                  >
                    <Icon name="db" style={{ color: "var(--text-3)" }} />
                  </div>
                )}
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div className="name">{it.name}</div>
                  <div className="sets">
                    <b style={{ color: "var(--text)" }}>
                      {it.unilateral
                        ? `${it.sets} 组（单侧，每侧 ${it.sets} 组）`
                        : `${it.sets} 组`}
                    </b>
                    {repsText ? ` · ${repsText}` : ""}
                    {it.load_kg ? ` · ${it.load_kg}kg` : ""}
                    {it.rest_s ? ` · 歇${it.rest_s}s` : ""}
                    {it.tempo ? ` · ${it.tempo}` : ""}
                  </div>

                  {showMetaRow && (
                    <div className="exp-meta-row">
                      {setTypeMeta && <span className={`exp-pill ${setTypeMeta.cls}`}>{setTypeMeta.label}</span>}
                      {it.target_muscle && <span className="exp-pill muscle">{it.target_muscle}</span>}
                      {rirText && <span className="exp-pill rir num">{rirText}</span>}
                      {lengthText && <span className="exp-pill bio">{lengthText}</span>}
                      {resistanceText && <span className="exp-pill bio">{resistanceText}</span>}
                      {costMeta && <span className={`exp-pill ${costMeta.cls}`}>{costMeta.label}</span>}
                    </div>
                  )}

                  {it.cue && <div className="cue">{it.cue}</div>}

                  {it.historical_max_kg && it.load_kg && (
                    <div className="reason">
                      历史最重 <span className="num" style={{ color: "var(--text-2)" }}>{it.historical_max_kg}kg</span>
                      {" · 本次 "}
                      <span className="num" style={{ color: "var(--accent)" }}>
                        {Math.round((it.load_kg / it.historical_max_kg) * 100)}%
                      </span>
                    </div>
                  )}

                  {alternatives.length > 0 && (
                    <div className="exp-alt-wrap">
                      <button
                        type="button"
                        className="exp-alt-toggle"
                        onClick={() => toggleAlt(itemKey)}
                        aria-expanded={isAltOpen}
                      >
                        替代动作 ({alternatives.length}) {isAltOpen ? "▴" : "▾"}
                      </button>
                      {isAltOpen && (
                        <div className="exp-alt-list">
                          {alternatives.map((alt, ai) => (
                            <span key={ai} className="exp-alt-chip">{alt}</span>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      ))}
    </>
  );
}

