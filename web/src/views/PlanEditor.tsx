import { useEffect, useMemo, useState } from "react";
import { api } from "../api";
import { cachedApi, getCached } from "../cache";
import { Icon } from "../components/Icon";
import "../styles-exp.css";
import type { PlanItem, SetType } from "../types";

const MODULE_NAMES = ["神经肌肉激活", "主要练习", "辅助练习", "训练恢复"];

const SET_TYPE_OPTIONS: { value: "" | SetType; label: string }[] = [
  { value: "", label: "默认" },
  { value: "working", label: "正式 (N)" },
  { value: "warmup", label: "热身 (W)" },
  { value: "dropset", label: "递减 (D)" },
  { value: "superset", label: "超级 (S)" },
];

const SET_TYPE_SHORT: Record<string, { label: string; cls: string }> = {
  working: { label: "正式", cls: "set-working" },
  warmup: { label: "热身", cls: "set-warmup" },
  dropset: { label: "递减", cls: "set-dropset" },
  superset: { label: "超级", cls: "set-superset" },
  other: { label: "其他", cls: "set-other" },
};

function parseRepsRange(range: PlanItem["reps_range"]): [string, string] {
  if (Array.isArray(range) && range.length >= 2) {
    return [range[0] != null ? String(range[0]) : "", range[1] != null ? String(range[1]) : ""];
  }
  if (typeof range === "string" && range.trim()) {
    const m = range.match(/(\d+)\s*[-–~]\s*(\d+)/);
    if (m) return [m[1], m[2]];
    const single = range.match(/(\d+)/);
    if (single) return [single[1], single[1]];
  }
  return ["", ""];
}

function formatRangeBadge(range: PlanItem["reps_range"]): string | null {
  const [lo, hi] = parseRepsRange(range);
  if (!lo && !hi) return null;
  if (lo && hi) return lo === hi ? `${lo}次` : `${lo}-${hi}次`;
  return `${lo || hi}次`;
}

interface Module {
  name: string;
  items: PlanItem[];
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

