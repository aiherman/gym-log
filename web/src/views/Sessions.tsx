import { useEffect, useMemo, useState } from "react";
import { api } from "../api";
import { invalidateCache } from "../cache";
import { DebriefCard } from "../components/DebriefCard";
import { Icon } from "../components/Icon";
import Modal from "../components/Modal";
import { WorkoutHrCard } from "../components/WorkoutHrCard";
import "../styles-exp.css";
import type { SessionSummary, SetType } from "../types";

const WARMUP_MOD_RE = /训练准备|神经肌肉激活|训练恢复|热身|激活|恢复|放松|拉伸/i;
const WARMUP_EX_RE = /^(SMR-|静态拉伸|动态拉伸)/i;

const SET_BADGE_LABEL: Record<string, string> = {
  working: "正式",
  warmup: "热身",
  dropset: "递减",
  superset: "超级",
  other: "其他",
};

function resolveSetType(st: any, moduleName: string, motionName: string): SetType {
  if (
    st.set_type === "working" ||
    st.set_type === "warmup" ||
    st.set_type === "dropset" ||
    st.set_type === "superset" ||
    st.set_type === "other"
  ) {
    return st.set_type;
  }
  if (WARMUP_MOD_RE.test(moduleName || "") || WARMUP_EX_RE.test(motionName || "")) {
    return "warmup";
  }
  return "working";
}

function getVisibleSets(sets: any[] | undefined): any[] {
  const all = sets || [];
  const req = all.filter((st) => st.required);
  return req.length > 0 ? req : all;
}

