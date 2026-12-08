import { useEffect, useState } from "react";
import { Icon } from "../components/Icon";
import "../styles-exp.css";
import type { CycleContext, WorkoutPlanDetail } from "../types";
import { FinishTrainingPanel } from "./FinishTrainingPanel";
import { PlanEditor } from "./PlanEditor";
import { PlanResultCard } from "./PlanResultCard";

export function PlanRunner({
  plan,
  onBack,
  cycleContext,
}: {
  plan: WorkoutPlanDetail;
  onBack: () => void;
  cycleContext?: CycleContext;
}) {
  const [editing, setEditing] = useState(false);
  const [finishing, setFinishing] = useState(false);
  const [currentPlan, setCurrentPlan] = useState<WorkoutPlanDetail>(plan);
  const canEdit = Number(currentPlan.id) > 0;

  useEffect(() => {
    setCurrentPlan(plan);
  }, [plan]);

  if (editing && canEdit) {
    return (
      <PlanEditor
        plan={currentPlan}
        onCancel={() => setEditing(false)}
        onSaved={(updated) => {
          setCurrentPlan(updated);
          setEditing(false);
        }}
      />
    );
  }

  if (finishing) {
    return (
      <FinishTrainingPanel
        plan={currentPlan}
        cycleContext={cycleContext}
        onCancel={() => setFinishing(false)}
        onDone={() => {
          setFinishing(false);
          onBack();
        }}
      />
    );
  }

  return (
    <div>
      <div style={{ display: "flex", gap: 8, marginBottom: 4, alignItems: "center", flexWrap: "wrap" }}>
        <button className="btn-g" style={{ height: 40, padding: "0 14px", fontSize: 13 }} onClick={onBack}>
          <Icon name="arrow-left" size={16} />返回
        </button>
        {canEdit && (
          <button className="btn-g" style={{ height: 40, padding: "0 14px", fontSize: 13 }} onClick={() => setEditing(true)}>
            <Icon name="edit" size={16} />编辑
          </button>
        )}
        <div
          style={{
            flex: 1,
            textAlign: "right",
            fontSize: 14,
            fontWeight: 600,
            minWidth: 0,
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
          }}
        >
          {currentPlan.favorite ? "★ " : ""}{currentPlan.name}
        </div>
      </div>

      {cycleContext && (
        <div className="exp-cycle-banner">
          <span>
            周期跟练 · <b className="num">第 {cycleContext.round} 轮 · D{cycleContext.dayIndex}</b>
            {cycleContext.dayTitle ? ` · ${cycleContext.dayTitle}` : ""}
          </span>
          {cycleContext.cycleName && (
            <span style={{ fontSize: 11, color: "var(--text-3)" }}>{cycleContext.cycleName}</span>
          )}
        </div>
      )}

      <PlanResultCard plan={currentPlan} />

      <div className="cta-bar">
        <button className="btn-p" onClick={() => setFinishing(true)}>
          <Icon name="check" size={16} />
          完成本次训练 · 记录数据
        </button>
      </div>
    </div>
  );
}

