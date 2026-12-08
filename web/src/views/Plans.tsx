import { useEffect, useState } from "react";
import { api } from "../api";
import { Icon } from "../components/Icon";
import type { PlanRow, WorkoutPlanDetail } from "../types";
import { CycleWorkspace } from "./CycleWorkspace";
import { PlanRunner } from "./PlanRunner";
import { MySharesPane, SquarePane } from "./SquareShares";

type Tab = "cycle" | "mine" | "square" | "shared";

export default function PlansView() {
  const [tab, setTab] = useState<Tab>("cycle");

  return (
    <>
      <div className="seg" style={{ marginTop: 22 }}>
        <button className={tab === "cycle" ? "on" : ""} onClick={() => setTab("cycle")}>当前周期</button>
        <button className={tab === "mine" ? "on" : ""} onClick={() => setTab("mine")}>我的计划</button>
        <button className={tab === "square" ? "on" : ""} onClick={() => setTab("square")}>广场</button>
        <button className={tab === "shared" ? "on" : ""} onClick={() => setTab("shared")}>我分享的</button>
      </div>

      <div className="pane">
        {tab === "cycle" && <CycleWorkspace />}
        {tab === "mine" && <MinePlans />}
        {tab === "square" && <SquarePane />}
        {tab === "shared" && <MySharesPane />}
      </div>
    </>
  );
}

function MinePlans() {
  const [items, setItems] = useState<PlanRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [opened, setOpened] = useState<WorkoutPlanDetail | null>(null);
  const [error, setError] = useState<string | null>(null);

  const reload = async () => {
    setLoading(true);
    try {
      const d = await api<{ items: PlanRow[] }>("/api/plans");
      setItems(d.items);
    } catch (e: any) {
      setError(e?.message || "加载失败");
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    reload();
  }, []);

  const open = async (id: number) => {
    try {
      const d = await api<WorkoutPlanDetail>(`/api/plans/${id}`);
      api(`/api/plans/${id}/use`, { method: "POST" }).catch(() => {});
      setOpened(d);
    } catch (e: any) {
      setError(e?.message || "打开失败");
    }
  };
  const toggleFav = async (row: PlanRow) => {
    await api(`/api/plans/${row.id}`, { method: "PATCH", body: JSON.stringify({ favorite: !row.favorite }) });
    reload();
  };
  const rename = async (row: PlanRow) => {
    const n = prompt("新名称", row.name);
    if (!n || n.trim() === row.name) return;
    await api(`/api/plans/${row.id}`, { method: "PATCH", body: JSON.stringify({ name: n.trim() }) });
    reload();
  };
  const remove = async (row: PlanRow) => {
    if (!confirm(`删除「${row.name}」？`)) return;
    await api(`/api/plans/${row.id}`, { method: "DELETE" });
    reload();
  };

  if (opened) {
    return (
      <PlanRunner
        plan={opened}
        onBack={() => {
          setOpened(null);
          reload();
        }}
      />
    );
  }

  const favs = items.filter((p) => p.favorite);
  const others = items.filter((p) => !p.favorite);

  return (
    <>
      {loading && <div className="loading">加载中…</div>}
      {error && <div className="err">{error}</div>}

      {!loading && items.length === 0 && (
        <div className="empty">
          <div className="empty-emoji"><Icon name="cal" size={40} /></div>
          <div style={{ fontSize: 15, fontWeight: 600, marginBottom: 8 }}>还没有训练计划</div>
          <div style={{ fontSize: 13, lineHeight: 1.8 }}>
            去「生成」页排一份，或从「数据 · 历史」把过去的课保存下来，或去「广场」抄一节
          </div>
        </div>
      )}

      {favs.length > 0 && <div className="slabel">收藏 FAVORITES</div>}
      {favs.map((p) => (
        <PlanCard
          key={p.id}
          p={p}
          onOpen={() => open(p.id)}
          onFav={() => toggleFav(p)}
          onRename={() => rename(p)}
          onRemove={() => remove(p)}
        />
      ))}

      {others.length > 0 && <div className="slabel">全部 ALL</div>}
      {others.map((p) => (
        <PlanCard
          key={p.id}
          p={p}
          onOpen={() => open(p.id)}
          onFav={() => toggleFav(p)}
          onRename={() => rename(p)}
          onRemove={() => remove(p)}
        />
      ))}
    </>
  );
}

function PlanCard({
  p,
  onOpen,
  onFav,
  onRename,
  onRemove,
}: {
  p: PlanRow;
  onOpen: () => void;
  onFav: () => void;
  onRename: () => void;
  onRemove: () => void;
}) {
  const parts = (p.goal_parts || []).join("+") || "未分类";
  const sourceLabel =
    p.source === "from_session" ? "复制自历史课" : p.source === "from_share" ? "抄自广场分享" : "";
  return (
    <div className="plancard">
      <div className="plan-top">
        <span className="plan-tag">
          {parts}{p.stage ? ` · ${p.stage}` : ""}
        </span>
        <button className={`fav ${p.favorite ? "on" : ""}`} onClick={onFav}>
          <Icon name="star" />
        </button>
      </div>
      <h3 onClick={onOpen} style={{ cursor: "pointer" }}>{p.name}</h3>
      <p className="plan-sub">
        {p.use_count > 0
          ? <>练过 <span className="num">{p.use_count}</span> 次{p.last_used_at ? <> · 上次 <span className="num">{p.last_used_at.slice(5, 16).replace("T", " ")}</span></> : null}</>
          : "未开练"}
        {p.duration_min ? <> · <span className="num">{p.duration_min} min</span></> : null}
        {sourceLabel && <> · {sourceLabel}</>}
      </p>
      <div className="plan-actions">
        <button className="btn-p" onClick={onOpen}>
          <Icon name="play" size={16} />开始训练
        </button>
        <button className="icon-btn" onClick={onRename} title="改名">
          <Icon name="edit" />
        </button>
        <button className="icon-btn red" onClick={onRemove} title="删除">
          <Icon name="trash" />
        </button>
      </div>
    </div>
  );
}
