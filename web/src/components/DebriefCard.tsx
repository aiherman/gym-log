import { useEffect, useState } from "react";
import { api } from "../api";
import { Icon } from "./Icon";

export interface DebriefData {
  training_id: number;
  date: string;
  title: string;
  training_type_label: string;
  metrics: {
    exercise_count: number;
    total_sets: number;
    total_reps: number;
    total_volume_kg: number;
  };
  hit_parts: string[];
  heart_rate?: {
    data_source?: string;
    sample_count?: number;
    avg_bpm: number | null;
    min_bpm?: number | null;
    max_bpm: number | null;
    p95_bpm?: number | null;
    coverage_ratio?: number;
    matched_calories_kcal?: number | null;
    matched_azm?: number | null;
  } | null;
  ai_comment: string;
  export_prompt: string;
}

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
    ta.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

export function DebriefCard({
  trainingId,
  autoLoad = true,
  compact = false,
}: {
  trainingId: number;
  autoLoad?: boolean;
  compact?: boolean;
}) {
  const [data, setData] = useState<DebriefData | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api<DebriefData>(`/api/sessions/${trainingId}/debrief`);
      setData(res);
    } catch (e: any) {
      setError(e?.message || "生成复盘失败");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    setData(null);
    setError(null);
    setCopied(false);
    if (autoLoad && trainingId) {
      load();
    }
  }, [trainingId, autoLoad]);

  const handleCopy = async () => {
    if (!data?.export_prompt) return;
    const ok = await copyText(data.export_prompt);
    if (ok) {
      setCopied(true);
      setTimeout(() => setCopied(false), 2600);
    }
  };

  if (!data && !loading && !error) {
    return (
      <div className="db-card">
        <div className="db-head">
          <div className="db-title">
            <Icon name="bolt" size={15} />
            AI 练后复盘（Debrief）
          </div>
          <button type="button" className="btn-g db-btn" onClick={load}>
            生成本次复盘
          </button>
        </div>
        <div className="db-sub">自动总结本次容量与肌群平衡，并生成可复制给外部 Agent 的深度复盘提示词</div>
      </div>
    );
  }

  return (
    <div className={`db-card ${compact ? "compact" : ""}`}>
      <div className="db-head">
        <div className="db-title">
          <Icon name="bolt" size={15} />
          AI 练后复盘 · DEBRIEF
        </div>
        {data && (
          <button type="button" className="db-refresh" onClick={load} disabled={loading} title="重新生成">
            {loading ? "生成中…" : "重新生成"}
          </button>
        )}
      </div>

      {loading && !data && <div className="db-loading">正在由 Qwen3 生成本次训练复盘与肌群点评…</div>}
      {error && <div className="err" style={{ margin: "8px 0" }}>{error}</div>}

      {data && (
        <>
          <div className="db-metrics num">
            <span><b>{data.metrics.exercise_count}</b> 动作</span>
            <span><b>{data.metrics.total_sets}</b> 组</span>
            <span><b>{(data.metrics.total_volume_kg / 1000).toFixed(2)}t</b> 容量</span>
            {data.hit_parts.length > 0 && <span>部位：{data.hit_parts.join("·")}</span>}
            {data.heart_rate && data.heart_rate.avg_bpm != null && (
              <span className="db-hr-badge">
                心率均 <b>{Math.round(data.heart_rate.avg_bpm)}</b>
                {data.heart_rate.max_bpm != null ? ` / 峰 ${Math.round(data.heart_rate.max_bpm)}` : ""} bpm
              </span>
            )}
            {data.heart_rate && data.heart_rate.matched_calories_kcal != null && (
              <span>消耗 <b>{Math.round(data.heart_rate.matched_calories_kcal)}</b> kcal</span>
            )}
          </div>

          <div className="db-comment">
            {data.ai_comment.split("\n").filter((l) => l.trim()).map((line, idx) => (
              <p key={idx}>{line}</p>
            ))}
          </div>

          <div className="db-actions">
            <button type="button" className="btn-p db-copy-btn" onClick={handleCopy}>
              <Icon name="check" size={15} />
              {copied ? "已复制！可粘贴到 Claude / ChatGPT 深度分析" : "复制给其他 Agent 深度复盘"}
            </button>
          </div>
        </>
      )}
    </div>
  );
}
