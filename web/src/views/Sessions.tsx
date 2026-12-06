import { useEffect, useState } from "react";
import { api } from "../api";
import { invalidateCache } from "../cache";
import { DebriefCard } from "../components/DebriefCard";
import { Icon } from "../components/Icon";
import Modal from "../components/Modal";
import type { SessionSummary } from "../types";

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
  const [msg, setMsg] = useState<string | null>(null);
  const [showShare, setShowShare] = useState(false);

  useEffect(() => {
    if (s.has_detail) api(`/api/sessions/${s.training_id}`).then(setD);
  }, [s.training_id, s.has_detail]);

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
            这是<b style={{ color: "var(--text)" }}>{s.training_type_label || "团体课"}</b>，无动作详情。你可以把这节课推荐给其他人，让他们也去打卡。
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

      <DebriefCard trainingId={s.training_id} autoLoad={false} compact />

      {d?.modules?.map((m: any) => (
        <div key={m.id} className="plan-module">
          <h4>{m.module_name}</h4>
          {(m.load_groups || []).map((lg: any) => (
            <div key={lg.id}>
              {lg.group_name && (
                <div style={{ fontSize: 11, color: "var(--text-3)", margin: "8px 0", letterSpacing: ".08em" }}>
                  {lg.group_name}
                </div>
              )}
              {(lg.action_motions || []).map((a: any) => (
                <div key={a.id} className="plan-item">
                  {a.motion_image
                    ? <img src={a.motion_image} alt="" loading="lazy" />
                    : <div style={{ width: 56, height: 56, background: "var(--surface-2)", borderRadius: 10, flexShrink: 0 }} />}
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div className="name">{a.motion_name}</div>
                    <div className="sets">
                      {(a.sets || []).filter((st: any) => st.required).map((st: any, j: number) => (
                        <div key={j}>
                          {st.rm_kg ? `${st.rm_kg}kg` : ""}
                          {st.times ? ` × ${st.times}次` : ""}
                          {st.second ? ` × ${st.second}秒` : ""}
                          {st.interval_raw ? ` · 歇${st.interval_raw}s` : ""}
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              ))}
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
