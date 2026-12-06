import { useEffect, useMemo, useState } from "react";
import { api } from "../api";
import { cachedApi, getCached } from "../cache";
import { Icon } from "../components/Icon";

const MODULE_NAMES = ["神经肌肉激活", "主要练习", "辅助练习", "训练恢复"];

interface Item {
  id: number;
  name: string;
  image: string | null;
  primary_muscles?: string[];
  equipment?: string[];
  unilateral?: number;
  unit?: string | null;
  historical_max_kg?: number | null;
  sets: number;
  reps: number | null;
  duration_s: number | null;
  load_kg: number | null;
  rest_s: number;
  tempo: string | null;
  cue: string;
}

interface Module {
  name: string;
  items: Item[];
}

interface Props {
  plan: any;
  onCancel: () => void;
  onSaved: (updated: any) => void;
}

export function PlanEditor({ plan, onCancel, onSaved }: Props) {
  const [name, setName] = useState(plan.name);
  const [modules, setModules] = useState<Module[]>(() =>
    ensureAllModules(JSON.parse(JSON.stringify(plan.modules || [])))
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pickerForModule, setPickerForModule] = useState<number | null>(null);

  const save = async () => {
    setSaving(true); setError(null);
    try {
      const modulesToSave = modules.filter((m) => m.items.length > 0);
      const patchBody: any = {
        name: name.trim() || plan.name,
        modules: modulesToSave,
      };
      await api(`/api/plans/${plan.id}`, {
        method: "PATCH",
        body: JSON.stringify(patchBody),
      });
      const updated = await api<any>(`/api/plans/${plan.id}`);
      onSaved(updated);
    } catch (e: any) {
      setError(e?.data?.error || e?.message || "保存失败");
    } finally {
      setSaving(false);
    }
  };

  const removeItem = (mIdx: number, iIdx: number) => {
    setModules((prev) => {
      const next = [...prev];
      next[mIdx] = { ...next[mIdx], items: next[mIdx].items.filter((_, i) => i !== iIdx) };
      return next;
    });
  };
  const moveItem = (mIdx: number, iIdx: number, dir: -1 | 1) => {
    setModules((prev) => {
      const next = [...prev];
      const items = [...next[mIdx].items];
      const to = iIdx + dir;
      if (to < 0 || to >= items.length) return prev;
      [items[iIdx], items[to]] = [items[to], items[iIdx]];
      next[mIdx] = { ...next[mIdx], items };
      return next;
    });
  };
  const moveItemToModule = (fromM: number, iIdx: number, toM: number) => {
    if (fromM === toM) return;
    setModules((prev) => {
      const next = [...prev];
      const item = next[fromM].items[iIdx];
      next[fromM] = { ...next[fromM], items: next[fromM].items.filter((_, i) => i !== iIdx) };
      next[toM] = { ...next[toM], items: [...next[toM].items, item] };
      return next;
    });
  };
  /** 批量加入动作（多选） */
  const addItems = (mIdx: number, exs: any[]) => {
    const newItems: Item[] = exs.map((ex) => ({
      id: ex.id,
      name: ex.name,
      image: ex.image,
      primary_muscles: ex.primary_muscles || [],
      equipment: ex.equipment || [],
      unilateral: ex.unilateral,
      unit: ex.unit,
      historical_max_kg: ex.max_load_kg,
      // 计划期只用作占位默认值，实际训练时会覆盖
      sets: 3,
      reps: ex.unit === "SECOND" ? null : 12,
      duration_s: ex.unit === "SECOND" ? 30 : null,
      load_kg: null,
      rest_s: 60,
      tempo: null,
      cue: "",
    }));
    setModules((prev) => {
      const next = [...prev];
      next[mIdx] = { ...next[mIdx], items: [...next[mIdx].items, ...newItems] };
      return next;
    });
    setPickerForModule(null);
  };

  // 已在编辑器里的动作 id 集合（避免重复添加）
  const usedIds = new Set(modules.flatMap((m) => m.items.map((it) => it.id)));

  return (
    <div>
      <div style={{ display: "flex", gap: 8, marginBottom: 12, alignItems: "center", flexWrap: "wrap" }}>
        <button className="btn-g" style={{ height: 40, padding: "0 14px", fontSize: 13 }} onClick={onCancel}>
          <Icon name="arrow-left" size={16} />取消
        </button>
        <button className="btn-p" style={{ height: 40, padding: "0 16px", fontSize: 13 }} onClick={save} disabled={saving}>
          <Icon name="save" size={16} />{saving ? "保存中…" : "保存修改"}
        </button>
        <div style={{ flex: 1, textAlign: "right", color: "var(--text-3)", fontSize: 12 }}>编辑模式</div>
      </div>

      {/* 计划名称 */}
      <div style={{ marginBottom: 14 }}>
        <div style={{ fontSize: 11, color: "var(--text-3)", marginBottom: 6, letterSpacing: ".08em" }}>计划名称</div>
        <input value={name} onChange={(e) => setName(e.target.value)} className="auth-input" />
      </div>

      {/* 使用提示 */}
      <div className="ai-reasoning" style={{ marginBottom: 16, fontSize: 12.5, lineHeight: 1.7 }}>
        <b>📋 编辑模式说明</b><br />
        这里只负责<b>编排动作顺序</b>。<br />
        每组的实际重量、次数、间歇会在 <b>「开始训练 → 完成训练」</b> 时记录，那时数据才落库。
      </div>

      {error && <div className="err" style={{ marginBottom: 10 }}>{error}</div>}

      {modules.map((m, mIdx) => (
        <div key={mIdx} className="plan-module">
          <h4 style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <span>{m.name}</span>
            <span style={{ fontSize: 11, color: "var(--text-3)" }}>{m.items.length} 个动作</span>
          </h4>
          {m.items.map((it, iIdx) => (
            <ItemRow
              key={`${mIdx}-${iIdx}-${it.id}`}
              item={it}
              currentModuleIdx={mIdx}
              onRemove={() => removeItem(mIdx, iIdx)}
              onMoveUp={() => moveItem(mIdx, iIdx, -1)}
              onMoveDown={() => moveItem(mIdx, iIdx, +1)}
              onMoveModule={(toM) => moveItemToModule(mIdx, iIdx, toM)}
              canUp={iIdx > 0}
              canDown={iIdx < m.items.length - 1}
            />
          ))}
          <button className="editor-add" onClick={() => setPickerForModule(mIdx)}>
            <Icon name="plus" size={14} />添加动作到「{m.name}」
          </button>
        </div>
      ))}

      {pickerForModule !== null && (
        <ExercisePicker
          moduleLabel={modules[pickerForModule].name}
          alreadyUsed={usedIds}
          onSelect={(exs) => addItems(pickerForModule, exs)}
          onClose={() => setPickerForModule(null)}
        />
      )}
    </div>
  );
}

