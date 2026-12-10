import type { SessionSummary } from "../types";
import type { BodyMap3DSnapshotResult } from "../components/BodyMap3D";
import type { WorkoutHrResponse } from "../components/WorkoutHrCard";
import { formatBjtClock } from "./time-bjt";

export type PosterTemplate = "detailed" | "minimal";
export type PosterMuscleMode = "session" | "recovery";

export interface PosterExerciseSummary {
  name: string;
  workingSets: number;
  totalReps: number;
  maxWeightKg: number | null;
  totalVolumeKg: number;
}

export interface WorkoutPosterInput {
  session: SessionSummary;
  detail?: any;
  hr?: WorkoutHrResponse | null;
  snapshots?: BodyMap3DSnapshotResult | null;
  muscleMode: PosterMuscleMode;
  template: PosterTemplate;
  showWeight: boolean;
}

const FONT =
  '"Inter", -apple-system, BlinkMacSystemFont, "PingFang SC", "Noto Sans SC", "Microsoft YaHei", sans-serif';

const WARMUP_MOD_RE = /训练准备|神经肌肉激活|训练恢复|热身|激活|恢复|放松|拉伸/i;
const WARMUP_EX_RE = /^(SMR-|静态拉伸|动态拉伸)/i;

const ZONE_COLORS: Record<string, string> = {
  Z1: "#60A5FA",
  Z2: "#34D399",
  Z3: "#FBBF24",
  Z4: "#FB923C",
  Z5: "#F87171",
};

export function extractPosterExercises(detail: any): {
  exercises: PosterExerciseSummary[];
  totalWorkingSets: number;
  totalReps: number;
  totalVolumeKg: number;
} {
  const byName = new Map<string, PosterExerciseSummary>();
  let totalWorkingSets = 0;
  let totalReps = 0;
  let totalVolumeKg = 0;

  for (const mod of detail?.modules || []) {
    const modName = String(mod?.module_name || "");
    if (WARMUP_MOD_RE.test(modName)) continue;

    for (const lg of mod?.load_groups || []) {
      if (lg?.disabled) continue;
      for (const am of lg?.action_motions || []) {
        const motionName = String(am?.motion_name || "").trim();
        if (!motionName || WARMUP_EX_RE.test(motionName)) continue;

        const allSets = Array.isArray(am?.sets) ? am.sets : [];
        const requiredSets = allSets.filter((s: any) => s?.required !== 0);
        const visibleSets = requiredSets.length > 0 ? requiredSets : allSets;

        let workingCount = 0;
        let repsSum = 0;
        let maxW: number | null = null;
        let volSum = 0;

        for (const st of visibleSets) {
          if (st?.set_type === "warmup") continue;
          workingCount += 1;
          const reps = Number(st?.times) || 0;
          const kg = Number(st?.rm_kg) || 0;
          repsSum += reps;
          if (kg > 0) {
            maxW = maxW == null ? kg : Math.max(maxW, kg);
            if (reps > 0) volSum += kg * reps;
          }
        }

        if (workingCount === 0) continue;
        totalWorkingSets += workingCount;
        totalReps += repsSum;
        totalVolumeKg += volSum;

        const existing = byName.get(motionName);
        if (existing) {
          existing.workingSets += workingCount;
          existing.totalReps += repsSum;
          existing.totalVolumeKg += volSum;
          if (maxW != null) {
            existing.maxWeightKg = existing.maxWeightKg == null ? maxW : Math.max(existing.maxWeightKg, maxW);
          }
        } else {
          byName.set(motionName, {
            name: motionName,
            workingSets: workingCount,
            totalReps: repsSum,
            maxWeightKg: maxW,
            totalVolumeKg: volSum,
          });
        }
      }
    }
  }

  return {
    exercises: [...byName.values()],
    totalWorkingSets,
    totalReps,
    totalVolumeKg,
  };
}

