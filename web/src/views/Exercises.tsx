import { useCallback, useEffect, useMemo, useState } from "react";
import { api } from "../api";
import { cachedApi, getCached, invalidateCache } from "../cache";
import { Icon } from "../components/Icon";
import Modal from "../components/Modal";
import {
  VOLUME_POOL_MUSCLES,
  type Exercise,
  type ExercisePref,
  type ExercisePrefStatus,
  type MuscleLengthBias,
  type RecoveryCostTier,
  type ResistanceProfile,
} from "../types";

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

const PREF_META: Record<ExercisePrefStatus, { label: string; desc: string }> = {
  core: { label: "核心", desc: "长期固定追踪渐进超负荷，不受近期避让误杀" },
  favorite: { label: "常用", desc: "高 SFR / 体感好，导出 Prompt 时优先推荐" },
  excluded: { label: "硬排除", desc: "规划与导出 Prompt 均硬规避，不安排该动作" },
  caution: { label: "关节警示", desc: "曾引发关节/肌腱不适，超频时高亮提醒" },
};

const LENGTH_LABEL: Record<string, string> = {
  lengthened: "拉长位",
  mid: "中间位",
  shortened: "缩短位",
  mixed: "复合位",
};

const RESIST_LABEL: Record<string, string> = {
  descending: "下降阻力",
  constant: "恒定阻力",
  ascending: "上升阻力",
  nonlinear: "非线性",
};

const COST_LABEL: Record<string, string> = {
  low: "低恢复成本",
  medium: "中恢复成本",
  high: "高恢复成本",
};

const CUSTOM_EQUIP = [
  "固定器械", "哑铃", "杠铃", "龙门架", "绳索", "史密斯", "自重",
  "高位下拉机", "坐姿划船机", "坐姿推胸机", "蝴蝶机", "腿举机", "哈克深蹲机", "弹力带",
];

