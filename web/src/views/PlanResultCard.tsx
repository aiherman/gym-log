import { Icon } from "../components/Icon";

/** 通用训练计划展示卡 —— AI 生成结果 + 打开保存计划都用它 */
export function PlanResultCard({ plan }: { plan: any }) {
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
          {m.items.map((it: any) => (
            <div key={it.id} className="plan-item">
              {it.image
                ? <img src={it.image} alt="" loading="lazy" />
                : <div style={{ width: 56, height: 56, background: "var(--surface-2)", borderRadius: 10, display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
                    <Icon name="db" style={{ color: "var(--text-3)" }} />
                  </div>}
              <div style={{ flex: 1, minWidth: 0 }}>
                <div className="name">{it.name}</div>
                <div className="sets">
                  <b style={{ color: "var(--text)" }}>{it.sets}组</b>
                  {" · "}
                  {it.duration_s ? `${it.duration_s}″` : it.reps ? `${it.reps}次` : ""}
                  {it.load_kg ? ` · ${it.load_kg}kg` : ""}
                  {it.rest_s ? ` · 歇${it.rest_s}s` : ""}
                  {it.tempo ? ` · ${it.tempo}` : ""}
                  {it.unilateral ? " · 单侧" : ""}
                </div>
                {it.cue && <div className="cue">{it.cue}</div>}
                {it.historical_max_kg && it.load_kg && (
                  <div className="reason">
                    历史最重 <span className="num" style={{ color: "var(--text-2)" }}>{it.historical_max_kg}kg</span>
                    {" · 本次 "}
                    <span className="num" style={{ color: "var(--accent)" }}>{Math.round((it.load_kg / it.historical_max_kg) * 100)}%</span>
                  </div>
                )}
              </div>
            </div>
          ))}
        </div>
      ))}
    </>
  );
}
