import { Icon } from "../../components/Icon";
import type { CandidateItem } from "../../types";
import { ThinkingOverlay } from "./ThinkingOverlay";

export function CandidatesView({
  candidates,
  onBack,
  onPick,
  onAI,
  loading,
  loadingLabel,
  parts,
  duration,
  stage,
}: {
  candidates: CandidateItem[];
  onBack: () => void;
  onPick: (tid: number) => void;
  onAI: () => void;
  loading: boolean;
  loadingLabel: "candidates" | "ai" | "reuse";
  parts: string[];
  duration: number;
  stage: string;
}) {
  return (
    <>
      <div className="hero">
        <button className="btn-g" style={{ height: 32, padding: "0 10px", fontSize: 12, marginBottom: 10 }} onClick={onBack} disabled={loading}>
          <Icon name="arrow-left" size={14} />修改参数
        </button>
        <div className="lab">MATCHED · 教练课候选</div>
        <div className="big num">
          找到 <em>{candidates.length}</em> 节匹配课
        </div>
        <p>
          {parts.join(" + ")} · {duration}min · {stage} —— 从近 2 个月你的私教课里为你挑选。
        </p>
      </div>

      <div style={{ display: "flex", flexDirection: "column", gap: 12, marginTop: 8 }}>
        {candidates.map((c, i) => (
          <button key={c.training_id} className={`cand-card ${i === 0 ? "top" : ""}`} onClick={() => !loading && onPick(c.training_id)} disabled={loading}>
            {i === 0 && <span className="cand-best">最匹配</span>}
            <div className="cand-head">
              <span className="cand-title">{c.plan_title || c.class_name || "私教课"}</span>
              <span className="cand-score num">{c.score}<em>分</em></span>
            </div>
            <div className="cand-meta">
              <span>{c.date}</span>
              {c.trainer && <span>教练 · {c.trainer}</span>}
              {c.duration_min > 0 && <span className="num">{c.duration_min}min</span>}
              {c.plan_training_stage && <span className="num">P{c.plan_training_stage}</span>}
            </div>
            <div className="cand-reasons">
              {c.reasons.map((r, ri) => (
                <span key={ri} className="cand-chip">{r}</span>
              ))}
            </div>
          </button>
        ))}
      </div>

      <div className="cta-bar" style={{ marginTop: 24 }}>
        <button
          className="btn-g"
          onClick={onAI}
          disabled={loading}
          style={{ background: "var(--surface)", color: "var(--text)", height: 52, width: "100%", fontSize: 14 }}
        >
          <Icon name="bolt" size={16} />
          {loading && loadingLabel === "ai" ? "教练排课中…" : loading && loadingLabel === "reuse" ? "加载中…" : "都不满意 · 让 AI 现编一节"}
        </button>
      </div>

      {loading && loadingLabel === "ai" && <ThinkingOverlay parts={parts} duration={duration} stage={stage} />}
    </>
  );
}
