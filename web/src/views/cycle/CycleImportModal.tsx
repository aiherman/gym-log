import { useMemo, useState } from "react";
import { api } from "../../api";
import { invalidateCache } from "../../cache";
import { Icon } from "../../components/Icon";
import Modal from "../../components/Modal";
import type {
  CycleImportResponse,
  CycleUnmatchedExercise,
  CycleValidationReport,
  TrainingCycle,
} from "../../types";

const SAMPLE_JSON = JSON.stringify(
  {
    schema_version: "1.0",
    cycle: {
      name: "自然增肌4练1休 · 容量切割试运行v1",
      split_label: "4练1休",
      train_days: 4,
      rest_days: 1,
      target_weekly_working_sets: 56,
      target_daily_avg_sets: 14,
      notes: "试运行起始容量，固定执行3–4周期后按A–E反馈动态微调",
    },
    muscle_pools: [
      { muscle: "胸肌", priority: 1, weekly_direct_sets: 10, explore_range: [8, 12], suggested_freq: 2 },
      { muscle: "背阔肌", priority: 1, weekly_direct_sets: 10, explore_range: [8, 12], suggested_freq: 2 },
      { muscle: "三角肌中束", priority: 1, weekly_direct_sets: 8, explore_range: [8, 12], suggested_freq: 2 },
      { muscle: "股四头肌", priority: 1, weekly_direct_sets: 10, explore_range: [8, 12], suggested_freq: 2 },
      { muscle: "腘绳肌", priority: 2, weekly_direct_sets: 10, explore_range: [8, 12], suggested_freq: 2 },
      { muscle: "臀大肌", priority: 2, weekly_direct_sets: 4, explore_range: [4, 8], suggested_freq: 1 },
      { muscle: "腹肌", priority: 3, weekly_direct_sets: 4, explore_range: [4, 6], suggested_freq: 1 },
    ],
    days: [
      {
        day_index: 1,
        day_type: "train",
        title: "D1 · 上肢A（胸+背阔+中束）",
        priority_muscles: ["胸肌", "背阔肌", "三角肌中束"],
        estimated_duration_min: 48,
        modules: [
          {
            name: "主要练习",
            items: [
              {
                name: "哑铃上斜卧推",
                set_type: "working",
                target_muscle: "胸肌",
                sets: 5,
                reps_range: [8, 12],
                rir: "1-2",
                rest_s: 90,
                muscle_length_bias: "lengthened",
                resistance_profile: "descending",
                recovery_cost: "medium",
              },
              {
                name: "高位下拉",
                set_type: "working",
                target_muscle: "背阔肌",
                sets: 5,
                reps_range: [8, 12],
                rir: "1-2",
                rest_s: 90,
                muscle_length_bias: "lengthened",
                resistance_profile: "descending",
                recovery_cost: "medium",
              },
              {
                name: "绳索侧平举",
                set_type: "working",
                target_muscle: "三角肌中束",
                sets: 4,
                reps_range: [12, 15],
                rir: "1-2",
                rest_s: 75,
                muscle_length_bias: "lengthened",
                resistance_profile: "constant",
                recovery_cost: "low",
              },
            ],
          },
        ],
      },
      {
        day_index: 2,
        day_type: "train",
        title: "D2 · 下肢A（股四+腘绳+腹）",
        priority_muscles: ["股四头肌", "腘绳肌", "腹肌"],
        estimated_duration_min: 50,
        modules: [
          {
            name: "主要练习",
            items: [
              {
                name: "哈克深蹲",
                set_type: "working",
                target_muscle: "股四头肌",
                sets: 5,
                reps_range: [8, 12],
                rir: "1-2",
                rest_s: 120,
                muscle_length_bias: "lengthened",
                resistance_profile: "descending",
                recovery_cost: "medium",
              },
              {
                name: "坐姿腿弯举",
                set_type: "working",
                target_muscle: "腘绳肌",
                sets: 5,
                reps_range: [10, 12],
                rir: "1-2",
                rest_s: 90,
                muscle_length_bias: "lengthened",
                resistance_profile: "constant",
                recovery_cost: "low",
              },
              {
                name: "绳索卷腹",
                set_type: "working",
                target_muscle: "腹肌",
                sets: 4,
                reps_range: [12, 15],
                rir: "1-2",
                rest_s: 60,
                muscle_length_bias: "mid",
                resistance_profile: "constant",
                recovery_cost: "low",
              },
            ],
          },
        ],
      },
      {
        day_index: 3,
        day_type: "train",
        title: "D3 · 上肢B（胸+背阔+中束）",
        priority_muscles: ["胸肌", "背阔肌", "三角肌中束"],
        estimated_duration_min: 48,
        modules: [
          {
            name: "主要练习",
            items: [
              {
                name: "坐姿蝴蝶机夹胸",
                set_type: "working",
                target_muscle: "胸肌",
                sets: 5,
                reps_range: [10, 14],
                rir: "1-2",
                rest_s: 75,
                muscle_length_bias: "shortened",
                resistance_profile: "constant",
                recovery_cost: "low",
              },
              {
                name: "坐姿绳索划船",
                set_type: "working",
                target_muscle: "背阔肌",
                sets: 5,
                reps_range: [8, 12],
                rir: "1-2",
                rest_s: 90,
                muscle_length_bias: "mid",
                resistance_profile: "constant",
                recovery_cost: "low",
              },
              {
                name: "哑铃侧平举",
                set_type: "working",
                target_muscle: "三角肌中束",
                sets: 4,
                reps_range: [12, 16],
                rir: "1-2",
                rest_s: 75,
                muscle_length_bias: "shortened",
                resistance_profile: "ascending",
                recovery_cost: "low",
              },
            ],
          },
        ],
      },
      {
        day_index: 4,
        day_type: "train",
        title: "D4 · 下肢B（股四+腘绳+臀）",
        priority_muscles: ["股四头肌", "腘绳肌", "臀大肌"],
        estimated_duration_min: 50,
        modules: [
          {
            name: "主要练习",
            items: [
              {
                name: "坐姿腿屈伸",
                set_type: "working",
                target_muscle: "股四头肌",
                sets: 5,
                reps_range: [10, 15],
                rir: "1-2",
                rest_s: 75,
                muscle_length_bias: "shortened",
                resistance_profile: "ascending",
                recovery_cost: "low",
              },
              {
                name: "俯卧腿弯举",
                set_type: "working",
                target_muscle: "腘绳肌",
                sets: 5,
                reps_range: [10, 14],
                rir: "1-2",
                rest_s: 90,
                muscle_length_bias: "shortened",
                resistance_profile: "ascending",
                recovery_cost: "low",
              },
              {
                name: "杠铃臀推",
                set_type: "working",
                target_muscle: "臀大肌",
                sets: 4,
                reps_range: [8, 12],
                rir: "1-2",
                rest_s: 120,
                muscle_length_bias: "shortened",
                resistance_profile: "ascending",
                recovery_cost: "medium",
              },
            ],
          },
        ],
      },
      {
        day_index: 5,
        day_type: "rest",
        title: "D5 · 主动恢复与休息日",
        priority_muscles: [],
        modules: [],
      },
    ],
  },
  null,
  2,
);