function roundRectPath(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function drawCard(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r = 24,
  fill = "#121216",
  stroke = "rgba(255, 255, 255, 0.08)",
) {
  roundRectPath(ctx, x, y, w, h, r);
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = stroke;
  ctx.stroke();
}

function truncateText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string {
  if (ctx.measureText(text).width <= maxWidth) return text;
  let s = text;
  while (s.length > 1 && ctx.measureText(`${s}…`).width > maxWidth) {
    s = s.slice(0, -1);
  }
  return `${s}…`;
}

function drawPill(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  text: string,
  opts?: { bg?: string; color?: string; border?: string; font?: string; padX?: number; h?: number },
): number {
  const font = opts?.font || `600 22px ${FONT}`;
  const padX = opts?.padX ?? 18;
  const h = opts?.h ?? 40;
  ctx.save();
  ctx.font = font;
  const w = Math.ceil(ctx.measureText(text).width + padX * 2);
  roundRectPath(ctx, x, y, w, h, h / 2);
  ctx.fillStyle = opts?.bg || "rgba(255,255,255,0.06)";
  ctx.fill();
  if (opts?.border) {
    ctx.lineWidth = 1.2;
    ctx.strokeStyle = opts.border;
    ctx.stroke();
  }
  ctx.fillStyle = opts?.color || "#F4F5F7";
  ctx.textBaseline = "middle";
  ctx.fillText(text, x + padX, y + h / 2 + 1);
  ctx.restore();
  return w;
}

function getDurationText(session: SessionSummary, hr?: WorkoutHrResponse | null): string | null {
  if (hr?.window?.durationSec && hr.window.durationSec > 0) {
    return `${Math.round(hr.window.durationSec / 60)} min`;
  }
  if (session.start_time && session.end_time) {
    const startMs = Date.parse(session.start_time.replace(" ", "T"));
    const endMs = Date.parse(session.end_time.replace(" ", "T"));
    if (Number.isFinite(startMs) && Number.isFinite(endMs) && endMs > startMs) {
      return `${Math.round((endMs - startMs) / 60_000)} min`;
    }
  }
  return null;
}

function getMuscleFallbackChips(detail: any, session: SessionSummary, snapshots?: BodyMap3DSnapshotResult | null): string[] {
  const fromSnaps = [...(snapshots?.primaryLabels || []), ...(snapshots?.secondaryLabels || [])];
  if (fromSnaps.length > 0) return fromSnaps.slice(0, 6);
  const bodyLoad: string[] = (detail?.body_load || [])
    .map((b: any) => String(b?.body_part || "").trim())
    .filter(Boolean);
  if (bodyLoad.length > 0) return [...new Set(bodyLoad)].slice(0, 6);
  if (session.plan_part) {
    return String(session.plan_part)
      .split(/[,，、/·\s]+/)
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 5);
  }
  return [];
}