const CAUTION_JOINTS = ["肩", "肘", "腕", "腰", "髋", "膝", "踝"];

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
  const [prefsMap, setPrefsMap] = useState<Record<number, ExercisePref>>({});
  const [loading, setLoading] = useState(() => !initialCatalog);
  const [q, setQ] = useState("");
  const [muscle, setMuscle] = useState("");
  const [equip, setEquip] = useState("");
  const [cat, setCat] = useState("");
  const [prefFilter, setPrefFilter] = useState<"" | ExercisePrefStatus | "custom">("");
  const [displayCount, setDisplayCount] = useState(PAGE_SIZE);
  const [selected, setSelected] = useState<Exercise | null>(null);
  const [showCustomModal, setShowCustomModal] = useState(false);

  const loadCatalog = useCallback((force = false) => {
    if (!force && !getCached<ExerciseCatalog>(CATALOG_PATH)) setLoading(true);
    cachedApi<ExerciseCatalog>(CATALOG_PATH, { ttlMs: 300_000, force })
      .then((d) => setCatalog(d))
      .catch(() => {})
      .finally(() => setLoading(false));
  }, []);

  const loadPrefs = useCallback(() => {
    api<{ items?: ExercisePref[] }>("/api/exercises/prefs")
      .then((res) => {
        const next: Record<number, ExercisePref> = {};
        for (const p of res?.items || []) {
          if (p && p.motion_id != null && p.pref_status) {
            next[Number(p.motion_id)] = {
              ...p,
              caution_joints: Array.isArray(p.caution_joints) ? p.caution_joints : [],
            };
          }
        }
        setPrefsMap(next);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    loadCatalog(false);
    loadPrefs();
  }, [loadCatalog, loadPrefs]);

  const muscles = catalog?.muscles || [];
  const equipment = catalog?.equipment || [];

  const getPrefFor = useCallback(
    (ex: Exercise): ExercisePref | null => {
      const fromMap = prefsMap[ex.id];
      if (fromMap) return fromMap;
      if (ex.pref_status) {
        return {
          motion_id: ex.id,
          pref_status: ex.pref_status,
          exclude_variants: ex.exclude_variants ?? 1,
          caution_joints: ex.caution_joints || [],
          note: ex.pref_note || null,
        };
      }
      return null;
    },
    [prefsMap],
  );

  const filtered = useMemo(() => {
    const all = catalog?.items || [];
    const qNorm = q.trim().toLowerCase();
    if (!qNorm && !muscle && !equip && !cat && !prefFilter) return all;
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
      if (prefFilter) {
        if (prefFilter === "custom") {
          if (!ex.is_custom) return false;
        } else {
          const pref = getPrefFor(ex);
          if (pref?.pref_status !== prefFilter) return false;
        }
      }
      return true;
    });
  }, [catalog, q, muscle, equip, cat, prefFilter, getPrefFor]);

  const items = useMemo(() => filtered.slice(0, displayCount), [filtered, displayCount]);
  const total = filtered.length;
  const catalogTotal = catalog?.total ?? total;

  const onFilterChange = (setter: (v: string) => void, value: string) => {
    setter(value);
    setDisplayCount(PAGE_SIZE);
  };

  const handlePrefUpdated = (motionId: number, pref: ExercisePref | null) => {
    setPrefsMap((prev) => {
      const next = { ...prev };
      if (!pref) delete next[motionId];
      else next[motionId] = pref;
      return next;
    });
    // Also reflect on catalog items in memory for instant consistency
    setCatalog((prev) =>
      prev
        ? {
            ...prev,
            items: prev.items.map((item) =>
              item.id === motionId
                ? {
                    ...item,
                    pref_status: pref?.pref_status ?? null,
                    exclude_variants: pref?.exclude_variants ?? 1,
                    caution_joints: pref?.caution_joints ?? [],
                    pref_note: pref?.note ?? null,
                  }
                : item,
            ),
          }
        : prev,
    );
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
        <button type="button" className="vol-inline-btn" onClick={() => setShowCustomModal(true)}>
          <Icon name="plus" size={16} />
          自定义动作
        </button>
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

      {/* Personal Preference Quick Filter Pills */}
      <div className="chips" style={{ marginTop: 8 }}>
        {(
          [
            ["", "全部偏好"],
            ["core", "核心"],
            ["favorite", "常用"],
            ["excluded", "硬排除"],
            ["caution", "关节警示"],
            ["custom", "自定义"],
          ] as [typeof prefFilter, string][]
        ).map(([val, label]) => (
          <button
            key={val || "all"}
            type="button"
            className={`chip sm ${prefFilter === val ? "on" : ""}`}
            onClick={() => {
              setPrefFilter(val);
              setDisplayCount(PAGE_SIZE);
            }}
          >
            {label}
          </button>
        ))}
      </div>

      <div className="result-meta">
        <span className="cnt">共 <b className="num">{total}</b> 个动作</span>
        <span className="cnt" style={{ fontSize: 11.5 }}>点击动作可标记偏好与生物力学</span>
      </div>

      {loading && !catalog && <div className="loading">加载中…</div>}
      {!loading && items.length === 0 && <div className="empty">未找到匹配的动作</div>}

      <div className="grid">
        {items.map((ex) => {
          const pref = getPrefFor(ex);
          return (
            <div key={ex.id} className="excard" onClick={() => setSelected(ex)}>
              <div className="thumb">
                {ex.image
                  ? <img src={ex.image} loading="lazy" alt={ex.name} />
                  : <Icon name="db" />}
                {pref && (
                  <span className={`vol-ex-pref-badge ${pref.pref_status}`}>
                    {PREF_META[pref.pref_status].label}
                  </span>
                )}
                {ex.is_custom ? <span className="vol-ex-custom-badge">自定义</span> : null}
                <span className="lvl">L{ex.difficulty}</span>
              </div>
              <div className="exname">{ex.name}</div>
              <div className="exmeta">
                {(ex.primary_muscles || [])[0] || "—"}
                {ex.equipment?.[0] ? ` · ${ex.equipment[0]}` : ""}
              </div>
              {(ex.muscle_length_bias || ex.recovery_cost_tier) && (
                <div className="vol-bio-row">
                  {ex.muscle_length_bias && (
                    <span className="tag acc" style={{ fontSize: 10 }}>
                      {LENGTH_LABEL[ex.muscle_length_bias] || ex.muscle_length_bias}
                    </span>
                  )}
                  {ex.recovery_cost_tier && (
                    <span className="tag" style={{ fontSize: 10 }}>
                      {COST_LABEL[ex.recovery_cost_tier] || ex.recovery_cost_tier}
                    </span>
                  )}
                </div>
              )}
            </div>
          );
        })}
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

      {selected && (
        <ExerciseModal
          ex={selected}
          pref={getPrefFor(selected)}
          onPrefUpdated={(p) => handlePrefUpdated(selected.id, p)}
          onClose={() => setSelected(null)}
        />
      )}

      {showCustomModal && (
        <CustomExerciseModal
          onClose={() => setShowCustomModal(false)}
          onCreated={() => {
            setShowCustomModal(false);
            invalidateCache("/api/exercises");
            loadCatalog(true);
          }}
        />
      )}

      <div style={{ height: 20 }} />
    </>
  );
}

