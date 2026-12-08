import { useEffect, useState } from "react";
import { api } from "../../api";
import { Icon } from "../../components/Icon";
import Modal from "../../components/Modal";
import type { PromptExportResponse } from "../../types";

async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fallback below
  }
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

export function PromptExportModal({
  onClose,
  onSwitchToImport,
}: {
  onClose: () => void;
  onSwitchToImport?: () => void;
}) {
  const [mode, setMode] = useState<"json" | "discuss">("json");
  const [days, setDays] = useState<number>(90);
  const [data, setData] = useState<PromptExportResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    setCopied(false);
    api<PromptExportResponse>(`/api/cycles/export-prompt?mode=${mode}&days=${days}`)
      .then((res) => {
        if (!cancelled) setData(res);
      })
      .catch((e: any) => {
        if (!cancelled) setError(e?.message || "生成预填充 Prompt 失败");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [mode, days]);

  const handleCopy = async () => {
    if (!data?.prompt) return;
    const ok = await copyText(data.prompt);
    if (ok) {
      setCopied(true);
      setTimeout(() => setCopied(false), 2800);
    }
  };

  const s = data?.summary;

  return (
    <Modal onClose={onClose}>
      <div className="vol-head" style={{ marginBottom: 10 }}>
        <div>
          <div className="vol-title">导出预填充 7水容量切割 Prompt</div>
          <div className="vol-sub">
            自动拼装 11 节方法论 + 个人画像 + 真实超猩与自训融合数据，复制给 ChatGPT / Claude / Gemini / DeepSeek 零额度消耗。
          </div>
        </div>
        <span className="vol-badge acc">0 Neurons</span>
      </div>

      <div className="seg" style={{ marginTop: 10 }}>
        <button className={mode === "json" ? "on" : ""} onClick={() => setMode("json")}>
          直接输出可导入 JSON 模式
        </button>
        <button className={mode === "discuss" ? "on" : ""} onClick={() => setMode("discuss")}>
          深度讨论模式
        </button>
      </div>

      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, marginTop: 12, flexWrap: "wrap" }}>
        <span style={{ fontSize: 12, color: "var(--text-3)" }}>
          {mode === "json"
            ? "末尾附带严格 Gym Log JSON v1.0 契约，可直接一键导入周期"
            : "先与外部大模型对齐信息缺口、讨论肌群优先级与恢复约束"}
        </span>
        <div style={{ display: "inline-flex", gap: 4 }}>
          {[30, 60, 90].map((d) => (
            <button
              key={d}
              type="button"
              className={`vol-btn sm ${days === d ? "primary" : ""}`}
              onClick={() => setDays(d)}
            >
              近{d}天
            </button>
          ))}
        </div>
      </div>

      {s && (
        <div className="vol-kpis cols-6" style={{ marginTop: 12 }}>
          <div className="vol-kpi">
            <div className="vol-kpi-k">融合分析场次</div>
            <div className="vol-kpi-v acc num">{s.sessions_analyzed}</div>
          </div>
          <div className="vol-kpi">
            <div className="vol-kpi-k">超猩私教 / 团课</div>
            <div className="vol-kpi-v num">
              {s.pt_sessions}
              <small>/ {s.group_classes}</small>
            </div>
          </div>
          <div className="vol-kpi">
            <div className="vol-kpi-k">{days}天正式工作组</div>
            <div className="vol-kpi-v num">{s.working_sets_90d}</div>
          </div>
          <div className="vol-kpi">
            <div className="vol-kpi-k">熟悉/核心动作</div>
            <div className="vol-kpi-v num">{s.familiar_exercises_count}</div>
          </div>
          <div className="vol-kpi">
            <div className="vol-kpi-k">硬排除动作</div>
            <div className={`vol-kpi-v num ${s.excluded_count > 0 ? "warn" : ""}`}>{s.excluded_count}</div>
          </div>
          <div className="vol-kpi">
            <div className="vol-kpi-k">Prompt 字符</div>
            <div className="vol-kpi-v num">{data?.prompt ? data.prompt.length : 0}</div>
          </div>
        </div>
      )}

      {loading && <div className="loading">正在融合超猩与自训历史并组装 Prompt…</div>}
      {error && <div className="err">{error}</div>}

      {!loading && data?.prompt && (
        <>
          <div style={{ marginTop: 12 }}>
            <textarea
              readOnly
              rows={13}
              className="vol-textarea mono"
              value={data.prompt}
              onFocus={(e) => e.currentTarget.select()}
            />
          </div>

          <div style={{ display: "flex", gap: 8, marginTop: 12, flexWrap: "wrap" }}>
            <button type="button" className="btn-p" style={{ flex: 1, height: 46 }} onClick={handleCopy}>
              <Icon name={copied ? "check" : "copy"} size={16} />
              {copied ? "已复制到剪贴板！" : "一键复制完整 Prompt"}
            </button>
            {onSwitchToImport && (
              <button
                type="button"
                className="btn-g"
                style={{ height: 46, padding: "0 16px" }}
                onClick={onSwitchToImport}
              >
                去粘贴导入 JSON →
              </button>
            )}
          </div>
        </>
      )}
    </Modal>
  );
}