function drawBodySection(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  snapshots: BodyMap3DSnapshotResult | null | undefined,
  muscleMode: PosterMuscleMode,
  fallbackChips: string[],
) {
  drawCard(ctx, x, y, w, h, 26, "#121216", "rgba(255,255,255,0.09)");

  // Header row inside 3D card
  ctx.save();
  ctx.font = `700 24px ${FONT}`;
  ctx.fillStyle = "#F4F5F7";
  ctx.textBaseline = "middle";
  const title = muscleMode === "session" ? "3D 肌群刺激热力" : "3D 身体恢复状态 (7d)";
  ctx.fillText(title, x + 28, y + 36);

  // Legend
  ctx.font = `500 19px ${FONT}`;
  const legendItems =
    muscleMode === "session"
      ? [
          { color: "#FF5A5A", label: "主练" },
          { color: "#F5A623", label: "辅助" },
        ]
      : [
          { color: "#FF5A5A", label: "刚练" },
          { color: "#F5A623", label: "恢复中" },
          { color: "#CDFF57", label: "已恢复" },
        ];
  let lx = x + w - 28;
  for (let i = legendItems.length - 1; i >= 0; i--) {
    const item = legendItems[i];
    const tw = ctx.measureText(item.label).width;
    lx -= tw;
    ctx.fillStyle = "#A0A5B5";
    ctx.fillText(item.label, lx, y + 36);
    lx -= 18;
    ctx.beginPath();
    ctx.arc(lx, y + 35, 6, 0, Math.PI * 2);
    ctx.fillStyle = item.color;
    ctx.fill();
    lx -= 24;
  }

  if (snapshots) {
    const slotW = (w - 68) / 2;
    const slotH = h - 98;
    const drawSide = (imgCanvas: HTMLCanvasElement, sx: number, sy: number, badgeText: string) => {
      roundRectPath(ctx, sx, sy, slotW, slotH, 20);
      const grad = ctx.createRadialGradient(
        sx + slotW / 2,
        sy + slotH * 0.48,
        20,
        sx + slotW / 2,
        sy + slotH * 0.48,
        slotW * 0.65,
      );
      grad.addColorStop(0, "rgba(205, 255, 87, 0.08)");
      grad.addColorStop(1, "rgba(10, 10, 12, 0.72)");
      ctx.fillStyle = grad;
      ctx.fill();
      ctx.lineWidth = 1;
      ctx.strokeStyle = "rgba(255,255,255,0.06)";
      ctx.stroke();

      const scale = Math.min((slotW - 24) / imgCanvas.width, (slotH - 42) / imgCanvas.height);
      const dw = imgCanvas.width * scale;
      const dh = imgCanvas.height * scale;
      ctx.drawImage(imgCanvas, sx + (slotW - dw) / 2, sy + (slotH - 26 - dh) / 2 + 4, dw, dh);

      ctx.font = `600 18px ${FONT}`;
      ctx.fillStyle = "#7D8392";
      ctx.textAlign = "center";
      ctx.fillText(badgeText, sx + slotW / 2, sy + slotH - 18);
      ctx.textAlign = "left";
    };

    drawSide(snapshots.front, x + 24, y + 70, "正面 FRONT");
    drawSide(snapshots.back, x + 44 + slotW, y + 70, "背面 BACK");
  } else {
    ctx.font = `500 22px ${FONT}`;
    ctx.fillStyle = "#7D8392";
    ctx.fillText(
      fallbackChips.length > 0 ? `本场涉及肌群：${fallbackChips.join(" · ")}` : "暂无 3D 肌群渲染数据",
      x + 28,
      y + 110,
    );
  }
  ctx.restore();
}