function ensureAllModules(mods: Module[]): Module[] {
  const map = new Map(mods.map((m) => [m.name, m]));
  const out: Module[] = [];
  for (const n of MODULE_NAMES) {
    if (map.has(n)) out.push(map.get(n)!);
    else out.push({ name: n, items: [] });
  }
  for (const m of mods) if (!MODULE_NAMES.includes(m.name)) out.push(m);
  return out;
}

// ============ ItemRow ============
function ItemRow({ item, currentModuleIdx, onRemove, onMoveUp, onMoveDown, onMoveModule, canUp, canDown }: {
  item: Item;
  currentModuleIdx: number;
  onRemove: () => void;
  onMoveUp: () => void;
  onMoveDown: () => void;
  onMoveModule: (toIdx: number) => void;
  canUp: boolean;
  canDown: boolean;
}) {
  return (
    <div className="editor-item-row">
      <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
        {item.image
          ? <img src={item.image} alt="" style={{ width: 44, height: 44, borderRadius: 8, objectFit: "cover", flexShrink: 0 }} />
          : <div style={{ width: 44, height: 44, background: "var(--surface-2)", borderRadius: 8, flexShrink: 0 }} />}
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontWeight: 500, fontSize: 14 }}>{item.name}</div>
          <div style={{ fontSize: 11.5, color: "var(--text-3)", marginTop: 3 }}>
            {(item.primary_muscles || []).slice(0, 3).join(" · ") || "—"}
            {item.historical_max_kg ? <span style={{ marginLeft: 8, color: "var(--accent)" }}>历史 {item.historical_max_kg}kg</span> : null}
          </div>
        </div>
      </div>

      <div style={{ display: "flex", gap: 6, marginTop: 8, flexWrap: "wrap", alignItems: "center" }}>
        <button className="editor-mini" disabled={!canUp} onClick={onMoveUp}>
          <Icon name="arrow-up" size={12} />
        </button>
        <button className="editor-mini" disabled={!canDown} onClick={onMoveDown}>
          <Icon name="arrow-down" size={12} />
        </button>
        <select value={currentModuleIdx} onChange={(e) => onMoveModule(Number(e.target.value))} className="editor-select">
          {MODULE_NAMES.map((n, i) => <option key={n} value={i}>移到 · {n}</option>)}
        </select>
        <div style={{ flex: 1 }} />
        <button className="editor-mini red" onClick={onRemove}>
          <Icon name="trash" size={12} />删除
        </button>
      </div>
    </div>
  );
}

