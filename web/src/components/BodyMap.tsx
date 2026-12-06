import { useMemo, useState } from "react";

export type BodyMapMode = "volume" | "recovery" | "untrained";

export interface BodyMapProps {
  radar: { key: string; label: string; value: number }[];
  partDaysSince?: Record<string, number>;
}

const PART_LABELS: Record<string, string> = {
  chest: "胸",
  back: "背",
  shoulder: "肩",
  arm: "臂",
  core: "腹核心",
  glutes: "臀",
  legs: "腿",
};

const MODE_META: Record<BodyMapMode, { label: string; hint: string }> = {
  volume: { label: "近 7 天负荷", hint: "颜色越亮代表近 7 天训练负荷越高" },
  recovery: { label: "恢复状态", hint: "红/橙=刚练过恢复中 · 绿=已恢复可练 · 灰=7天以上未练" },
  untrained: { label: "久未练提醒", hint: "高亮显示 7 天以上未训练的肌群" },
};

function recoveryStatus(days: number): { text: string; fill: string; opacity: number } {
  if (days <= 1) return { text: days === 0 ? "今日刚练 · 恢复中" : "1 天前 · 恢复中", fill: "#ff6060", opacity: 0.88 };
  if (days <= 3) return { text: `${days} 天前 · 恢复期`, fill: "#f5a623", opacity: 0.78 };
  if (days <= 6) return { text: `${days} 天前 · 已恢复`, fill: "var(--accent)", opacity: 0.72 };
  if (days >= 999) return { text: "暂无记录", fill: "#5a6270", opacity: 0.32 };
  return { text: `${days} 天前 · 久未练`, fill: "#5a6270", opacity: 0.38 };
}