function ExerciseModal({
  ex,
  pref,
  onPrefUpdated,
  onClose,
}: {
  ex: Exercise;
  pref: ExercisePref | null;
  onPrefUpdated: (pref: ExercisePref | null) => void;
  onClose: () => void;
}) {
  const detailPath = `/api/exercises/${ex.id}`;
  const prPath = `/api/stats/pr/${ex.id}`;
  const [detail, setDetail] = useState<{ history?: any[] } | null>(
    () => getCached<{ history?: any[] }>(detailPath),
  );
  const [pr, setPr] = useState<{ date: string; max_load_kg: number; reps: number | null }[]>(
    () => getCached<{ series?: { date: string; max_load_kg: number; reps: number | null }[] }>(prPath)?.series || [],
  );

  // Local preference editing state
  const [status, setStatus] = useState<ExercisePrefStatus | null>(pref?.pref_status ?? null);
  const [excludeVariants, setExcludeVariants] = useState<boolean>(
    pref?.exclude_variants !== undefined ? Boolean(pref.exclude_variants) : true,
  );
  const [cautionJoints, setCautionJoints] = useState<string[]>(pref?.caution_joints || []);
  const [prefNote, setPrefNote] = useState<string>(pref?.note || "");
  const [savingPref, setSavingPref] = useState(false);
  const [prefFeedback, setPrefFeedback] = useState<string | null>(null);

  useEffect(() => {
    setStatus(pref?.pref_status ?? null);
    setExcludeVariants(pref?.exclude_variants !== undefined ? Boolean(pref.exclude_variants) : true);
    setCautionJoints(pref?.caution_joints || []);
    setPrefNote(pref?.note || "");
  }, [ex.id, pref]);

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

  const persistPref = async (
    nextStatus: ExercisePrefStatus | null,
    nextExcludeVariants: boolean,
    nextJoints: string[],
    nextNote: string,
  ) => {
    setSavingPref(true);
    setPrefFeedback(null);
    try {
      await api("/api/exercises/prefs", {
        method: "PUT",
        body: JSON.stringify({
          motion_id: ex.id,
          pref_status: nextStatus,
          exclude_variants: nextExcludeVariants ? 1 : 0,
          caution_joints: nextJoints,
          note: nextNote.trim() || null,
        }),
      });
      invalidateCache("/api/exercises");
      onPrefUpdated(
        nextStatus
          ? {
              motion_id: ex.id,
              pref_status: nextStatus,
              exclude_variants: nextExcludeVariants ? 1 : 0,
              caution_joints: nextJoints,
              note: nextNote.trim() || null,
            }
          : null,
      );
      setPrefFeedback(nextStatus ? `已标记为「${PREF_META[nextStatus].label}」` : "已清除偏好标记");
    } catch (e: any) {
      setPrefFeedback(e?.message || "保存偏好失败");
    } finally {
      setSavingPref(false);
    }
  };

  const toggleStatus = (clicked: ExercisePrefStatus) => {
    const next = status === clicked ? null : clicked;
    setStatus(next);
    persistPref(next, excludeVariants, cautionJoints, prefNote);
  };

  const toggleJoint = (j: string) => {
    const nextJoints = cautionJoints.includes(j)
      ? cautionJoints.filter((x) => x !== j)
      : [...cautionJoints, j];
    setCautionJoints(nextJoints);
    if (status === "caution") {
      persistPref("caution", excludeVariants, nextJoints, prefNote);
    }
  };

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
          <h2 style={{ fontSize: 18, fontWeight: 650, margin: "0 0 8px" }}>
            {ex.name}
            {ex.is_custom ? <span className="vol-badge acc" style={{ marginLeft: 8, verticalAlign: "middle" }}>自定义</span> : null}
          </h2>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 5, marginBottom: 8 }}>
            {(ex.primary_muscles || []).map((m) => <span key={m} className="tag acc">{m}</span>)}
            {(ex.secondary_muscles || []).map((m) => <span key={m} className="tag">{m}</span>)}
          </div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 5, marginBottom: 8 }}>
            {(ex.equipment || []).map((e) => <span key={e} className="tag">{e}</span>)}
            <span className="tag num">L{ex.difficulty}</span>
            {ex.unilateral ? <span className="tag">单侧</span> : null}
          </div>

          {/* Biomechanics Badges */}
          {(ex.muscle_length_bias || ex.resistance_profile || ex.recovery_cost_tier) && (
            <div style={{ display: "flex", flexWrap: "wrap", gap: 5, marginBottom: 8 }}>
              {ex.muscle_length_bias && (
                <span className="vol-badge acc">
                  长度：{LENGTH_LABEL[ex.muscle_length_bias] || ex.muscle_length_bias}
                </span>
              )}
              {ex.resistance_profile && (
                <span className="vol-badge info">
                  阻力：{RESIST_LABEL[ex.resistance_profile] || ex.resistance_profile}
                  {ex.profile_estimated ? " (估计)" : ""}
                </span>
              )}
              {ex.recovery_cost_tier && (
                <span
                  className={`vol-badge ${
                    ex.recovery_cost_tier === "high"
                      ? "danger"
                      : ex.recovery_cost_tier === "medium"
                        ? "warn"
                        : "acc"
                  }`}
                >
                  {COST_LABEL[ex.recovery_cost_tier] || ex.recovery_cost_tier}
                </span>
              )}
            </div>
          )}

          <div style={{ fontSize: 12.5, color: "var(--text-3)" }} className="num">
            练过 {ex.total_occurrences} 次{ex.max_load_kg ? ` · 最重 ${ex.max_load_kg}kg` : ""}
          </div>
        </div>
      </div>

      {/* Personal Preference Toggle Pills */}
      <div style={{ padding: "14px 0", borderBottom: "1px solid var(--border)" }}>
        <div className="slabel" style={{ margin: "0 0 8px" }}>
          个人动作偏好 PREFERENCE
          {savingPref && <span className="slabel-extra">保存中…</span>}
        </div>
        <div className="vol-pref-bar">
          {(["core", "favorite", "excluded", "caution"] as ExercisePrefStatus[]).map((st) => (
            <button
              key={st}
              type="button"
              className={`vol-pref-pill ${status === st ? `on-${st}` : ""}`}
              onClick={() => toggleStatus(st)}
              disabled={savingPref}
            >
              {PREF_META[st].label}
            </button>
          ))}
        </div>
        {status && (
          <div style={{ fontSize: 12, color: "var(--text-3)", marginTop: 8 }}>
            {PREF_META[status].desc}
          </div>
        )}

        {status === "excluded" && (
          <div className="togglerow" style={{ marginTop: 10, padding: "10px 12px", borderRadius: 12 }}>
            <div>
              <b style={{ fontSize: 12.5 }}>同时禁用高相似变式</b>
              <p style={{ fontSize: 11 }}>防止外部 AI 或排课器自动替换成相近变式动作</p>
            </div>
            <label className="switch">
              <input
                type="checkbox"
                checked={excludeVariants}
                onChange={(e) => {
                  setExcludeVariants(e.target.checked);
                  persistPref("excluded", e.target.checked, cautionJoints, prefNote);
                }}
              />
              <i />
            </label>
          </div>
        )}

        {status === "caution" && (
          <div style={{ marginTop: 10 }}>
            <div style={{ fontSize: 11.5, color: "var(--text-2)", marginBottom: 6 }}>警示关节（可多选）：</div>
            <div className="chips">
              {CAUTION_JOINTS.map((j) => (
                <button
                  key={j}
                  type="button"
                  className={`chip sm ${cautionJoints.includes(j) ? "on-injury on" : ""}`}
                  onClick={() => toggleJoint(j)}
                >
                  {j}
                </button>
              ))}
            </div>
          </div>
        )}

        {status && (
          <div style={{ display: "flex", gap: 6, marginTop: 10 }}>
            <input
              className="vol-input"
              style={{ fontSize: 12.5, padding: "8px 10px" }}
              placeholder="备注（如：改用中立握距肩更舒服 / 优先固定器械版）"
              value={prefNote}
              onChange={(e) => setPrefNote(e.target.value)}
            />
            <button
              type="button"
              className="vol-btn sm"
              style={{ height: 36 }}
              onClick={() => persistPref(status, excludeVariants, cautionJoints, prefNote)}
              disabled={savingPref}
            >
              保存备注
            </button>
          </div>
        )}

        {prefFeedback && (
          <div style={{ fontSize: 11.5, color: "var(--accent)", marginTop: 6 }}>{prefFeedback}</div>
        )}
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