// ============ ExercisePicker（多选版） ============
function ExercisePicker({ moduleLabel, alreadyUsed, onSelect, onClose }: {
  moduleLabel: string;
  alreadyUsed: Set<number>;
  onSelect: (exs: any[]) => void;
  onClose: () => void;
}) {
  const CATALOG_PATH = "/api/exercises/catalog";
  const [q, setQ] = useState("");
  const [muscle, setMuscle] = useState("");
  const initialCatalog = getCached<{ items: any[]; muscles: any[] }>(CATALOG_PATH);
  const [catalog, setCatalog] = useState<{ items: any[]; muscles: any[] } | null>(() => initialCatalog);
  const [loading, setLoading] = useState(() => !initialCatalog);
  // 选中的 exercise 完整对象（保序）
  const [selected, setSelected] = useState<any[]>([]);
  const selectedIds = new Set(selected.map((x) => x.id));

  useEffect(() => {
    let cancelled = false;
    if (!getCached(CATALOG_PATH)) setLoading(true);
    cachedApi<{ items: any[]; muscles: any[] }>(CATALOG_PATH, { ttlMs: 300_000 })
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
  const items = useMemo(() => {
    const all = catalog?.items || [];
    const qNorm = q.trim().toLowerCase();
    const filtered = !qNorm && !muscle
      ? all
      : all.filter((ex: any) => {
          if (qNorm && !String(ex.name || "").toLowerCase().includes(qNorm)) return false;
          if (
            muscle &&
            !(ex.primary_muscles || []).includes(muscle) &&
            !(ex.secondary_muscles || []).includes(muscle)
          ) {
            return false;
          }
          return true;
        });
    return filtered.slice(0, 60);
  }, [catalog, q, muscle]);

  const toggle = (ex: any) => {
    if (alreadyUsed.has(ex.id)) return;
    setSelected((prev) => {
      if (prev.some((x) => x.id === ex.id)) return prev.filter((x) => x.id !== ex.id);
      return [...prev, ex];
    });
  };

  const confirm = () => {
    if (selected.length === 0) return;
    onSelect(selected);
  };

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal picker-modal" onClick={(e) => e.stopPropagation()}>
        <div className="picker-head">
          <div style={{ flex: 1 }}>
            <div style={{ fontSize: 15, fontWeight: 600 }}>选择动作</div>
            <div style={{ fontSize: 11.5, color: "var(--text-3)", marginTop: 2 }}>加入「{moduleLabel}」· 可多选</div>
          </div>
          <button className="share-close" onClick={onClose}>×</button>
        </div>

        <div className="picker-filters">
          <input type="search" placeholder="🔍 搜索动作名" value={q} onChange={(e) => setQ(e.target.value)}
                 className="auth-input" style={{ flex: 1, minWidth: 140 }} />
          <select value={muscle} onChange={(e) => setMuscle(e.target.value)} className="picker-select">
            <option value="">全部肌群</option>
            {muscles.map((m: any) => <option key={m.name} value={m.name}>{m.name} ({m.n})</option>)}
          </select>
        </div>

        <div className="picker-list">
          {loading && <div className="loading">加载中…</div>}
          {!loading && items.length === 0 && <div className="empty">没找到</div>}

          {items.map((ex) => {
            const used = alreadyUsed.has(ex.id);
            const sel = selectedIds.has(ex.id);
            return (
              <div key={ex.id} onClick={() => toggle(ex)}
                   className={`picker-item ${sel ? "on" : ""} ${used ? "disabled" : ""}`}>
                <div className={`picker-check ${sel ? "on" : ""}`}>
                  {used ? "已加" : sel ? "✓" : ""}
                </div>
                {ex.image
                  ? <img src={ex.image} alt="" />
                  : <div className="picker-noimg" />}
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 13, fontWeight: 500 }}>{ex.name}</div>
                  <div style={{ fontSize: 11, color: "var(--text-3)", marginTop: 2, display: "flex", gap: 4, flexWrap: "wrap" }}>
                    {(ex.primary_muscles || []).slice(0, 3).map((m: string) => <span key={m} className="tag mus">{m}</span>)}
                    {ex.max_load_kg && <span className="tag num">历史 {ex.max_load_kg}kg</span>}
                  </div>
                </div>
              </div>
            );
          })}
        </div>

        <div className="picker-foot">
          <div className="picker-count num">
            已选 <b>{selected.length}</b> 个
          </div>
          <button className="btn-p" style={{ height: 40, fontSize: 13, padding: "0 20px" }}
                  onClick={confirm} disabled={selected.length === 0}>
            <Icon name="check" size={14} />
            加入{selected.length > 0 ? `（${selected.length}）` : ""}
          </button>
        </div>
      </div>
    </div>
  );
}