function drawHrCurve(
  ctx: CanvasRenderingContext2D,
  hr: WorkoutHrResponse,
  x: number,
  y: number,
  w: number,
  h: number,
) {
  const points = hr.points || [];
  if (points.length === 0) return;

  roundRectPath(ctx, x, y, w, h, 16);
  ctx.fillStyle = "rgba(10, 10, 12, 0.65)";
  ctx.fill();
  ctx.lineWidth = 1;
  ctx.strokeStyle = "rgba(255,255,255,0.06)";
  ctx.stroke();

  const padL = 56;
  const padR = 22;
  const padT = 22;
  const padB = 34;
  const innerW = w - padL - padR;
  const innerH = h - padT - padB;

  let minV = Infinity;
  let maxV = -Infinity;
  for (const p of points) {
    minV = Math.min(minV, p.bpm, p.min ?? p.bpm);
    maxV = Math.max(maxV, p.bpm, p.max ?? p.bpm);
  }
  const yMin = Math.max(40, Math.floor((minV - 8) / 10) * 10);
  const yMax = Math.min(220, Math.ceil((maxV + 8) / 10) * 10);
  const ySpan = Math.max(20, yMax - yMin);
  const maxOffset = Math.max(1, points[points.length - 1].tOffsetSec, hr.window?.durationSec || 1);

  const xOf = (idx: number) =>
    points.length === 1 ? x + padL + innerW / 2 : x + padL + (points[idx].tOffsetSec / maxOffset) * innerW;
  const yOf = (val: number) => y + padT + innerH - ((val - yMin) / ySpan) * innerH;

  // Grid lines & Y ticks
  ctx.save();
  ctx.font = `600 18px ${FONT}`;
  ctx.textAlign = "right";
  ctx.textBaseline = "middle";
  for (const tick of [yMin, Math.round((yMin + yMax) / 2), yMax]) {
    const py = yOf(tick);
    ctx.setLineDash([5, 5]);
    ctx.strokeStyle = "rgba(255,255,255,0.08)";
    ctx.beginPath();
    ctx.moveTo(x + padL, py);
    ctx.lineTo(x + w - padR, py);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = "#7D8392";
    ctx.fillText(String(tick), x + padL - 10, py);
  }

  // Area fill
  const linePts = points.map((p, i) => ({ px: xOf(i), py: yOf(p.bpm) }));
  if (linePts.length > 1) {
    ctx.beginPath();
    ctx.moveTo(linePts[0].px, linePts[0].py);
    for (let i = 1; i < linePts.length; i++) ctx.lineTo(linePts[i].px, linePts[i].py);
    ctx.lineTo(linePts[linePts.length - 1].px, y + padT + innerH);
    ctx.lineTo(linePts[0].px, y + padT + innerH);
    ctx.closePath();
    const grad = ctx.createLinearGradient(0, y + padT, 0, y + padT + innerH);
    grad.addColorStop(0, "rgba(205, 255, 87, 0.30)");
    grad.addColorStop(1, "rgba(205, 255, 87, 0.02)");
    ctx.fillStyle = grad;
    ctx.fill();

    // Line stroke
    ctx.beginPath();
    ctx.moveTo(linePts[0].px, linePts[0].py);
    for (let i = 1; i < linePts.length; i++) ctx.lineTo(linePts[i].px, linePts[i].py);
    ctx.strokeStyle = "#CDFF57";
    ctx.lineWidth = 3.2;
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    ctx.stroke();
  } else {
    ctx.beginPath();
    ctx.arc(linePts[0].px, linePts[0].py, 5, 0, Math.PI * 2);
    ctx.fillStyle = "#CDFF57";
    ctx.fill();
  }

  // X-axis UTC+8 ticks
  ctx.font = `600 18px ${FONT}`;
  ctx.fillStyle = "#7D8392";
  ctx.textBaseline = "bottom";
  ctx.textAlign = "left";
  ctx.fillText(formatBjtClock(hr.window?.start || points[0].ts), x + padL, y + h - 8);
  if (points.length >= 3) {
    ctx.textAlign = "center";
    ctx.fillText(formatBjtClock(points[Math.floor(points.length / 2)].ts), x + padL + innerW / 2, y + h - 8);
  }
  ctx.textAlign = "right";
  ctx.fillText(formatBjtClock(hr.window?.end || points[points.length - 1].ts), x + w - padR, y + h - 8);
  ctx.restore();
}