function CustomExerciseModal({
  onClose,
  onCreated,
}: {
  onClose: () => void;
  onCreated: () => void;
}) {
  const [name, setName] = useState("");
  const [primaryMuscles, setPrimaryMuscles] = useState<string[]>(["胸肌"]);
  const [secondaryMuscles, setSecondaryMuscles] = useState<string[]>([]);
  const [equipment, setEquipment] = useState<string[]>(["固定器械"]);
  const [category, setCategory] = useState("hypertrophy");
  const [movementPattern, setMovementPattern] = useState("isolation");
  const [unilateral, setUnilateral] = useState(false);
  const [lengthBias, setLengthBias] = useState<MuscleLengthBias>("lengthened");
  const [resistanceProfile, setResistanceProfile] = useState<ResistanceProfile>("descending");
  const [recoveryCost, setRecoveryCost] = useState<RecoveryCostTier>("medium");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const toggleArr = (arr: string[], set: (v: string[]) => void, val: string) => {
    set(arr.includes(val) ? arr.filter((x) => x !== val) : [...arr, val]);
  };

  const submit = async () => {
    if (!name.trim()) {
      setError("请输入动作名称");
      return;
    }
    if (primaryMuscles.length === 0) {
      setError("请至少选择 1 个主要目标肌群");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await api("/api/exercises/custom", {
        method: "POST",
        body: JSON.stringify({
          name: name.trim(),
          primary_muscles: primaryMuscles,
          secondary_muscles: secondaryMuscles,
          equipment,
          movement_pattern: movementPattern,
          category,
          unilateral: unilateral ? 1 : 0,
          muscle_length_bias: lengthBias,
          resistance_profile: resistanceProfile,
          recovery_cost_tier: recoveryCost,
        }),
      });
      onCreated();
    } catch (e: any) {
      setError(e?.data?.error || e?.message || "创建自定义动作失败");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal onClose={onClose}>
      <div className="vol-head" style={{ marginBottom: 12 }}>
        <div>
          <div className="vol-title">+ 新增自定义动作</div>
          <div className="vol-sub">补全超猩动作库缺失的固定器械或孤立动作，自动纳入 16 肌群容量统计与周期导入匹配。</div>
        </div>
      </div>

      <div className="vol-field full" style={{ marginBottom: 12 }}>
        <label>动作名称 *</label>
        <input
          className="vol-input"
          placeholder="如：盘载式坐姿上斜推胸 / 单臂绳索高位下拉"
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
      </div>

      <div className="vol-field full" style={{ marginBottom: 12 }}>
        <label>主要目标肌群（16 容量池 · 可多选）*</label>
        <div className="chips" style={{ marginTop: 4 }}>
          {VOLUME_POOL_MUSCLES.map((m) => (
            <button
              key={m}
              type="button"
              className={`chip sm ${primaryMuscles.includes(m) ? "on" : ""}`}
              onClick={() => toggleArr(primaryMuscles, setPrimaryMuscles, m)}
            >
              {m}
            </button>
          ))}
        </div>
      </div>

      <div className="vol-field full" style={{ marginBottom: 12 }}>
        <label>次要协同肌群（按 0.5× 计间接刺激 · 可选）</label>
        <div className="chips" style={{ marginTop: 4 }}>
          {VOLUME_POOL_MUSCLES.filter((m) => !primaryMuscles.includes(m)).map((m) => (
            <button
              key={m}
              type="button"
              className={`chip sm ${secondaryMuscles.includes(m) ? "on" : ""}`}
              onClick={() => toggleArr(secondaryMuscles, setSecondaryMuscles, m)}
            >
              {m}
            </button>
          ))}
        </div>
      </div>

      <div className="vol-field full" style={{ marginBottom: 12 }}>
        <label>器械</label>
        <div className="chips" style={{ marginTop: 4 }}>
          {CUSTOM_EQUIP.map((eq) => (
            <button
              key={eq}
              type="button"
              className={`chip sm ${equipment.includes(eq) ? "on" : ""}`}
              onClick={() => toggleArr(equipment, setEquipment, eq)}
            >
              {eq}
            </button>
          ))}
        </div>
      </div>

      <div className="vol-form-grid" style={{ marginBottom: 12 }}>
        <div className="vol-field">
          <label>动作类型</label>
          <select className="vol-select" value={category} onChange={(e) => setCategory(e.target.value)}>
            {Object.entries(CATEGORY_LABEL).map(([k, v]) => (
              <option key={k} value={k}>{v}</option>
            ))}
          </select>
        </div>
        <div className="vol-field">
          <label>动作模式</label>
          <select className="vol-select" value={movementPattern} onChange={(e) => setMovementPattern(e.target.value)}>
            <option value="push_horizontal">水平推 (Push Horizontal)</option>
            <option value="push_vertical">垂直推 (Push Vertical)</option>
            <option value="pull_horizontal">水平拉 (Pull Horizontal)</option>
            <option value="pull_vertical">垂直拉 (Pull Vertical)</option>
            <option value="squat">蹲 (Squat)</option>
            <option value="hinge">髋铰链 (Hinge)</option>
            <option value="lunge">弓步/分腿 (Lunge)</option>
            <option value="isolation">孤立 (Isolation)</option>
            <option value="anti_rotation">核心抗旋 (Anti-Rotation)</option>
            <option value="rotation">旋转 (Rotation)</option>
            <option value="carry">负重行走 (Carry)</option>
            <option value="mobility">灵活性/拉伸 (Mobility)</option>
            <option value="cardio">有氧 (Cardio)</option>
            <option value="other">其他 (Other)</option>
          </select>
        </div>
        <div className="vol-field">
          <label>肌肉长度侧重</label>
          <select
            className="vol-select"
            value={lengthBias}
            onChange={(e) => setLengthBias(e.target.value as MuscleLengthBias)}
          >
            <option value="lengthened">偏拉长位</option>
            <option value="mid">偏中间位</option>
            <option value="shortened">偏缩短位</option>
            <option value="mixed">复合 / 混合</option>
          </select>
        </div>
        <div className="vol-field">
          <label>阻力曲线</label>
          <select
            className="vol-select"
            value={resistanceProfile}
            onChange={(e) => setResistanceProfile(e.target.value as ResistanceProfile)}
          >
            <option value="descending">下降阻力</option>
            <option value="constant">恒定阻力</option>
            <option value="ascending">上升阻力</option>
            <option value="nonlinear">非线性</option>
          </select>
        </div>
        <div className="vol-field full">
          <label>恢复成本等级</label>
          <div className="chips" style={{ marginTop: 4 }}>
            {(
              [
                ["low", "较低恢复成本"],
                ["medium", "中等恢复成本"],
                ["high", "较高恢复成本"],
              ] as [RecoveryCostTier, string][]
            ).map(([val, label]) => (
              <button
                key={val}
                type="button"
                className={`chip sm ${recoveryCost === val ? "on" : ""}`}
                onClick={() => setRecoveryCost(val)}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="togglerow" style={{ padding: "10px 14px", borderRadius: 12, marginTop: 6 }}>
        <div>
          <b style={{ fontSize: 13 }}>单侧动作</b>
          <p style={{ fontSize: 11.5 }}>左右各完成一轮计为 1 个有效工作组（耗时 ×1.8）</p>
        </div>
        <label className="switch">
          <input type="checkbox" checked={unilateral} onChange={(e) => setUnilateral(e.target.checked)} />
          <i />
        </label>
      </div>

      {error && <div className="err">{error}</div>}

      <div style={{ display: "flex", gap: 8, marginTop: 14 }}>
        <button type="button" className="btn-g" style={{ height: 46 }} onClick={onClose}>
          取消
        </button>
        <button type="button" className="btn-p" style={{ flex: 1, height: 46 }} onClick={submit} disabled={saving}>
          <Icon name="check" size={16} />
          {saving ? "保存中…" : "保存自定义动作"}
        </button>
      </div>
    </Modal>
  );
}
