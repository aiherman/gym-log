import { useEffect, useMemo, useState } from "react";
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

interface ExerciseCatalog {
  total: number;
  items: Exercise[];
  muscles: { name: string; n: number }[];
  equipment: { name: string; n: number }[];
}

const CATALOG_PATH = "/api/exercises/catalog";
const PAGE_SIZE = 36;

export default function ExercisesView() {
  const initialCatalog = getCached<ExerciseCatalog>(CATALOG_PATH);
  const [catalog, setCatalog] = useState<ExerciseCatalog | null>(() => initialCatalog);
  const [loading, setLoading] = useState(() => !initialCatalog);
  const [q, setQ] = useState("");
  const [muscle, setMuscle] = useState("");
  const [equip, setEquip] = useState("");
  const [cat, setCat] = useState("");
  const [displayCount, setDisplayCount] = useState(PAGE_SIZE);
  const [selected, setSelected] = useState<Exercise | null>(null);

  useEffect(() => {
    let cancelled = false;
    if (!getCached<ExerciseCatalog>(CATALOG_PATH)) setLoading(true);
    cachedApi<ExerciseCatalog>(CATALOG_PATH, { ttlMs: 300_000 })
      .then((d) => {
        if (!cancelled) setCatalog(d);
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const muscles = catalog?.muscles || [];
  const equipment = catalog?.equipment || [];

  const filtered = useMemo(() => {
    const all = catalog?.items || [];
    const qNorm = q.trim().toLowerCase();
    if (!qNorm && !muscle && !equip && !cat) return all;
    return all.filter((ex) => {
      if (qNorm && !ex.name.toLowerCase().includes(qNorm)) return false;
      if (cat && ex.category !== cat) return false;
      if (
        muscle &&
        !(ex.primary_muscles || []).includes(muscle) &&
        !(ex.secondary_muscles || []).includes(muscle)
      ) {
        return false;
      }
      if (equip && !(ex.equipment || []).includes(equip)) return false;
      return true;
    });
  }, [catalog, q, muscle, equip, cat]);

  const items = useMemo(() => filtered.slice(0, displayCount), [filtered, displayCount]);
  const total = filtered.length;
  const catalogTotal = catalog?.total ?? total;

  const onFilterChange = (setter: (v: string) => void, value: string) => {
    setter(value);
    setDisplayCount(PAGE_SIZE);
  };

  return (
    <>
      <div className="searchbar">
        <label className="search">
          <Icon name="search" style={{ color: "var(--text-3)" }} />
          <input
            placeholder={`搜索 ${catalogTotal} 个动作`}
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              setDisplayCount(PAGE_SIZE);
            }}
          />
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

      {loading && !catalog && <div className="loading">加载中…</div>}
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
            onClick={() => setDisplayCount((prev) => prev + PAGE_SIZE)}
          >
            {`加载更多 · 还有 ${Math.max(0, total - items.length)} 个`}
          </button>
        </div>
      )}

      {selected && <ExerciseModal ex={selected} onClose={() => setSelected(null)} />}
      <div style={{ height: 20 }} />
    </>
  );
}

function ExerciseModal({ ex, onClose }: { ex: Exercise; onClose: () => void }) {
  const detailPath = `/api/exercises/${ex.id}`;
  const prPath = `/api/stats/pr/${ex.id}`;
  const [detail, setDetail] = useState<{ history?: any[] } | null>(
    () => getCached<{ history?: any[] }>(detailPath),
  );
  const [pr, setPr] = useState<{ date: string; max_load_kg: number; reps: number | null }[]>(
    () => getCached<{ series?: { date: string; max_load_kg: number; reps: number | null }[] }>(prPath)?.series || [],
  );
  useEffect(() => {
    let cancelled = false;
    cachedApi<{ history?: any[] }>(detailPath, { ttlMs: 60_000 })
      .then((d) => { if (!cancelled) setDetail(d); })
      .catch(() => {});
    cachedApi<{ series?: { date: string; max_load_kg: number; reps: number | null }[] }>(prPath, { ttlMs: 60_000 })
      .then((d) => { if (!cancelled) setPr(d.series || []); })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [detailPath, prPath]);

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