export function generateWorkoutPosterDataUrl(input: WorkoutPosterInput): string {
  const { session, detail, hr, snapshots, muscleMode, template, showWeight } = input;
  const W = 1080;
  const PAD = 56;
  const CW = W - PAD * 2;

  const isMinimal = template === "minimal";
  const hasDetail = Boolean(session.has_detail);
  const { exercises, totalWorkingSets, totalReps, totalVolumeKg } = extractPosterExercises(detail);
  const topExercises = exercises.slice(0, 6);
  const hasHr = Boolean(hr?.available && hr.summary && hr.summary.sampleCount > 0);
  const fallbackChips = getMuscleFallbackChips(detail, session, snapshots);

  const typeLabel = session.training_type_label || "训练";
  const title = (
    hasDetail
      ? session.plan_title || session.class_name || `${session.plan_part || "综合"}训练`
      : session.class_name || session.plan_title || typeLabel
  ).trim();
  const durationText = getDurationText(session, hr);
  const timeRangeText = hr?.window
    ? `${formatBjtClock(hr.window.start)} – ${formatBjtClock(hr.window.end)}`
    : session.start_time
      ? `${formatBjtClock(session.start_time)}${session.end_time ? ` – ${formatBjtClock(session.end_time)}` : ""}`
      : "";

  // Compute exact height dynamically
  let totalH = PAD;
  totalH += isMinimal ? 140 : 158; // Header
  totalH += isMinimal ? 510 : 490; // 3D Front+Back stage
  totalH += 24;

  if (!isMinimal && (hasDetail || hasHr)) {
    totalH += 132; // KPI strip
    totalH += 24;
  }

  if (hasHr) {
    totalH += isMinimal ? 260 : 374; // HR section
    totalH += 24;
  }

  if (isMinimal) {
    const chipRows = Math.max(1, Math.ceil(Math.max(topExercises.length, fallbackChips.length) / 3));
    totalH += 108 + chipRows * 52; // Minimal tags card
    totalH += 24;
  } else if (hasDetail && topExercises.length > 0) {
    totalH += 96 + topExercises.length * 64 + 16; // Exercises list card
    totalH += 24;
  } else if (fallbackChips.length > 0) {
    totalH += 140; // Group class target muscles card
    totalH += 24;
  }

  totalH += 72; // Footer

  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = Math.ceil(totalH);
  const ctx = canvas.getContext("2d")!;

  // Background + subtle ambient top glow
  ctx.fillStyle = "#0A0A0C";
  ctx.fillRect(0, 0, W, canvas.height);
  const glow = ctx.createRadialGradient(W * 0.5, 0, 20, W * 0.5, 80, W * 0.72);
  glow.addColorStop(0, "rgba(205, 255, 87, 0.14)");
  glow.addColorStop(1, "rgba(10, 10, 12, 0)");
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, W, 520);

  let cy = PAD;

  // 1. Header
  const badgeW = drawPill(ctx, PAD, cy, typeLabel, {
    bg: "rgba(205, 255, 87, 0.14)",
    color: "#CDFF57",
    border: "rgba(205, 255, 87, 0.34)",
    font: `700 21px ${FONT}`,
    padX: 18,
    h: 38,
  });

  ctx.font = `600 22px ${FONT}`;
  ctx.fillStyle = "#A0A5B5";
  ctx.textBaseline = "middle";
  const metaRight = [session.date, timeRangeText, durationText].filter(Boolean).join(" · ");
  ctx.fillText(metaRight, PAD + badgeW + 16, cy + 19);

  cy += 58;
  ctx.font = `800 ${isMinimal ? 44 : 42}px ${FONT}`;
  ctx.fillStyle = "#F4F5F7";
  ctx.textBaseline = "top";
  ctx.fillText(truncateText(ctx, title, CW), PAD, cy);
  cy += isMinimal ? 82 : 100;

  // 2. 3D Dual View Card
  const bodyH = isMinimal ? 486 : 468;
  drawBodySection(ctx, PAD, cy, CW, bodyH, snapshots, muscleMode, fallbackChips);
  cy += bodyH + 24;

  // 3. Detailed Summary KPIs
  if (!isMinimal && (hasDetail || hasHr)) {
    const kpiItems = hasDetail
      ? [
          { label: "有效正式组", val: `${totalWorkingSets}`, unit: "组", accent: true },
          { label: "动作 / 次数", val: `${exercises.length} · ${totalReps}`, unit: "次" },
          showWeight
            ? { label: "总训练容量", val: `${(totalVolumeKg / 1000).toFixed(2)}`, unit: "吨" }
            : { label: "主要肌群", val: `${fallbackChips.slice(0, 2).join(" · ") || session.plan_part || "综合"}`, unit: "" },
        ]
      : [
          { label: "平均心率", val: `${Math.round(hr?.summary?.avgBpm ?? 0)}`, unit: "bpm", accent: true },
          { label: "峰值心率", val: `${Math.round(hr?.summary?.maxBpm ?? 0)}`, unit: "bpm" },
          {
            label: "采样覆盖率",
            val: `${Math.round((hr?.summary?.coverageRatio ?? 0) * 100)}`,
            unit: "%",
          },
        ];

    const colW = (CW - 24) / 3;
    kpiItems.forEach((item, idx) => {
      const kx = PAD + idx * (colW + 12);
      drawCard(ctx, kx, cy, colW, 118, 20, "#121216", "rgba(255,255,255,0.08)");
      ctx.font = `600 20px ${FONT}`;
      ctx.fillStyle = "#7D8392";
      ctx.textBaseline = "top";
      ctx.fillText(item.label, kx + 22, cy + 20);

      ctx.font = `800 36px ${FONT}`;
      ctx.fillStyle = item.accent ? "#CDFF57" : "#F4F5F7";
      const valStr = truncateText(ctx, item.val, colW - 84);
      ctx.fillText(valStr, kx + 22, cy + 56);
      if (item.unit) {
        const vw = ctx.measureText(valStr).width;
        ctx.font = `600 20px ${FONT}`;
        ctx.fillStyle = "#A0A5B5";
        ctx.fillText(item.unit, kx + 28 + vw, cy + 68);
      }
    });
    cy += 132 + 24;
  }

  // 4. Workout HR Card
  if (hasHr && hr && hr.summary) {
    const hrH = isMinimal ? 260 : 374;
    drawCard(ctx, PAD, cy, CW, hrH, 24, "#121216", "rgba(255,255,255,0.08)");

    ctx.font = `700 24px ${FONT}`;
    ctx.fillStyle = "#F4F5F7";
    ctx.textBaseline = "middle";
    ctx.fillText("训练心率 · Fitbit Air", PAD + 28, cy + 36);

    const matchedCal = hr.matchedExercises?.reduce((s, e) => s + (e.caloriesKcal ?? 0), 0) ?? 0;
    const hasCal = Boolean(hr.matchedExercises?.some((e) => e.caloriesKcal != null));
    const hrStats = [
      `均 ${hr.summary.avgBpm != null ? Math.round(hr.summary.avgBpm) : "-"} bpm`,
      `峰 ${hr.summary.maxBpm != null ? Math.round(hr.summary.maxBpm) : "-"} bpm`,
      ...(hasCal ? [`${Math.round(matchedCal)} kcal`] : []),
    ].join("  ·  ");

    ctx.font = `700 22px ${FONT}`;
    ctx.fillStyle = "#CDFF57";
    ctx.textAlign = "right";
    ctx.fillText(hrStats, PAD + CW - 28, cy + 36);
    ctx.textAlign = "left";

    drawHrCurve(ctx, hr, PAD + 24, cy + 68, CW - 48, isMinimal ? 168 : 196);

    if (!isMinimal && hr.zones && hr.zones.length > 0) {
      const barX = PAD + 28;
      const barY = cy + 282;
      const barW = CW - 56;
      const barH = 14;
      const totalZoneSec = hr.zones.reduce((s, z) => s + z.seconds, 0);

      ctx.save();
      roundRectPath(ctx, barX, barY, barW, barH, 7);
      ctx.clip();
      let sx = barX;
      for (const z of hr.zones) {
        const pct = totalZoneSec > 0 ? z.seconds / totalZoneSec : z.pct / 100;
        const segW = pct * barW;
        if (segW > 0) {
          ctx.fillStyle = ZONE_COLORS[z.zone] || "#CDFF57";
          ctx.fillRect(sx, barY, Math.max(segW, 2), barH);
          sx += segW;
        }
      }
      ctx.restore();

      // Zone compact labels
      ctx.font = `600 18px ${FONT}`;
      ctx.textBaseline = "top";
      const zColW = barW / hr.zones.length;
      hr.zones.forEach((z, idx) => {
        const zx = barX + idx * zColW;
        ctx.fillStyle = ZONE_COLORS[z.zone] || "#A0A5B5";
        ctx.fillText(`${z.zone} ${z.label}`, zx, barY + 26);
        ctx.fillStyle = "#A0A5B5";
        ctx.fillText(`${Math.round(z.seconds / 60)}m · ${Math.round(z.pct)}%`, zx, barY + 50);
      });
    }
    cy += hrH + 24;
  }

  // 5. Main Exercises / Muscle Tags Card
  if (isMinimal) {
    const names =
      topExercises.length > 0
        ? topExercises.map((e) => `${e.name} · ${e.workingSets}组`)
        : fallbackChips;
    const rows = Math.max(1, Math.ceil(names.length / 3));
    const cardH = 108 + rows * 52;
    drawCard(ctx, PAD, cy, CW, cardH, 24, "#121216", "rgba(255,255,255,0.08)");

    ctx.font = `700 24px ${FONT}`;
    ctx.fillStyle = "#F4F5F7";
    ctx.textBaseline = "middle";
    ctx.fillText(topExercises.length > 0 ? "本场主要动作" : "本场训练部位", PAD + 28, cy + 36);

    if (hasDetail && totalWorkingSets > 0) {
      ctx.font = `700 22px ${FONT}`;
      ctx.fillStyle = "#CDFF57";
      ctx.textAlign = "right";
      ctx.fillText(`${totalWorkingSets} 有效组 · ${totalReps} 次`, PAD + CW - 28, cy + 36);
      ctx.textAlign = "left";
    }

    let px = PAD + 28;
    let py = cy + 72;
    for (const label of names) {
      ctx.font = `600 20px ${FONT}`;
      const estW = Math.ceil(ctx.measureText(label).width + 32);
      if (px + estW > PAD + CW - 28) {
        px = PAD + 28;
        py += 50;
      }
      const drawnW = drawPill(ctx, px, py, label, {
        bg: "rgba(255,255,255,0.05)",
        color: "#E5E7EB",
        border: "rgba(255,255,255,0.09)",
        font: `600 20px ${FONT}`,
        padX: 16,
        h: 40,
      });
      px += drawnW + 10;
    }
    cy += cardH + 24;
  } else if (hasDetail && topExercises.length > 0) {
    const cardH = 96 + topExercises.length * 64 + 16;
    drawCard(ctx, PAD, cy, CW, cardH, 24, "#121216", "rgba(255,255,255,0.08)");

    ctx.font = `700 24px ${FONT}`;
    ctx.fillStyle = "#F4F5F7";
    ctx.textBaseline = "middle";
    ctx.fillText("主要训练动作", PAD + 28, cy + 38);

    ctx.font = `500 20px ${FONT}`;
    ctx.fillStyle = "#7D8392";
    ctx.textAlign = "right";
    ctx.fillText(
      exercises.length > topExercises.length ? `精选前 ${topExercises.length} / ${exercises.length} 项` : `共 ${exercises.length} 项`,
      PAD + CW - 28,
      cy + 38,
    );
    ctx.textAlign = "left";

    topExercises.forEach((ex, idx) => {
      const ry = cy + 80 + idx * 64;
      if (idx > 0) {
        ctx.strokeStyle = "rgba(255,255,255,0.05)";
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(PAD + 28, ry);
        ctx.lineTo(PAD + CW - 28, ry);
        ctx.stroke();
      }
      ctx.font = `600 23px ${FONT}`;
      ctx.fillStyle = "#F4F5F7";
      ctx.textBaseline = "middle";
      ctx.fillText(truncateText(ctx, ex.name, CW - 320), PAD + 28, ry + 32);

      const statText =
        showWeight && ex.maxWeightKg != null
          ? `${ex.workingSets} 组 · 最高 ${ex.maxWeightKg} kg`
          : `${ex.workingSets} 组 · ${ex.totalReps} 次`;
      ctx.font = `700 21px ${FONT}`;
      ctx.fillStyle = showWeight && ex.maxWeightKg != null ? "#CDFF57" : "#A0A5B5";
      ctx.textAlign = "right";
      ctx.fillText(statText, PAD + CW - 28, ry + 32);
      ctx.textAlign = "left";
    });
    cy += cardH + 24;
  } else if (fallbackChips.length > 0) {
    drawCard(ctx, PAD, cy, CW, 128, 24, "#121216", "rgba(255,255,255,0.08)");
    ctx.font = `700 24px ${FONT}`;
    ctx.fillStyle = "#F4F5F7";
    ctx.textBaseline = "middle";
    ctx.fillText("本场训练肌群", PAD + 28, cy + 36);
    let px = PAD + 28;
    for (const label of fallbackChips) {
      const drawnW = drawPill(ctx, px, cy + 64, label, {
        bg: "rgba(255,90,90,0.14)",
        color: "#FCA5A5",
        border: "rgba(255,90,90,0.3)",
        font: `600 20px ${FONT}`,
        padX: 16,
        h: 38,
      });
      px += drawnW + 10;
    }
    cy += 128 + 24;
  }

  // 6. Minimal Footer
  ctx.font = `800 21px ${FONT}`;
  ctx.fillStyle = "#CDFF57";
  ctx.textBaseline = "middle";
  ctx.fillText(`GYM LOG · ${session.date}`, PAD, cy + 16);

  ctx.font = `600 18px ${FONT}`;
  ctx.fillStyle = "#7D8392";
  ctx.textAlign = "right";
  ctx.fillText("WORKOUT RECAP", PAD + CW, cy + 16);
  ctx.textAlign = "left";

  return canvas.toDataURL("image/png");
}