  const updateItem = (mIdx: number, iIdx: number, patch: Partial<PlanItem>) => {
    setModules((prev) => {
      const next = [...prev];
      const items = [...next[mIdx].items];
      items[iIdx] = { ...items[iIdx], ...patch };
      next[mIdx] = { ...next[mIdx], items };
      return next;
    });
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
    const modName = modules[mIdx]?.name || "";
    const isWarmupMod = /准备|激活|热身|恢复|放松|拉伸/.test(modName);
    const newItems: PlanItem[] = exs.map((ex) => ({
      id: ex.id,
      name: ex.name,
      image: ex.image,
      primary_muscles: ex.primary_muscles || [],
      equipment: ex.equipment || [],
      unilateral: ex.unilateral,
      unit: ex.unit,
      historical_max_kg: ex.max_load_kg,
      sets: isWarmupMod ? 2 : 3,
      reps: ex.unit === "SECOND" ? null : 12,
      duration_s: ex.unit === "SECOND" ? 30 : null,
      load_kg: null,
      rest_s: isWarmupMod ? 45 : 90,
      tempo: null,
      cue: "",
      set_type: isWarmupMod ? "warmup" : "working",
      muscle_length_bias: ex.muscle_length_bias ?? undefined,
      resistance_profile: ex.resistance_profile ?? undefined,
      recovery_cost_tier: ex.recovery_cost_tier ?? undefined,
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
  const moduleNames = modules.map((m) => m.name);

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
        可调整动作顺序、模块归属，并点 <b>「参数」</b> 配置目标组数、次数区间、RIR、组类型与替代动作。<br />
        实际负重与每组完成数据会在 <b>「开始训练 → 完成训练」</b> 时落库。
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
              key={`${mIdx}-${iIdx}-${it.id ?? it.name}`}
              item={it}
              currentModuleIdx={mIdx}
              moduleNames={moduleNames}
              onUpdate={(patch) => updateItem(mIdx, iIdx, patch)}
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
function ItemRow({
  item,
  currentModuleIdx,
  moduleNames,
  onUpdate,
  onRemove,
  onMoveUp,
  onMoveDown,
  onMoveModule,
  canUp,
  canDown,
}: {
  item: PlanItem;
  currentModuleIdx: number;
  moduleNames: string[];
  onUpdate: (patch: Partial<PlanItem>) => void;
  onRemove: () => void;
  onMoveUp: () => void;
  onMoveDown: () => void;
  onMoveModule: (toIdx: number) => void;
  canUp: boolean;
  canDown: boolean;
}) {
  const [openParams, setOpenParams] = useState(false);
  const [loInit, hiInit] = parseRepsRange(item.reps_range);
  const [loDraft, setLoDraft] = useState<string>(loInit);
  const [hiDraft, setHiDraft] = useState<string>(hiInit);
  const [altDraft, setAltDraft] = useState<string>(() => (item.alternatives || []).join("、"));

  const rirVal = item.rir ?? item.target_rir ?? "";
  const rangeBadge = formatRangeBadge(item.reps_range);
  const setTypeMeta = item.set_type ? SET_TYPE_SHORT[item.set_type] : null;
  const altList = Array.isArray(item.alternatives) ? item.alternatives.filter((s) => s.trim()) : [];

  const handleRangeChange = (loStr: string, hiStr: string) => {
    setLoDraft(loStr);
    setHiDraft(hiStr);
    const lo = parseInt(loStr, 10);
    const hi = parseInt(hiStr, 10);
    if (!Number.isFinite(lo) && !Number.isFinite(hi)) {
      onUpdate({ reps_range: undefined });
      return;
    }
    const safeLo = Number.isFinite(lo) ? Math.max(1, lo) : Math.max(1, hi);
    const safeHi = Number.isFinite(hi) ? Math.max(1, hi) : safeLo;
    onUpdate({ reps_range: [safeLo, safeHi] });
  };

  const normalizeRangeOnBlur = () => {
    const lo = parseInt(loDraft, 10);
    const hi = parseInt(hiDraft, 10);
    if (!Number.isFinite(lo) && !Number.isFinite(hi)) return;
    const a = Number.isFinite(lo) ? Math.max(1, lo) : Math.max(1, hi);
    const b = Number.isFinite(hi) ? Math.max(1, hi) : a;
    const minV = Math.min(a, b);
    const maxV = Math.max(a, b);
    setLoDraft(String(minV));
    setHiDraft(String(maxV));
    onUpdate({ reps_range: [minV, maxV] });
  };

  const handleAltChange = (raw: string) => {
    setAltDraft(raw);
    const parsed = raw
      .split(/[,，、;\n]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    onUpdate({ alternatives: parsed.length > 0 ? parsed : undefined });
  };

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
            {" · "}
            <span className="num" style={{ color: "var(--text-2)" }}>
              {item.unilateral ? `${item.sets} 组（单侧，每侧 ${item.sets} 组）` : `${item.sets} 组`}
            </span>
            {item.historical_max_kg ? <span style={{ marginLeft: 8, color: "var(--accent)" }}>历史 {item.historical_max_kg}kg</span> : null}
          </div>
          {(setTypeMeta || rangeBadge || rirVal !== "" || altList.length > 0) && (
            <div className="exp-meta-row" style={{ marginTop: 4 }}>
              {setTypeMeta && <span className={`exp-pill ${setTypeMeta.cls}`}>{setTypeMeta.label}</span>}
              {rangeBadge && <span className="exp-pill bio num">{rangeBadge}</span>}
              {rirVal !== "" && <span className="exp-pill rir num">RIR {String(rirVal)}</span>}
              {altList.length > 0 && <span className="exp-pill bio">替代 ×{altList.length}</span>}
            </div>
          )}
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
          {moduleNames.map((n, i) => <option key={`${n}-${i}`} value={i}>移到 · {n}</option>)}
        </select>
        <button
          type="button"
          className={`editor-mini ${openParams ? "exp-editor-mini-on" : ""}`}
          onClick={() => setOpenParams((v) => !v)}
        >
          <Icon name="set" size={12} />参数
        </button>
        <div style={{ flex: 1 }} />
        <button className="editor-mini red" onClick={onRemove}>
          <Icon name="trash" size={12} />删除
        </button>
      </div>

      {openParams && (
        <div className="exp-editor-params">
          <div className="exp-editor-grid">
            <div className="exp-field">
              <label>目标组数</label>
              <input
                type="number"
                min={1}
                max={20}
                className="exp-mini-input num"
                value={item.sets || 3}
                onChange={(e) => onUpdate({ sets: Math.max(1, Math.min(20, Number(e.target.value) || 1)) })}
              />
            </div>

            <div className="exp-field">
              <label>组类型</label>
              <select
                className="exp-mini-input"
                value={item.set_type || ""}
                onChange={(e) => {
                  const v = e.target.value as "" | SetType;
                  onUpdate({ set_type: v === "" ? undefined : v });
                }}
              >
                {SET_TYPE_OPTIONS.map((o) => (
                  <option key={o.value || "default"} value={o.value}>{o.label}</option>
                ))}
              </select>
            </div>

            <div className="exp-field">
              <label>次数区间</label>
              <div className="exp-range-pair">
                <input
                  type="number"
                  min={1}
                  max={100}
                  placeholder="下限"
                  className="exp-mini-input num"
                  value={loDraft}
                  onChange={(e) => handleRangeChange(e.target.value, hiDraft)}
                  onBlur={normalizeRangeOnBlur}
                />
                <span>-</span>
                <input
                  type="number"
                  min={1}
                  max={100}
                  placeholder="上限"
                  className="exp-mini-input num"
                  value={hiDraft}
                  onChange={(e) => handleRangeChange(loDraft, e.target.value)}
                  onBlur={normalizeRangeOnBlur}
                />
              </div>
            </div>

            <div className="exp-field">
              <label>目标 RIR</label>
              <input
                type="text"
                list="exp-rir-presets"
                placeholder="如 1-2"
                className="exp-mini-input num"
                value={String(rirVal)}
                onChange={(e) => {
                  const v = e.target.value.trim();
                  onUpdate({ rir: v || undefined, target_rir: undefined });
                }}
              />
              <datalist id="exp-rir-presets">
                <option value="0" />
                <option value="0-1" />
                <option value="1" />
                <option value="1-2" />
                <option value="2" />
                <option value="2-3" />
                <option value="3+" />
              </datalist>
            </div>
          </div>

          <div className="exp-field">
            <label>替代动作（用顿号、逗号分隔）</label>
            <input
              type="text"
              placeholder="例如：单臂绳索高位下拉、辅助引体向上"
              className="exp-mini-input"
              value={altDraft}
              onChange={(e) => handleAltChange(e.target.value)}
            />
          </div>
        </div>
      )}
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
