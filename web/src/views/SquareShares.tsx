import { useEffect, useState } from "react";
import { api } from "../api";
import { cachedApi, getCached, invalidateCache } from "../cache";
import { Icon } from "../components/Icon";
import type { PlanModule, ShareRow, WorkoutPlanDetail } from "../types";
import { PlanRunner } from "./PlanRunner";

function kindMeta(kind: ShareRow["kind"]): {
  cls: "pt" | "self" | "gc";
  badge: string;
  short: string;
  savable: boolean;
} {
  if (kind === "pt_session") return { cls: "pt", badge: "私教 · 可抄课", short: "私教", savable: true };
  if (kind === "self_training") return { cls: "self", badge: "自训 · 可抄课", short: "自训", savable: true };
  return { cls: "gc", badge: "团课 · 推荐", short: "团课", savable: false };
}

export function SquarePane() {
  const [filter, setFilter] = useState<"" | "pt_session" | "self_training" | "group_class">("");
  const listPath = filter ? `/api/shares?kind=${filter}` : "/api/shares";
  const initialList = getCached<{ items: ShareRow[] }>(listPath);
  const [items, setItems] = useState<ShareRow[]>(() => initialList?.items || []);
  const [loading, setLoading] = useState(() => !initialList);
  const [opened, setOpened] = useState<ShareRow | null>(null);
  const [runPlan, setRunPlan] = useState<WorkoutPlanDetail | null>(null);

  useEffect(() => {
    let cancelled = false;
    const hit = getCached<{ items: ShareRow[] }>(listPath);
    if (hit) {
      setItems(hit.items || []);
      setLoading(false);
    } else {
      setLoading(true);
    }
    cachedApi<{ items: ShareRow[] }>(listPath, { ttlMs: 30_000 })
      .then((d) => {
        if (!cancelled) setItems(d.items || []);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [listPath]);

  if (runPlan) return <PlanRunner plan={runPlan} onBack={() => setRunPlan(null)} />;

  return (
    <>
      <div className="chips" style={{ marginTop: 14 }}>
        <button className={`chip ${filter === "" ? "on" : ""}`} onClick={() => setFilter("")}>全部</button>
        <button className={`chip ${filter === "pt_session" ? "on" : ""}`} onClick={() => setFilter("pt_session")}>私教</button>
        <button className={`chip ${filter === "self_training" ? "on" : ""}`} onClick={() => setFilter("self_training")}>自训</button>
        <button className={`chip ${filter === "group_class" ? "on" : ""}`} onClick={() => setFilter("group_class")}>团课</button>
      </div>

      {loading && <div className="loading">加载中…</div>}
      {!loading && items.length === 0 && (
        <div className="empty">
          <div className="empty-emoji"><Icon name="share" size={40} /></div>
          <div style={{ fontSize: 15, fontWeight: 600, marginBottom: 8 }}>广场空空如也</div>
          <div style={{ fontSize: 13, lineHeight: 1.8 }}>
            去「数据 · 历史」翻一节你喜欢的课，点分享
          </div>
        </div>
      )}

      {items.map((s) => (
        <ShareCard key={s.id} s={s} onOpen={() => setOpened(s)} />
      ))}

      {opened && (
        <ShareDetailModal
          share={opened}
          onClose={() => setOpened(null)}
          onRun={(plan) => {
            setOpened(null);
            setRunPlan(plan);
          }}
        />
      )}
    </>
  );
}

function ShareCard({ s, onOpen }: { s: ShareRow; onOpen: () => void }) {
  const meta = kindMeta(s.kind);
  return (
    <div className={`share-card ${meta.cls}`} onClick={onOpen}>
      <div className="share-card-top">
        <span className={`share-kind-badge ${meta.cls}`}>{meta.badge}</span>
        <span className="share-stats num">
          <Icon name="user" size={12} /> {s.view_count}
          {meta.savable && <> · <Icon name="save" size={12} /> {s.save_count}</>}
        </span>
      </div>
      <div className="share-title">{s.title}</div>
      <div className="share-meta">
        {meta.savable && s.plan_series && <span className="tag acc">{s.plan_series}</span>}
        {s.plan_part && <span className="tag">{s.plan_part}</span>}
        {s.trainer && <span className="tag">{s.trainer}</span>}
        {s.box_name && <span className="tag">{s.box_name}</span>}
        {s.session_date && <span className="tag num">{s.session_date}</span>}
      </div>
      {s.description && <div className="share-desc">"{s.description}"</div>}
      <div className="share-foot">
        <span className="share-author">by @{s.author_name || "匿名"}</span>
      </div>
    </div>
  );
}

interface ShareDetailResponse extends ShareRow {
  modules?: PlanModule[];
  goal_parts?: string[];
}

function ShareDetailModal({
  share,
  onClose,
  onRun,
}: {
  share: ShareRow;
  onClose: () => void;
  onRun: (plan: WorkoutPlanDetail) => void;
}) {
  const detailPath = `/api/shares/${share.id}`;
  const [detail, setDetail] = useState<ShareDetailResponse | null>(
    () => getCached<ShareDetailResponse>(detailPath),
  );
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    cachedApi<ShareDetailResponse>(detailPath, { ttlMs: 60_000 })
      .then((d) => { if (!cancelled) setDetail(d); })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [detailPath]);

  const meta = kindMeta(share.kind);

  const saveToPlan = async () => {
    setSaving(true);
    setMsg(null);
    try {
      const r = await api<{ plan_id: number }>(`/api/shares/${share.id}/save`, {
        method: "POST",
        body: JSON.stringify({ name: detail?.title || share.title }),
      });
      invalidateCache("/api/shares");
      setMsg(`已抄入我的计划（#${r.plan_id}）`);
    } catch (e: any) {
      setMsg("抄课失败: " + (e?.data?.message || e?.data?.error || e?.message));
    } finally {
      setSaving(false);
    }
  };

  const runNow = () => {
    if (!detail?.modules) return;
    const tmpPlan: WorkoutPlanDetail = {
      id: 0,
      name: detail.title,
      goal_parts: detail.goal_parts || [],
      stage: null,
      stage_name: null,
      duration_min: null,
      modules: detail.modules,
      source: "share_temp",
      reasoning: detail.description ? `${detail.title} · ${detail.description}` : detail.title,
    };
    onRun(tmpPlan);
  };

  return (
    <div className="share-mask" onClick={onClose}>
      <div className="share-detail" onClick={(e) => e.stopPropagation()}>
        <div className="share-detail-head">
          <button className="share-close" onClick={onClose}>×</button>
          <span className={`share-kind-badge ${meta.cls}`}>{meta.short}</span>
        </div>

        <h2 style={{ margin: "10px 0 6px", fontSize: 20, fontWeight: 650, lineHeight: 1.3 }}>
          {share.title}
        </h2>
        <div style={{ fontSize: 12.5, color: "var(--text-3)", marginBottom: 12 }} className="num">
          by @{share.author_name || "匿名"}
          {share.session_date && <> · {share.session_date}</>}
        </div>

        <div className="share-meta" style={{ marginBottom: 12 }}>
          {share.trainer && <span className="tag">教练 · {share.trainer}</span>}
          {share.box_name && <span className="tag">{share.box_name}</span>}
          {meta.savable && share.plan_series && <span className="tag acc">{share.plan_series}</span>}
          {share.plan_part && <span className="tag">{share.plan_part}</span>}
        </div>

        {share.description && (
          <div className="ai-reasoning" style={{ margin: "12px 0" }}>
            {share.description}
          </div>
        )}

        {meta.savable && (
          <div style={{ display: "flex", gap: 8, marginTop: 16, flexWrap: "wrap" }}>
            <button
              className="btn-p"
              style={{ flex: 1, height: 44, fontSize: 13, minWidth: 130 }}
              onClick={saveToPlan}
              disabled={saving || !detail}
            >
              <Icon name="save" size={16} />
              {saving ? "抄课中…" : "保存到我的计划"}
            </button>
            <button
              className="btn-g"
              style={{ flex: 1, height: 44, fontSize: 13, minWidth: 110, padding: "0 16px" }}
              onClick={runNow}
              disabled={!detail?.modules}
            >
              <Icon name="play" size={16} />
              直接开始
            </button>
          </div>
        )}
        {!meta.savable && (
          <div
            style={{
              fontSize: 13,
              color: "var(--text-2)",
              lineHeight: 1.7,
              marginTop: 12,
              padding: 12,
              background: "var(--surface-2)",
              borderRadius: 10,
            }}
          >
            团课无动作详情，建议直接去超级猩猩 App 搜「<b>{share.class_name || share.plan_title}</b>」预约课程。
          </div>
        )}

        {msg && <div className={msg.startsWith("已") ? "ok" : "err"} style={{ marginTop: 12 }}>{msg}</div>}

        {meta.savable && detail?.modules && (
          <>
            <div className="slabel" style={{ marginTop: 20 }}>动作清单 ACTIONS</div>
            {detail.modules.map((m, i) => (
              <div key={i} className="plan-module">
                <h4>{m.name}</h4>
                {m.items.map((it) => (
                  <div key={it.id} className="plan-item">
                    {it.image
                      ? <img src={it.image} alt="" loading="lazy" />
                      : <div style={{ width: 56, height: 56, background: "var(--surface-2)", borderRadius: 10, flexShrink: 0 }} />}
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div className="name">{it.name}</div>
                      <div className="sets">
                        <b style={{ color: "var(--text)" }}>{it.sets}组</b>
                        {" · "}
                        {it.duration_s ? `${it.duration_s}″` : it.reps ? `${it.reps}次` : ""}
                        {it.load_kg ? ` · ${it.load_kg}kg` : ""}
                        {it.rest_s ? ` · 歇${it.rest_s}s` : ""}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            ))}
          </>
        )}
      </div>
    </div>
  );
}

export function MySharesPane() {
  const [items, setItems] = useState<ShareRow[]>([]);
  const [loading, setLoading] = useState(true);

  const reload = async () => {
    setLoading(true);
    try {
      const d = await api<{ items: ShareRow[] }>("/api/shares/mine");
      setItems(d.items);
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    reload();
  }, []);

  const remove = async (id: number) => {
    if (!confirm("撤回这条分享？")) return;
    await api(`/api/shares/${id}`, { method: "DELETE" });
    invalidateCache("/api/shares");
    reload();
  };

  if (loading) return <div className="loading">加载中…</div>;
  if (items.length === 0) {
    return (
      <div className="empty">
        <div className="empty-emoji"><Icon name="share" size={40} /></div>
        <div style={{ fontSize: 15, fontWeight: 600, marginBottom: 8 }}>还没有分享过</div>
        <div style={{ fontSize: 13, lineHeight: 1.8 }}>
          去「数据 · 历史」翻一节你练得爽的课，分享给大家
        </div>
      </div>
    );
  }

  return (
    <>
      {items.map((s) => {
        const meta = kindMeta(s.kind);
        return (
          <div key={s.id} className={`share-card ${meta.cls}`}>
            <div className="share-card-top">
              <span className={`share-kind-badge ${meta.cls}`}>{meta.short}</span>
              <span className="share-stats num">
                <Icon name="user" size={12} /> {s.view_count}
                {meta.savable && <> · <Icon name="save" size={12} /> {s.save_count}</>}
              </span>
            </div>
            <div className="share-title">{s.title}</div>
            <div className="share-meta">
              {s.plan_part && <span className="tag">{s.plan_part}</span>}
              {s.trainer && <span className="tag">{s.trainer}</span>}
              {s.session_date && <span className="tag num">{s.session_date}</span>}
            </div>
            {s.description && <div className="share-desc">"{s.description}"</div>}
            <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
              <button className="btn-g" style={{ height: 34, fontSize: 12, padding: "0 12px" }} onClick={() => remove(s.id)}>
                <Icon name="trash" size={12} />撤回
              </button>
            </div>
          </div>
        );
      })}
    </>
  );
}