function tryExtractJson(raw: string): any | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  try {
    return JSON.parse(candidate);
  } catch {
    const firstBrace = candidate.indexOf("{");
    const lastBrace = candidate.lastIndexOf("}");
    if (firstBrace >= 0 && lastBrace > firstBrace) {
      try {
        return JSON.parse(candidate.slice(firstBrace, lastBrace + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}

export function CycleImportModal({
  onClose,
  onImported,
}: {
  onClose: () => void;
  onImported: (cycleId: number, cycle?: TrainingCycle) => void;
}) {
  const [rawText, setRawText] = useState("");
  const [activate, setActivate] = useState(true);
  const [createMissing, setCreateMissing] = useState(false);
  const [overrides, setOverrides] = useState<Record<string, string>>({});
  const [unmatched, setUnmatched] = useState<CycleUnmatchedExercise[]>([]);
  const [validation, setValidation] = useState<CycleValidationReport | null>(null);
  const [parsedPreview, setParsedPreview] = useState<any | null>(null);
  const [needsResolution, setNeedsResolution] = useState(false);
  const [loading, setLoading] = useState(false);
  const [validating, setValidating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const uniqueUnmatched = useMemo(() => {
    const seen = new Map<string, CycleUnmatchedExercise>();
    for (const u of unmatched) {
      if (!seen.has(u.name)) seen.set(u.name, u);
    }
    return Array.from(seen.values());
  }, [unmatched]);

  const buildExerciseOverrides = (): {
    map: Record<string, number>;
    wantsCreateMissing: boolean;
  } => {
    const map: Record<string, number> = {};
    let wantsCreate = createMissing;
    for (const u of uniqueUnmatched) {
      const sel = overrides[u.name];
      if (!sel || sel === "__create__") {
        wantsCreate = true;
      } else {
        const num = Number(sel);
        if (Number.isFinite(num) && num !== 0) {
          map[u.name] = num;
        }
      }
    }
    return { map, wantsCreateMissing: wantsCreate };
  };

  const runPreviewValidate = async () => {
    setError(null);
    if (!rawText.trim()) {
      setError("请先粘贴外部 AI 回复（含 ```json 代码块）或纯 JSON");
      return;
    }
    setValidating(true);
    try {
      const { map } = buildExerciseOverrides();
      const res = await api<{
        validation: CycleValidationReport;
        resolved_matches?: any;
        unmatched?: CycleUnmatchedExercise[];
        parsed?: any;
      }>("/api/cycles/validate", {
        method: "POST",
        body: JSON.stringify({
          raw_text: rawText,
          exercise_overrides: Object.keys(map).length > 0 ? map : undefined,
        }),
      });
      setParsedPreview(res.parsed ?? tryExtractJson(rawText));
      setValidation(res.validation);
      if (res.unmatched && res.unmatched.length > 0) {
        setUnmatched(res.unmatched);
        setNeedsResolution(true);
        setOverrides((prev) => {
          const next = { ...prev };
          for (const item of res.unmatched || []) {
            if (!next[item.name]) {
              const best = item.candidates?.[0];
              next[item.name] = best ? String(best.motion_id) : "__create__";
            }
          }
          return next;
        });
      }
    } catch (e: any) {
      setError(e?.data?.message || e?.data?.error || e?.message || "校验失败");
    } finally {
      setValidating(false);
    }
  };

  const submitImport = async (isConfirmStep: boolean) => {
    if (!rawText.trim()) {
      setError("请先粘贴外部大模型输出的周期 JSON 或完整回复");
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const { map, wantsCreateMissing } = isConfirmStep
        ? buildExerciseOverrides()
        : { map: {}, wantsCreateMissing: createMissing };

      const res = await api<CycleImportResponse>("/api/cycles/import-json", {
        method: "POST",
        body: JSON.stringify({
          raw_text: rawText,
          create_missing_exercises: isConfirmStep ? wantsCreateMissing : createMissing,
          exercise_overrides: Object.keys(map).length > 0 ? map : undefined,
          activate,
        }),
      });

      if (res.validation) setValidation(res.validation);
      if (res.parsed) setParsedPreview(res.parsed);

      if (res.ok && res.cycle_id) {
        invalidateCache("/api/cycles");
        invalidateCache("/api/plans");
        invalidateCache("/api/exercises");
        invalidateCache("/api/cc/");
        onImported(res.cycle_id, res.cycle);
        return;
      }

      if (res.needs_resolution) {
        const list = res.unmatched || [];
        setUnmatched(list);
        setNeedsResolution(true);
        // Pre-select highest-score fuzzy candidate if available, else __create__
        setOverrides((prev) => {
          const next = { ...prev };
          for (const item of list) {
            if (!next[item.name]) {
              const best = item.candidates?.[0];
              next[item.name] = best ? String(best.motion_id) : "__create__";
            }
          }
          return next;
        });
        return;
      }

      setError(res.message || res.error || "导入失败，请检查 JSON 格式与必填字段");
    } catch (e: any) {
      setError(e?.data?.message || e?.data?.error || e?.message || "导入失败");
    } finally {
      setLoading(false);
    }
  };

  const previewCycleName = parsedPreview?.cycle?.name || parsedPreview?.name;
  const previewDaysCount = Array.isArray(parsedPreview?.days) ? parsedPreview.days.length : 0;
  const previewWeeklySets =
    parsedPreview?.cycle?.target_weekly_working_sets ?? parsedPreview?.cycle?.target_weekly_sets ?? null;

  return (
    <Modal onClose={onClose}>
      <div className="vol-head" style={{ marginBottom: 10 }}>
        <div>
          <div className="vol-title">JSON 一键导入训练周期</div>
          <div className="vol-sub">
            直接粘贴外部大模型完整回复（自动提取 ```json 代码块）或纯 JSON，自动对齐动作库并执行 6 项确定性质量核查。
          </div>
        </div>
      </div>

      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 6 }}>
        <label style={{ fontSize: 12, color: "var(--text-2)", fontWeight: 600 }}>粘贴 AI 回复或 JSON</label>
        <button
          type="button"
          className="vol-btn sm"
          onClick={() => {
            setRawText(SAMPLE_JSON);
            setNeedsResolution(false);
            setUnmatched([]);
            setValidation(null);
            setError(null);
          }}
        >
          填入示例模板
        </button>
      </div>

      <textarea
        rows={8}
        className="vol-textarea mono"
        placeholder={'粘贴 ChatGPT / Claude / Gemini / DeepSeek 的完整输出或 {"schema_version":"1.0", ...}'}
        value={rawText}
        onChange={(e) => {
          setRawText(e.target.value);
          if (needsResolution) setNeedsResolution(false);
        }}
      />

      <div className="togglerow" style={{ marginTop: 10, padding: "10px 14px", borderRadius: 12 }}>
        <div>
          <b style={{ fontSize: 13 }}>导入后立即设为当前活跃周期</b>
          <p style={{ fontSize: 11.5 }}>战况室与「当前周期」将立即切换至该计划</p>
        </div>
        <label className="switch">
          <input type="checkbox" checked={activate} onChange={(e) => setActivate(e.target.checked)} />
          <i />
        </label>
      </div>

      <div className="togglerow" style={{ marginTop: 8, padding: "10px 14px", borderRadius: 12 }}>
        <div>
          <b style={{ fontSize: 13 }}>自动创建动作库缺失的自定义动作</b>
          <p style={{ fontSize: 11.5 }}>关闭时将先列出未匹配动作供你手动映射</p>
        </div>
        <label className="switch">
          <input type="checkbox" checked={createMissing} onChange={(e) => setCreateMissing(e.target.checked)} />
          <i />
        </label>
      </div>

      {parsedPreview && (
        <div className="vol-card calm" style={{ marginTop: 12, padding: 12 }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
            <b style={{ fontSize: 13.5 }}>{previewCycleName || "待导入训练周期"}</b>
            <div style={{ display: "flex", gap: 6 }}>
              {parsedPreview?.cycle?.split_label && (
                <span className="vol-badge acc">{parsedPreview.cycle.split_label}</span>
              )}
              <span className="vol-badge num">{previewDaysCount} 天循环</span>
              {previewWeeklySets != null && <span className="vol-badge num">{previewWeeklySets} 组/周</span>}
            </div>
          </div>
        </div>
      )}

      {needsResolution && uniqueUnmatched.length > 0 && (
        <div style={{ marginTop: 14 }}>
          <div className="slabel" style={{ margin: "6px 0 10px" }}>
            未匹配动作对齐 UNMATCHED ({uniqueUnmatched.length})
          </div>
          <div className="vol-note-banner warn" style={{ marginTop: 0 }}>
            <span>
              以下动作在你的动作库中未精确命中，请选择相近动作替换，或选择「自动创建自定义动作」后确认导入：
            </span>
          </div>
          {uniqueUnmatched.map((item) => (
            <div key={item.name} className="vol-unmatched-row">
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, marginBottom: 8 }}>
                <b style={{ fontSize: 13.5 }}>{item.name}</b>
                <div style={{ display: "flex", gap: 5 }}>
                  <span className="vol-badge num">D{item.day_index}</span>
                  {item.target_muscle && <span className="vol-badge acc">{item.target_muscle}</span>}
                </div>
              </div>
              <select
                className="vol-select"
                value={overrides[item.name] || "__create__"}
                onChange={(e) => setOverrides((prev) => ({ ...prev, [item.name]: e.target.value }))}
              >
                <option value="__create__">+ 自动创建为自定义动作「{item.name}」</option>
                {(item.candidates || []).map((c) => (
                  <option key={c.motion_id} value={String(c.motion_id)}>
                    映射到：{c.name}
                    {c.primary_muscles?.length ? ` (${c.primary_muscles.slice(0, 2).join("/")})` : ""}
                    {c.equipment?.length ? ` · ${c.equipment[0]}` : ""}
                  </option>
                ))}
              </select>
            </div>
          ))}
        </div>
      )}

      {validation && (
        <div style={{ marginTop: 14 }}>
          <div className="slabel" style={{ margin: "6px 0 10px" }}>
            6 项确定性质量核查
            <span className="slabel-extra num">
              {validation.errors === 0 ? "无阻断错误" : `${validation.errors} 错误`} · {validation.warnings} 提醒
            </span>
          </div>
          <div className="vol-check-list">
            {(validation.checks || []).map((ck, idx) => (
              <div key={ck.id || idx} className={`vol-check-item ${ck.status}`}>
                <span className="vol-check-dot">
                  {ck.status === "pass" ? "✓" : ck.status === "warn" ? "!" : "×"}
                </span>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 13, fontWeight: 600 }}>
                    {ck.rule ? `${ck.rule}. ` : ""}
                    {ck.name}
                  </div>
                  <div style={{ fontSize: 12, color: "var(--text-2)", marginTop: 2 }}>{ck.message}</div>
                  {ck.details && ck.details.length > 0 && (
                    <ul className="vol-checklist">
                      {ck.details.slice(0, 5).map((d, j) => (
                        <li key={j}>{d}</li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {error && <div className="err">{error}</div>}

      <div style={{ display: "flex", gap: 8, marginTop: 14, flexWrap: "wrap" }}>
        <button
          type="button"
          className="btn-g"
          style={{ height: 46, padding: "0 16px" }}
          onClick={runPreviewValidate}
          disabled={validating || loading || !rawText.trim()}
        >
          {validating ? "校验中…" : "仅校验预览"}
        </button>
        {needsResolution ? (
          <button
            type="button"
            className="btn-p"
            style={{ flex: 1, height: 46 }}
            onClick={() => submitImport(true)}
            disabled={loading}
          >
            <Icon name="check" size={16} />
            {loading ? "导入中…" : "确认映射并导入周期"}
          </button>
        ) : (
          <button
            type="button"
            className="btn-p"
            style={{ flex: 1, height: 46 }}
            onClick={() => submitImport(false)}
            disabled={loading || !rawText.trim()}
          >
            <Icon name="bolt" size={16} />
            {loading ? "解析与校验中…" : "校验并一键导入周期"}
          </button>
        )}
      </div>
    </Modal>
  );
}
