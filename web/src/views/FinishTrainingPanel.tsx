import { useState } from "react";
import { api } from "../api";
import { invalidateCache } from "../cache";
import { DebriefCard } from "../components/DebriefCard";
import { Icon } from "../components/Icon";
import type { WorkoutPlanDetail } from "../types";

interface SetRecordRow {
  rm_kg: number | string | null;
  times: number | string | null;
  second: number | string | null;
  interval_s: number | string | null;
  checked: boolean;
}

interface RecordItem {
  motion_id: number;
  motion_name: string;
  motion_image: string | null;
  rows: SetRecordRow[];
}

interface RecordModule {
  name: string;
  items: RecordItem[];
}

export function FinishTrainingPanel({
  plan,
  onCancel,
  onDone,
}: {
  plan: WorkoutPlanDetail;
  onCancel: () => void;
  onDone: () => void;
}) {
  const [savedTrainingId, setSavedTrainingId] = useState<number | null>(null);
  const initialModules: RecordModule[] = (plan.modules || []).map((m) => ({
    name: m.name,
    items: (m.items || []).map((it) => {
      const setCount = Math.max(1, Number(it.sets) || 3);
      const rows: SetRecordRow[] = Array.from({ length: setCount }, () => ({
        rm_kg: it.load_kg ?? null,
        times: it.reps ?? null,
        second: it.duration_s ?? null,
        interval_s: it.rest_s ?? 60,
        checked: true,
      }));
      return {
        motion_id: it.id,
        motion_name: it.name,
        motion_image: it.image,
        rows,
      };
    }),
  }));

  const [modules, setModules] = useState<RecordModule[]>(initialModules);
  const [note, setNote] = useState("");
  const [durationMin, setDurationMin] = useState<number>(Number(plan.duration_min) || 60);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const updateRow = (mi: number, ii: number, ri: number, field: keyof SetRecordRow, value: string | boolean | null) => {
    setModules((prev) => {
      const next = [...prev];
      const item = { ...next[mi].items[ii] };
      item.rows = [...item.rows];
      item.rows[ri] = { ...item.rows[ri], [field]: value };
      next[mi] = { ...next[mi], items: [...next[mi].items] };
      next[mi].items[ii] = item;
      return next;
    });
  };

  const addRow = (mi: number, ii: number) => {
    setModules((prev) => {
      const next = [...prev];
      const item = { ...next[mi].items[ii] };
      const last = item.rows[item.rows.length - 1] || {
        rm_kg: null,
        times: null,
        second: null,
        interval_s: 60,
        checked: true,
      };
      item.rows = [...item.rows, { ...last, checked: true }];
      next[mi] = { ...next[mi], items: [...next[mi].items] };
      next[mi].items[ii] = item;
      return next;
    });
  };

  const removeRow = (mi: number, ii: number, ri: number) => {
    setModules((prev) => {
      const next = [...prev];
      const item = { ...next[mi].items[ii] };
      item.rows = item.rows.filter((_, i) => i !== ri);
      next[mi] = { ...next[mi], items: [...next[mi].items] };
      next[mi].items[ii] = item;
      return next;
    });
  };

  const totalActions = modules.reduce((s, m) => s + m.items.length, 0);
  const totalSets = modules.reduce(
    (s, m) => s + m.items.reduce((si, it) => si + it.rows.filter((r) => r.checked).length, 0),
    0,
  );
  const totalCap = modules.reduce(
    (s, m) =>
      s +
      m.items.reduce(
        (si, it) =>
          si +
          it.rows
            .filter((r) => r.checked)
            .reduce((sj, r) => sj + (Number(r.rm_kg) || 0) * (Number(r.times) || 0), 0),
        0,
      ),
    0,
  );

  const submit = async () => {
    setSaving(true);
    setError(null);
    try {
      const payload = {
        name: plan.name,
        duration_min: durationMin,
        goal_parts: plan.goal_parts || [],
        stage: plan.stage || null,
        note: note.trim() || null,
        modules: modules
          .map((m) => ({
            name: m.name,
            items: m.items
              .map((it) => ({
                motion_id: it.motion_id,
                sets: it.rows
                  .filter((r) => r.checked)
                  .map((r) => ({
                    rm_kg: r.rm_kg === "" || r.rm_kg == null ? null : Number(r.rm_kg),
                    times: r.times === "" || r.times == null ? null : Number(r.times),
                    second: r.second === "" || r.second == null ? null : Number(r.second),
                    interval_s: r.interval_s === "" || r.interval_s == null ? null : Number(r.interval_s),
                    required: true,
                  })),
              }))
              .filter((it) => it.sets.length > 0),
          }))
          .filter((m) => m.items.length > 0),
      };
      const r = await api<{ training_id: number }>("/api/self-training/from-plan", {
        method: "POST",
        body: JSON.stringify(payload),
      });
      invalidateCache();
      setSavedTrainingId(r.training_id);
    } catch (e: any) {
      setError(e?.data?.message || e?.data?.error || e?.message || "保存失败");
    } finally {
      setSaving(false);
    }
  };

  if (savedTrainingId !== null) {
    return (
      <div>
        <div className="hero" style={{ padding: "20px 18px 16px" }}>
          <div className="lab">WORKOUT COMPLETE · 训练已记录</div>
          <h2 style={{ margin: "6px 0 4px", fontSize: 20 }}>✅ {plan.name}</h2>
          <p style={{ margin: 0, fontSize: 12, color: "var(--text-3)" }}>已写入训练日志，正在为你生成练后复盘…</p>
        </div>
        <DebriefCard trainingId={savedTrainingId} autoLoad />
        <div className="cta-bar">
          <button className="btn-p" onClick={onDone}>
            <Icon name="check" size={16} />
            完成并返回
          </button>
        </div>
      </div>
    );
  }

  return (
    <div>
      <div style={{ display: "flex", gap: 8, marginBottom: 12, alignItems: "center" }}>
        <button className="btn-g" style={{ height: 40, padding: "0 14px", fontSize: 13 }} onClick={onCancel}>
          <Icon name="arrow-left" size={16} />返回
        </button>
        <div style={{ flex: 1, textAlign: "right", fontSize: 14, fontWeight: 600 }}>
          完成训练 · {plan.name}
        </div>
      </div>

      <div className="hero" style={{ padding: "18px 18px 16px" }}>
        <div className="lab">RECORD · 记录本次训练</div>
        <div className="big num" style={{ fontSize: 20 }}>
          <em>{totalActions}</em> 个动作 · <em>{totalSets}</em> 组 · <em>{Math.round(totalCap)}</em>kg 容量
        </div>
        <p>核对每组的实际数据，勾掉没做的组，然后保存到你的训练历史。</p>

        <div style={{ display: "flex", gap: 10, marginTop: 12 }}>
          <label style={{ flex: 1 }}>
            <div style={{ fontSize: 11, color: "var(--text-3)", marginBottom: 4, letterSpacing: ".08em" }}>训练时长（分钟）</div>
            <input
              type="number"
              className="auth-input"
              min={5}
              max={240}
              value={durationMin}
              onChange={(e) => setDurationMin(Number(e.target.value) || 60)}
              style={{ fontFamily: "var(--num)" }}
            />
          </label>
        </div>
      </div>

      {modules.map((m, mi) => (
        <div key={mi} className="plan-module">
          <h4>{m.name}</h4>
          {m.items.map((it, ii) => (
            <div key={ii} className="record-item">
              <div className="record-item-head">
                {it.motion_image
                  ? <img src={it.motion_image} alt="" loading="lazy" />
                  : <div className="record-item-noimg" />}
                <div className="record-item-name">{it.motion_name}</div>
              </div>

              <div className="record-sets-head">
                <span />
                <span>重量kg</span>
                <span>次数</span>
                <span>歇s</span>
                <span />
              </div>
              {it.rows.map((r, ri) => (
                <div key={ri} className={`record-set-row ${r.checked ? "" : "off"}`}>
                  <label className="record-check">
                    <input
                      type="checkbox"
                      checked={r.checked}
                      onChange={(e) => updateRow(mi, ii, ri, "checked", e.target.checked)}
                    />
                    <span className="num">{ri + 1}</span>
                  </label>
                  <input
                    type="number"
                    step="0.5"
                    className="record-input num"
                    value={r.rm_kg ?? ""}
                    onChange={(e) => updateRow(mi, ii, ri, "rm_kg", e.target.value === "" ? null : e.target.value)}
                    disabled={!r.checked}
                  />
                  <input
                    type="number"
                    className="record-input num"
                    value={r.times ?? ""}
                    onChange={(e) => updateRow(mi, ii, ri, "times", e.target.value === "" ? null : e.target.value)}
                    disabled={!r.checked}
                  />
                  <input
                    type="number"
                    className="record-input num"
                    value={r.interval_s ?? ""}
                    onChange={(e) => updateRow(mi, ii, ri, "interval_s", e.target.value === "" ? null : e.target.value)}
                    disabled={!r.checked}
                  />
                  <button className="record-del" onClick={() => removeRow(mi, ii, ri)} disabled={it.rows.length <= 1}>×</button>
                </div>
              ))}
              <button className="btn-g record-add" onClick={() => addRow(mi, ii)}>
                <Icon name="plus" size={13} />加一组
              </button>
            </div>
          ))}
        </div>
      ))}

      <div className="slabel" style={{ marginTop: 20 }}>备注 NOTE</div>
      <textarea
        className="auth-input"
        value={note}
        onChange={(e) => setNote(e.target.value.slice(0, 200))}
        maxLength={200}
        rows={2}
        style={{ minHeight: 56, resize: "vertical", fontFamily: "inherit" }}
        placeholder="今日感受、地点、伤病情况…（选填）"
      />

      {error && <div className="err" style={{ marginTop: 12 }}>{error}</div>}

      <div className="cta-bar">
        <button className="btn-p" onClick={submit} disabled={saving || totalSets === 0}>
          <Icon name="save" size={16} />
          {saving ? "保存中…" : `保存本次训练（${totalSets} 组）`}
        </button>
      </div>
    </div>
  );
}