export function BodyMap({ radar, partDaysSince }: BodyMapProps) {
  const [mode, setMode] = useState<BodyMapMode>("recovery");
  const [selected, setSelected] = useState<string | null>(null);

  const volumeMap = useMemo(() => {
    const m: Record<string, number> = {};
    for (const r of radar) m[r.key] = r.value;
    return m;
  }, [radar]);

  const maxVol = useMemo(() => Math.max(...radar.map((r) => r.value), 1), [radar]);

  const styleFor = (key: string) => {
    const isSel = selected === key;
    const stroke = isSel ? "#ffffff" : "rgba(255,255,255,0.16)";
    const strokeWidth = isSel ? 2.2 : 1;

    if (mode === "volume") {
      const v = volumeMap[key] || 0;
      if (v <= 0) return { fill: "rgba(255,255,255,0.07)", fillOpacity: 1, stroke, strokeWidth };
      const ratio = Math.min(1, v / maxVol);
      return {
        fill: "var(--accent)",
        fillOpacity: 0.25 + ratio * 0.72,
        stroke,
        strokeWidth,
      };
    }

    const days = partDaysSince?.[key] ?? 999;
    if (mode === "recovery") {
      const st = recoveryStatus(days);
      return { fill: st.fill, fillOpacity: st.opacity, stroke, strokeWidth };
    }

    // untrained mode
    const isUntrained = days >= 7;
    return {
      fill: isUntrained ? "#ff8c00" : "rgba(255,255,255,0.08)",
      fillOpacity: isUntrained ? (days >= 14 ? 0.9 : 0.65) : 1,
      stroke,
      strokeWidth,
    };
  };

  const activeKey = selected || "chest";
  const activeVol = volumeMap[activeKey] || 0;
  const activeDays = partDaysSince?.[activeKey] ?? 999;
  const activeRec = recoveryStatus(activeDays);

  const partProps = (key: string) => ({
    ...styleFor(key),
    style: { cursor: "pointer", transition: "fill 0.2s, fill-opacity 0.2s, stroke 0.2s" },
    onClick: () => setSelected((cur) => (cur === key ? null : key)),
  });

  return (
    <div className="bm-card">
      <div className="bm-modes">
        {(["recovery", "volume", "untrained"] as BodyMapMode[]).map((m) => (
          <button
            key={m}
            type="button"
            className={`bm-mode-btn ${mode === m ? "active" : ""}`}
            onClick={() => setMode(m)}
          >
            {MODE_META[m].label}
          </button>
        ))}
      </div>
      <div className="bm-hint">{MODE_META[mode].hint}</div>

      <div className="bm-svg-grid">
        {/* 正面 FRONT */}
        <div className="bm-figure">
          <div className="bm-fig-lab">正面 FRONT</div>
          <svg viewBox="0 0 160 280" className="bm-svg" role="img" aria-label="正面肌群图">
            {/* 头颈轮廓 */}
            <circle cx="80" cy="24" r="14" fill="rgba(255,255,255,0.08)" stroke="rgba(255,255,255,0.14)" />
            <rect x="73" y="38" width="14" height="10" rx="4" fill="rgba(255,255,255,0.07)" />

            {/* 肩 shoulder (左/右三角肌) */}
            <path d="M54 50 C42 52 34 62 34 74 L48 76 L54 58 Z" {...partProps("shoulder")}>
              <title>肩</title>
            </path>
            <path d="M106 50 C118 52 126 62 126 74 L112 76 L106 58 Z" {...partProps("shoulder")}>
              <title>肩</title>
            </path>

            {/* 胸 chest (左/右胸大肌) */}
            <path d="M55 52 L78 52 L78 82 C68 84 56 80 51 74 Z" {...partProps("chest")}>
              <title>胸</title>
            </path>
            <path d="M105 52 L82 52 L82 82 C92 84 104 80 109 74 Z" {...partProps("chest")}>
              <title>胸</title>
            </path>

            {/* 臂 arm (左/右肱二头肌 + 前臂) */}
            <path d="M34 76 L47 78 L44 114 L31 112 Z" {...partProps("arm")}>
              <title>臂</title>
            </path>
            <path d="M31 116 L43 118 L39 152 L28 150 Z" {...partProps("arm")}>
              <title>臂</title>
            </path>
            <path d="M126 76 L113 78 L116 114 L129 112 Z" {...partProps("arm")}>
              <title>臂</title>
            </path>
            <path d="M129 116 L117 118 L121 152 L132 150 Z" {...partProps("arm")}>
              <title>臂</title>
            </path>

            {/* 腹核心 core (腹直肌 + 腹斜肌) */}
            <path d="M58 86 L102 86 L98 138 C90 144 70 144 62 138 Z" {...partProps("core")}>
              <title>腹核心</title>
            </path>

            {/* 腿 legs (左/右股四头肌 + 小腿) */}
            <path d="M56 144 L77 146 L74 206 L54 204 Z" {...partProps("legs")}>
              <title>腿</title>
            </path>
            <path d="M104 144 L83 146 L86 206 L106 204 Z" {...partProps("legs")}>
              <title>腿</title>
            </path>
            <path d="M56 210 L73 210 L70 264 L57 264 Z" {...partProps("legs")}>
              <title>腿</title>
            </path>
            <path d="M104 210 L87 210 L90 264 L103 264 Z" {...partProps("legs")}>
              <title>腿</title>
            </path>
          </svg>
        </div>

        {/* 背面 BACK */}
        <div className="bm-figure">
          <div className="bm-fig-lab">背面 BACK</div>
          <svg viewBox="0 0 160 280" className="bm-svg" role="img" aria-label="背面肌群图">
            {/* 头颈轮廓 */}
            <circle cx="80" cy="24" r="14" fill="rgba(255,255,255,0.08)" stroke="rgba(255,255,255,0.14)" />
            <rect x="73" y="38" width="14" height="10" rx="4" fill="rgba(255,255,255,0.07)" />

            {/* 肩 shoulder (后束) */}
            <path d="M54 50 C42 52 34 62 34 74 L48 76 L54 58 Z" {...partProps("shoulder")}>
              <title>肩</title>
            </path>
            <path d="M106 50 C118 52 126 62 126 74 L112 76 L106 58 Z" {...partProps("shoulder")}>
              <title>肩</title>
            </path>

            {/* 背 back (斜方肌 + 背阔肌 + 竖脊肌) */}
            <path d="M62 46 L98 46 L108 72 L102 126 L58 126 L52 72 Z" {...partProps("back")}>
              <title>背</title>
            </path>

            {/* 臂 arm (肱三头肌 + 前臂) */}
            <path d="M34 76 L47 78 L44 114 L31 112 Z" {...partProps("arm")}>
              <title>臂</title>
            </path>
            <path d="M31 116 L43 118 L39 152 L28 150 Z" {...partProps("arm")}>
              <title>臂</title>
            </path>
            <path d="M126 76 L113 78 L116 114 L129 112 Z" {...partProps("arm")}>
              <title>臂</title>
            </path>
            <path d="M129 116 L117 118 L121 152 L132 150 Z" {...partProps("arm")}>
              <title>臂</title>
            </path>

            {/* 臀 glutes (左/右臀大肌) */}
            <path d="M55 130 L78 130 L78 162 C64 164 54 156 53 144 Z" {...partProps("glutes")}>
              <title>臀</title>
            </path>
            <path d="M105 130 L82 130 L82 162 C96 164 106 156 107 144 Z" {...partProps("glutes")}>
              <title>臀</title>
            </path>

            {/* 腿 legs (腘绳肌 + 小腿) */}
            <path d="M55 166 L77 166 L74 208 L54 206 Z" {...partProps("legs")}>
              <title>腿</title>
            </path>
            <path d="M105 166 L83 166 L86 208 L106 206 Z" {...partProps("legs")}>
              <title>腿</title>
            </path>
            <path d="M56 212 L73 212 L70 264 L57 264 Z" {...partProps("legs")}>
              <title>腿</title>
            </path>
            <path d="M104 212 L87 212 L90 264 L103 264 Z" {...partProps("legs")}>
              <title>腿</title>
            </path>
          </svg>
        </div>
      </div>

      {/* 部位快选条 + 详情 */}
      <div className="bm-chips">
        {Object.entries(PART_LABELS).map(([k, label]) => (
          <button
            key={k}
            type="button"
            className={`bm-chip ${activeKey === k ? "active" : ""}`}
            onClick={() => setSelected(k)}
          >
            {label}
          </button>
        ))}
      </div>

      <div className="bm-detail num">
        <span className="bm-detail-name">{PART_LABELS[activeKey]}</span>
        <span className="bm-detail-sep">·</span>
        <span>近 7 天负荷 <b>{activeVol}</b></span>
        <span className="bm-detail-sep">·</span>
        <span>{activeRec.text}</span>
      </div>
    </div>
  );
}
