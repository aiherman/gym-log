import { useEffect, useState } from "react";
import { api } from "../api";
import { cachedApi, getCached } from "../cache";
import { Icon } from "../components/Icon";
import Modal from "../components/Modal";
import type { Exercise } from "../types";

const CATEGORY_LABEL: Record<string, string> = {
  strength: "力量",
  hypertrophy: "肌肥大",
  mobility: "拉伸",
  activation: "激活",
  stability: "稳定",
  cardio: "有氧",
  recovery: "SMR放松",
  assessment: "评估",
};

const DEFAULT_FIRST_PAGE_PATH = "/api/exercises?limit=36&offset=0";

export default function ExercisesView() {
  const cachedFirstPage = getCached<{ items: Exercise[]; total: number }>(DEFAULT_FIRST_PAGE_PATH);
  const [muscles, setMuscles] = useState<{ name: string; n: number }[]>(
    () => getCached<{ muscles: { name: string; n: number }[] }>("/api/muscles")?.muscles || [],
  );
  const [equipment, setEquipment] = useState<{ name: string; n: number }[]>(
    () => getCached<{ equipment: { name: string; n: number }[] }>("/api/equipment")?.equipment || [],
  );
  const [items, setItems] = useState<Exercise[]>(() => cachedFirstPage?.items || []);
  const [total, setTotal] = useState(() => cachedFirstPage?.total || 0);
  const [loading, setLoading] = useState(false);
  const [q, setQ] = useState("");
  const [debouncedQ, setDebouncedQ] = useState("");
  const [muscle, setMuscle] = useState("");
  const [equip, setEquip] = useState("");
  const [cat, setCat] = useState("");
  const [offset, setOffset] = useState(0);
  const LIMIT = 36;
  const [selected, setSelected] = useState<Exercise | null>(null);

  useEffect(() => {
    cachedApi<{ muscles: { name: string; n: number }[] }>("/api/muscles", { ttlMs: 300_000 })
      .then((d) => setMuscles(d.muscles || []));
    cachedApi<{ equipment: { name: string; n: number }[] }>("/api/equipment", { ttlMs: 300_000 })
      .then((d) => setEquipment(d.equipment || []));
  }, []);

  useEffect(() => {
    const t = setTimeout(() => {
      setDebouncedQ(q);
      setOffset(0);
    }, 250);
    return () => clearTimeout(t);
  }, [q]);

  useEffect(() => {
    let cancelled = false;
    const isDefaultFirstPage = !debouncedQ && !muscle && !equip && !cat && offset === 0;
    const path = isDefaultFirstPage
      ? DEFAULT_FIRST_PAGE_PATH
      : (() => {
          const params = new URLSearchParams({ limit: String(LIMIT), offset: String(offset) });
          if (debouncedQ) params.set("q", debouncedQ);
          if (muscle) params.set("muscle", muscle);
          if (equip) params.set("equipment", equip);
          if (cat) params.set("category", cat);
          return `/api/exercises?${params}`;
        })();

    const hasCachedDefault = isDefaultFirstPage && Boolean(getCached(DEFAULT_FIRST_PAGE_PATH));
    if (!hasCachedDefault) setLoading(true);

    const req = isDefaultFirstPage
      ? cachedApi<{ items: Exercise[]; total: number }>(path, { ttlMs: 120_000 })
      : api<{ items: Exercise[]; total: number }>(path);

    req
      .then((d) => {
        if (cancelled) return;
        setItems((prev) => (offset === 0 ? d.items : [...prev, ...d.items]));
        setTotal(d.total);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [debouncedQ, muscle, equip, cat, offset]);

  const onFilterChange = (setter: (v: string) => void, value: string) => {
    setter(value);
    setOffset(0);
  };

  return (
    <>
      <div className="searchbar">
        <label className="search">
          <Icon name="search" style={{ color: "var(--text-3)" }} />
          <input placeholder={`搜索 ${total} 个动作`} value={q} onChange={(e) => setQ(e.target.value)} />
        </label>
      </div>

      <div className="filters">
        <div className="selwrap">
          <select value={muscle} onChange={(e) => onFilterChange(setMuscle, e.target.value)}>
            <option value="">全部肌群</option>
            {muscles.map((m) => <option key={m.name} value={m.name}>{m.name} ({m.n})</option>)}
          </select>
        </div>
        <div className="selwrap">
          <select value={equip} onChange={(e) => onFilterChange(setEquip, e.target.value)}>
            <option value="">全部器械</option>
            {equipment.map((m) => <option key={m.name} value={m.name}>{m.name} ({m.n})</option>)}
          </select>
        </div>
        <div className="selwrap">
          <select value={cat} onChange={(e) => onFilterChange(setCat, e.target.value)}>
            <option value="">全部类型</option>
            {Object.entries(CATEGORY_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        </div>
      </div>

      <div className="result-meta">
        <span className="cnt">共 <b className="num">{total}</b> 个动作</span>
      </div>

      {loading && items.length === 0 && <div className="loading">加载中…</div>}
      {!loading && items.length === 0 && <div className="empty">未找到匹配的动作</div>}

      <div className="grid">
        {items.map((ex) => (
          <div key={ex.id} className="excard" onClick={() => setSelected(ex)}>
            <div className="thumb">
              {ex.image
                ? <img src={ex.image} loading="lazy" alt={ex.name} />
                : <Icon name="db" />}
              <span className="lvl">L{ex.difficulty}</span>
            </div>
            <div className="exname">{ex.name}</div>
            <div className="exmeta">
              {(ex.primary_muscles || [])[0] || "—"}
              {ex.equipment?.[0] ? ` · ${ex.equipment[0]}` : ""}
            </div>
          </div>
        ))}
      </div>

      {items.length < total && (
        <div style={{ textAlign: "center", marginTop: 24 }}>
          <button
            className="btn-g"
            style={{ width: "auto", padding: "0 24px", height: 44 }}
            onClick={() => setOffset((prev) => prev + LIMIT)}
            disabled={loading}
          >
            {loading ? "加载中…" : `加载更多 · 还有 ${Math.max(0, total - items.length)} 个`}
          </button>
        </div>
      )}

      {selected && <ExerciseModal ex={selected} onClose={() => setSelected(null)} />}
      <div style={{ height: 20 }} />
    </>
  );
}

function ExerciseModal({ ex, onClose }: { ex: Exercise; onClose: () => void }) {
  const [detail, setDetail] = useState<{ history?: any[] } | null>(null);
  const [pr, setPr] = useState<{ date: string; max_load_kg: number; reps: number | null }[]>([]);
  useEffect(() => {
    api<{ history?: any[] }>(`/api/exercises/${ex.id}`).then(setDetail);
    api<{ series?: { date: string; max_load_kg: number; reps: number | null }[] }>(`/api/stats/pr/${ex.id}`).then((d) =>
      setPr(d.series || []),
    );
  }, [ex.id]);

  const overallMax = pr.length ? Math.max(...pr.map((p) => p.max_load_kg)) : 0;

  return (
    <Modal onClose={onClose}>
      <div style={{ display: "flex", gap: 14, paddingBottom: 16, borderBottom: "1px solid var(--border)", flexWrap: "wrap" }}>
        {ex.image && (
          <img
            src={ex.image}
            alt={ex.name}
            style={{ width: 120, height: 160, borderRadius: 14, objectFit: "cover", flexShrink: 0 }}
          />
        )}
        <div style={{ flex: 1, minWidth: 200 }}>
          <h2 style={{ fontSize: 18, fontWeight: 650, margin: "0 0 8px" }}>{ex.name}</h2>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 5, marginBottom: 8 }}>
            {(ex.primary_muscles || []).map((m) => <span key={m} className="tag acc">{m}</span>)}
            {(ex.secondary_muscles || []).map((m) => <span key={m} className="tag">{m}</span>)}
          </div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 5, marginBottom: 8 }}>
            {(ex.equipment || []).map((e) => <span key={e} className="tag">{e}</span>)}
            <span className="tag num">L{ex.difficulty}</span>
            {ex.unilateral ? <span className="tag">单侧</span> : null}
          </div>
          <div style={{ fontSize: 12.5, color: "var(--text-3)" }} className="num">
            练过 {ex.total_occurrences} 次{ex.max_load_kg ? ` · 最重 ${ex.max_load_kg}kg` : ""}
          </div>
        </div>
      </div>

      {pr.length > 0 && (
        <div style={{ padding: "18px 0", borderBottom: "1px solid var(--border)" }}>
          <div className="slabel" style={{ margin: "0 0 12px" }}>负重进阶 PROGRESS</div>
          <div style={{ display: "flex", alignItems: "flex-end", gap: 3, height: 100 }}>
            {pr.map((p) => (
              <div
                key={p.date}
                title={`${p.date}: ${p.max_load_kg}kg × ${p.reps ?? "?"}`}
                style={{
                  flex: 1,
                  minWidth: 3,
                  background: p.max_load_kg === overallMax ? "var(--accent)" : "var(--surface-2)",
                  height: `${(p.max_load_kg / overallMax) * 100}%`,
                  borderRadius: "3px 3px 1px 1px",
                }}
              />
            ))}
          </div>
          <div style={{ display: "flex", justifyContent: "space-between", fontSize: 11, color: "var(--text-3)", marginTop: 8 }} className="num">
            <span>{pr[0]?.date}</span>
            <span style={{ color: "var(--accent)" }}>PR {overallMax}kg</span>
            <span>{pr[pr.length - 1]?.date}</span>
          </div>
        </div>
      )}

      {detail?.history && detail.history.length > 0 && (
        <div style={{ paddingTop: 16 }}>
          <div className="slabel" style={{ margin: "0 0 12px" }}>最近 20 次执行 HISTORY</div>
          {detail.history.slice(0, 20).map((h, i) => (
            <div key={i} className="hrow" style={{ padding: "12px 0" }}>
              <span className="hdate">{h.date?.slice(5)}</span>
              <span className="htitle">
                <div style={{ fontSize: 12.5, color: "var(--text-2)" }} className="num">
                  {(h.sets || []).filter((s: any) => s.required).map((s: any, j: number) => (
                    <span key={j} style={{ marginRight: 12 }}>
                      {s.rm_kg ? `${s.rm_kg}kg` : s.second ? `${s.second}s` : ""}
                      {s.times ? `×${s.times}` : ""}
                    </span>
                  ))}
                </div>
              </span>
              <span className="hwho">{(h.trainer || "").slice(0, 3)}</span>
            </div>
          ))}
        </div>
      )}
    </Modal>
  );
}