export default function SessionsView() {
  const [items, setItems] = useState<SessionSummary[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [offset, setOffset] = useState(0);
  const [type, setType] = useState("");
  const [selected, setSelected] = useState<SessionSummary | null>(null);
  const LIMIT = 40;

  useEffect(() => {
    setLoading(true);
    const p = new URLSearchParams({ limit: String(LIMIT), offset: String(offset) });
    if (type) p.set("type", type);
    api<{ items: SessionSummary[]; total: number }>(`/api/sessions?${p}`)
      .then((d) => {
        setItems(d.items);
        setTotal(d.total);
      })
      .finally(() => setLoading(false));
  }, [offset, type]);
  useEffect(() => {
    setOffset(0);
  }, [type]);

  const byMonth = groupByMonth(items);

  return (
    <>
      <div className="filters" style={{ marginTop: 22 }}>
        <div className="selwrap">
          <select value={type} onChange={(e) => setType(e.target.value)}>
            <option value="">全部课型</option>
            <option value="私教">私教</option>
            <option value="自训">自训</option>
            <option value="团体课">团体课</option>
          </select>
        </div>
        <div className="cnt" style={{ alignSelf: "center", fontSize: 13, color: "var(--text-3)", marginLeft: "auto" }}>
          共 <b className="num" style={{ color: "var(--text)" }}>{total}</b> 次
        </div>
      </div>

      {loading && <div className="loading">加载中…</div>}

      {byMonth.map(({ month, rows }) => (
        <div key={month} className="hist-group">
          <div className="hist-month">
            <b className="num">{parseInt(month.slice(5, 7), 10)}月</b>
            <span>{rows.length} 次训练</span>
          </div>
          {rows.map((r) => (
            <div key={r.training_id} className="hrow" onClick={() => setSelected(r)} style={{ cursor: "pointer" }}>
              <span className="hdate">{r.date.slice(5)}</span>
              <span className="htitle">
                <b>{r.plan_title || r.class_name}</b>
                <span className="tags">
                  {r.cycle_day_index ? (
                    <i className="tag acc num">
                      {r.cycle_round ? `R${r.cycle_round} · ` : ""}D{r.cycle_day_index}
                    </i>
                  ) : null}
                  {r.plan_part && <i className="tag">{r.plan_part}</i>}
                  {r.plan_series && <i className="tag">{r.plan_series}</i>}
                  {r.plan_load_type && <i className="tag">{r.plan_load_type}</i>}
                </span>
              </span>
              {r.training_type_label === "私教" && r.has_detail
                ? <span className="hcount num">私教</span>
                : r.training_type_label === "自训"
                ? <span className="tag-self num">自训</span>
                : <span className="tag num" style={{ color: "var(--text-3)" }}>{r.training_type_label || ""}</span>}
              <span className="hwho">{(r.trainer || "").slice(0, 3)}</span>
            </div>
          ))}
        </div>
      ))}

      <div style={{ display: "flex", justifyContent: "center", gap: 12, marginTop: 24 }}>
        <button
          className="btn-g"
          style={{ height: 40, padding: "0 20px", fontSize: 13, width: "auto" }}
          disabled={offset === 0}
          onClick={() => setOffset(Math.max(0, offset - LIMIT))}
        >
          上一页
        </button>
        <span style={{ alignSelf: "center", color: "var(--text-3)", fontSize: 13 }} className="num">
          {total === 0 ? 0 : offset + 1} - {Math.min(offset + LIMIT, total)} / {total}
        </span>
        <button
          className="btn-g"
          style={{ height: 40, padding: "0 20px", fontSize: 13, width: "auto" }}
          disabled={offset + LIMIT >= total}
          onClick={() => setOffset(offset + LIMIT)}
        >
          下一页
        </button>
      </div>

      {selected && <SessionModal s={selected} onClose={() => setSelected(null)} />}
    </>
  );
}

function groupByMonth(rows: SessionSummary[]): { month: string; rows: SessionSummary[] }[] {
  const map = new Map<string, SessionSummary[]>();
  for (const r of rows) {
    const m = (r.date || "").slice(0, 7);
    if (!map.has(m)) map.set(m, []);
    map.get(m)!.push(r);
  }
  return [...map.entries()].map(([month, groupRows]) => ({ month, rows: groupRows }));
}

function SessionModal({ s, onClose }: { s: SessionSummary; onClose: () => void }) {
  const [d, setD] = useState<any>(null);
  const [saving, setSaving] = useState(false);
  const [classifyingIds, setClassifyingIds] = useState<Record<number, boolean>>({});
  const [msg, setMsg] = useState<string | null>(null);
  const [showShare, setShowShare] = useState(false);

  useEffect(() => {
    if (s.has_detail) api(`/api/sessions/${s.training_id}`).then(setD);
  }, [s.training_id, s.has_detail]);

  const setCounts = useMemo(() => {
    let working = 0;
    let warmup = 0;
    for (const m of d?.modules || []) {
      for (const lg of m.load_groups || []) {
        if (lg.disabled) continue;
        for (const a of lg.action_motions || []) {
          for (const st of getVisibleSets(a.sets)) {
            const t = resolveSetType(st, m.module_name, a.motion_name);
            if (t === "warmup") warmup++;
            else working++;
          }
        }
      }
    }
    return { working, warmup };
  }, [d]);

  const applySetClassifications = async (updates: { set_id: number; set_type: SetType }[]) => {
    if (updates.length === 0) return;
    const updateMap = new Map(updates.map((u) => [u.set_id, u.set_type]));
    const prevSnapshot = d;

    setClassifyingIds((prev) => {
      const next = { ...prev };
      for (const u of updates) next[u.set_id] = true;
      return next;
    });
    setMsg(null);

    // Optimistic update
    setD((curr: any) => {
      if (!curr) return curr;
      return {
        ...curr,
        modules: (curr.modules || []).map((m: any) => ({
          ...m,
          load_groups: (m.load_groups || []).map((lg: any) => ({
            ...lg,
            action_motions: (lg.action_motions || []).map((a: any) => ({
              ...a,
              sets: (a.sets || []).map((st: any) => {
                const sid = Number(st.id ?? st.set_id);
                const nextType = updateMap.get(sid);
                return nextType ? { ...st, set_type: nextType } : st;
              }),
            })),
          })),
        })),
      };
    });

    try {
      await api(`/api/sessions/${s.training_id}/sets/classify`, {
        method: "PATCH",
        body: JSON.stringify({ updates }),
      });
      invalidateCache();
    } catch (e: any) {
      setD(prevSnapshot);
      setMsg("更新组型失败: " + (e?.data?.message || e?.data?.error || e?.message));
    } finally {
      setClassifyingIds((prev) => {
        const next = { ...prev };
        for (const u of updates) delete next[u.set_id];
        return next;
      });
    }
  };

  const toggleSingleSet = (st: any, currentType: SetType) => {
    const sid = Number(st.id ?? st.set_id);
    if (!Number.isFinite(sid) || sid <= 0) return;
    const nextType: SetType = currentType === "warmup" ? "working" : "warmup";
    applySetClassifications([{ set_id: sid, set_type: nextType }]);
  };

  const toggleMotionSets = (a: any, moduleName: string) => {
    const visible = getVisibleSets(a.sets);
    const hasAnyWorking = visible.some((st) => resolveSetType(st, moduleName, a.motion_name) !== "warmup");
    const targetType: SetType = hasAnyWorking ? "warmup" : "working";
    const updates = visible
      .map((st) => Number(st.id ?? st.set_id))
      .filter((sid) => Number.isFinite(sid) && sid > 0)
      .map((set_id) => ({ set_id, set_type: targetType }));
    applySetClassifications(updates);
  };

  const saveAsPlan = async () => {
    const defName = `${s.plan_title || s.class_name} · ${s.date}`;
    const name = prompt("给这份训练计划起个名字", defName);
    if (!name || !name.trim()) return;
    setSaving(true);
    setMsg(null);
    try {
      const r = await api<{ id: number }>(`/api/sessions/${s.training_id}/save-as-plan`, {
        method: "POST",
        body: JSON.stringify({ name: name.trim() }),
      });
      setMsg(`已保存到「计划」（#${r.id}）`);
    } catch (e: any) {
      setMsg("保存失败: " + (e?.data?.message || e?.data?.error || e?.message));
    } finally {
      setSaving(false);
    }
  };

  const hasDetail = s.has_detail === 1;

  return (
    <Modal onClose={onClose}>
      <div style={{ paddingBottom: 16, borderBottom: "1px solid var(--border)" }}>
        <h2 style={{ margin: "0 0 6px", fontSize: 18, lineHeight: 1.35, fontWeight: 650 }}>
          {s.plan_title || s.class_name}
        </h2>
        <div style={{ fontSize: 12.5, color: "var(--text-3)" }} className="num">
          {s.start_time.replace("T", " ")}{s.trainer ? ` · ${s.trainer}` : ""}<br />{s.box_name}
        </div>
        {!hasDetail && (
          <div style={{ marginTop: 12, fontSize: 13, color: "var(--text-2)", lineHeight: 1.6 }}>
            这是<b style={{ color: "var(--text)" }}>{s.training_type_label || "团体课"}</b>，无动作详情。团课会作为有氧与综合体能负荷纳入恢复上下文，不会虚构增肌组数。
          </div>
        )}
        {d?.body_load && d.body_load.length > 0 && (
          <div className="tags" style={{ marginTop: 12 }}>
            {d.body_load.map((b: any) => (
              <i
                key={b.body_part}
                className={`tag ${b.level === "high" ? "acc" : ""}`}
                style={{ opacity: b.level === "high" ? 1 : b.level === "mid" ? 0.75 : 0.5 }}
              >
                {b.body_part}
              </i>
            ))}
          </div>
        )}
        <div style={{ display: "flex", gap: 8, marginTop: 16, flexWrap: "wrap" }}>
          {hasDetail && (
            <button
              className="btn-p"
              style={{ height: 44, fontSize: 13, flex: 1, minWidth: 140 }}
              onClick={saveAsPlan}
              disabled={saving}
            >
              <Icon name="save" size={16} />
              {saving ? "保存中…" : "保存为计划"}
            </button>
          )}
          <button
            className="btn-g"
            style={{ height: 44, fontSize: 13, flex: 1, minWidth: 120, padding: "0 16px" }}
            onClick={() => setShowShare(true)}
          >
            <Icon name="share" size={16} />
            分享
          </button>
        </div>
        {msg && <div className={msg.startsWith("已") ? "ok" : "err"} style={{ marginTop: 10 }}>{msg}</div>}
      </div>

      <WorkoutHrCard trainingId={s.training_id} />

      <DebriefCard trainingId={s.training_id} autoLoad={false} compact />

      {hasDetail && d?.modules && (
        <div className="exp-sess-bar">
          <span className="exp-pill set-working num">正式 {setCounts.working} 组</span>
          <span className="exp-pill set-warmup num">热身 {setCounts.warmup} 组</span>
          <span className="exp-sess-bar-hint">
            点击每组「正式 / 热身」徽章可修正容量归类，绝不篡改超猩原始同步数据。
          </span>
        </div>
      )}

      {d?.modules?.map((m: any) => (
        <div key={m.id} className="plan-module">
          <h4>{m.module_name}</h4>
          {(m.load_groups || []).filter((lg: any) => !lg.disabled).map((lg: any) => (
            <div key={lg.id}>
              {lg.group_name && (
                <div style={{ fontSize: 11, color: "var(--text-3)", margin: "8px 0", letterSpacing: ".08em" }}>
                  {lg.group_name}
                </div>
              )}
              {(lg.action_motions || []).map((a: any) => {
                const visibleSets = getVisibleSets(a.sets);
                const hasSetIds = visibleSets.some((st: any) => Number(st.id ?? st.set_id) > 0);
                const anyWorking = visibleSets.some(
                  (st: any) => resolveSetType(st, m.module_name, a.motion_name) !== "warmup",
                );
                const motionBusy = visibleSets.some((st: any) => Boolean(classifyingIds[Number(st.id ?? st.set_id)]));

                return (
                  <div key={a.id} className="plan-item">
                    {a.motion_image
                      ? <img src={a.motion_image} alt="" loading="lazy" />
                      : <div style={{ width: 56, height: 56, background: "var(--surface-2)", borderRadius: 10, flexShrink: 0 }} />}
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div className="exp-sess-motion-head">
                        <div className="name">{a.motion_name}</div>
                        {hasSetIds && visibleSets.length > 1 && (
                          <button
                            type="button"
                            className="exp-motion-batch-btn"
                            disabled={motionBusy}
                            onClick={() => toggleMotionSets(a, m.module_name)}
                          >
                            {anyWorking ? "全标热身" : "全标正式"}
                          </button>
                        )}
                      </div>
                      <div className="sets">
                        {visibleSets.map((st: any, j: number) => {
                          const setId = Number(st.id ?? st.set_id);
                          const hasId = Number.isFinite(setId) && setId > 0;
                          const effType = resolveSetType(st, m.module_name, a.motion_name);
                          const busy = hasId && Boolean(classifyingIds[setId]);
                          const label = SET_BADGE_LABEL[effType] || "正式";
                          const visibleTechniqueTag =
                            st.technique_tag &&
                            st.technique_tag !== "manual_working" &&
                            st.technique_tag !== "manual_override"
                              ? st.technique_tag
                              : null;
                          return (
                            <div key={hasId ? setId : j} className="exp-sess-set-row">
                              <button
                                type="button"
                                className={`exp-sess-set-btn ${effType}`}
                                disabled={!hasId || busy}
                                onClick={() => toggleSingleSet(st, effType)}
                                title={
                                  hasId
                                    ? effType === "warmup"
                                      ? "点击切换为正式组（计入容量池）"
                                      : "点击切换为热身组（不计入容量池）"
                                    : undefined
                                }
                              >
                                {busy ? "…" : label}
                              </button>
                              <span className="num">
                                {st.rm_kg ? `${st.rm_kg}kg` : ""}
                                {st.times ? `${st.rm_kg ? " × " : ""}${st.times}次` : ""}
                                {st.second ? `${st.rm_kg || st.times ? " · " : ""}${st.second}秒` : ""}
                                {st.interval_raw ? ` · 歇${st.interval_raw}s` : ""}
                              </span>
                              {st.rir != null && (
                                <span className="exp-pill rir num">RIR {st.rir}</span>
                              )}
                              {visibleTechniqueTag && (
                                <span className="exp-pill bio">{visibleTechniqueTag}</span>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          ))}
        </div>
      ))}

      {showShare && (
        <ShareDialog
          session={s}
          onClose={() => setShowShare(false)}
          onDone={(id) => {
            setShowShare(false);
            setMsg(`已分享到广场（#${id}），可在「计划 · 我分享的」里查看`);
          }}
        />
      )}
    </Modal>
  );
}

function ShareDialog({
  session,
  onClose,
  onDone,
}: {
  session: SessionSummary;
  onClose: () => void;
  onDone: (id: number) => void;
}) {
  const defaultTitle = session.plan_title || session.class_name || "";
  const [title, setTitle] = useState(defaultTitle.slice(0, 100));
  const [desc, setDesc] = useState("");
  const [posting, setPosting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isPT = session.training_type_label === "私教";
  const isSelf = session.training_type_label === "自训";
  const label = isPT ? "私教课" : isSelf ? "自训记录" : "团课";
  const canCopy = isPT || isSelf;

  const submit = async () => {
    if (!title.trim()) {
      setError("标题不能为空");
      return;
    }
    setPosting(true);
    setError(null);
    try {
      const r = await api<{ id: number }>("/api/shares", {
        method: "POST",
        body: JSON.stringify({
          training_id: session.training_id,
          title: title.trim(),
          description: desc.trim() || null,
        }),
      });
      invalidateCache("/api/shares");
      onDone(r.id);
    } catch (e: any) {
      setError(e?.data?.message || e?.data?.error || e?.message || "发布失败");
    } finally {
      setPosting(false);
    }
  };

  return (
    <div className="share-mask" onClick={onClose}>
      <div className="share-dialog" onClick={(e) => e.stopPropagation()}>
        <div className="share-head">
          <b>分享这节{label}</b>
          <button className="share-close" onClick={onClose}>×</button>
        </div>
        <div style={{ fontSize: 12, color: "var(--text-3)", marginBottom: 14, lineHeight: 1.6 }}>
          {canCopy
            ? "分享后，广场里的其他用户可以把这节课的动作抄进自己的计划下次练。"
            : "团课无动作详情，分享出去主要用于推荐 — 别人能看到店、教练、次数。"}
        </div>

        <label style={{ display: "block", marginBottom: 10 }}>
          <div style={{ fontSize: 11, color: "var(--text-3)", marginBottom: 6, letterSpacing: ".08em" }}>标题</div>
          <input className="auth-input" value={title} onChange={(e) => setTitle(e.target.value.slice(0, 100))} maxLength={100} />
        </label>
        <label style={{ display: "block", marginBottom: 12 }}>
          <div style={{ fontSize: 11, color: "var(--text-3)", marginBottom: 6, letterSpacing: ".08em" }}>推荐语（选填 · 最多 200 字）</div>
          <textarea
            className="auth-input"
            value={desc}
            onChange={(e) => setDesc(e.target.value.slice(0, 200))}
            maxLength={200}
            rows={3}
            style={{ minHeight: 68, resize: "vertical", fontFamily: "inherit" }}
            placeholder={canCopy ? "比如：练完两条腿走不动路，但很爽！" : "比如：这个教练带节奏很燃，强推！"}
          />
        </label>

        {error && <div className="err" style={{ marginBottom: 10 }}>{error}</div>}

        <button className="btn-p" style={{ height: 44, fontSize: 14 }} onClick={submit} disabled={posting}>
          <Icon name="share" size={16} />
          {posting ? "发布中…" : "发布到广场"}
        </button>
      </div>
    </div>
  );
}
