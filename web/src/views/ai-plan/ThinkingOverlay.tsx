import { useEffect, useState } from "react";

const THINK_STEPS = [
  "读取你的历史训练记录…",
  "识别最近已练过的动作…",
  "根据 NASM OPT 阶段筛选动作池…",
  "按目标部位分配训练容量…",
  "匹配你勾选的可用器械…",
  "规避酸痛部位、伤病相关动作…",
  "组合主项 / 辅助 / 核心的顺序…",
  "校准组数、次数与间歇…",
  "整理最终课表…",
];

export function ThinkingOverlay({ parts, duration, stage }: { parts: string[]; duration: number; stage: string }) {
  const [tick, setTick] = useState(0);
  const [progress, setProgress] = useState(0);
  const [dots, setDots] = useState("");

  useEffect(() => {
    const t1 = setInterval(() => {
      setTick((v) => (v + 1) % THINK_STEPS.length);
    }, 1600);
    const start = Date.now();
    const t2 = setInterval(() => {
      const elapsed = (Date.now() - start) / 1000;
      let p = elapsed < 12 ? (elapsed / 12) * 85 : 85 + (1 - Math.exp(-(elapsed - 12) / 6)) * 10;
      if (p > 95) p = 95;
      setProgress(p);
    }, 120);
    const t3 = setInterval(() => {
      setDots((d) => (d.length >= 3 ? "" : d + "."));
    }, 400);
    return () => {
      clearInterval(t1);
      clearInterval(t2);
      clearInterval(t3);
    };
  }, []);

  return (
    <div className="think-mask" role="alertdialog" aria-live="polite">
      <div className="think-card">
        <div className="think-brain">
          <span className="orb" />
          <span className="orb" />
          <span className="orb" />
        </div>
        <div className="think-title">
          深度思考中<span className="think-dots">{dots}</span>
        </div>
        <div className="think-meta num">
          {parts.join(" + ")} · {duration}min · {stage}
        </div>

        <div className="think-bar">
          <div className="think-bar-fill" style={{ width: `${progress}%` }} />
        </div>
        <div className="think-hint">
          预计 <b className="num">10-20s</b>，请稍候
        </div>

        <ul className="think-steps">
          {THINK_STEPS.map((s, i) => {
            const state = i < tick ? "done" : i === tick ? "cur" : "wait";
            return (
              <li key={i} className={`ts-${state}`}>
                <span className="ts-ico">
                  {state === "done" ? "✓" : state === "cur" ? <span className="ts-spin" /> : "·"}
                </span>
                <span className="ts-txt">{s}</span>
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}
