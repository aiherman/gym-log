import { useEffect, useRef, useState } from "react";
import { api, getAsUser } from "../api";
import { cachedApi, invalidateCache } from "../cache";
import {
  generateWorkoutPosterDataUrl,
  type PosterMuscleMode,
  type PosterTemplate,
} from "../lib/workout-poster";
import type { SessionSummary } from "../types";
import type { BodyMap3DSnapshotResult, Muscle3DStat } from "./BodyMap3D";
import { Icon } from "./Icon";
import type { WorkoutHrResponse } from "./WorkoutHrCard";

export function WorkoutShareDialog({
  session,
  detail: initialDetail,
  onClose,
  onDone,
}: {
  session: SessionSummary;
  detail: any;
  onClose: () => void;
  onDone: (id: number) => void;
}) {
  const [tab, setTab] = useState<"poster" | "square">("poster");

  // ---------- 海报状态 ----------
  const [template, setTemplate] = useState<PosterTemplate>("detailed");
  const [muscleMode, setMuscleMode] = useState<PosterMuscleMode>("session");
  const [showWeight, setShowWeight] = useState<boolean>(true);
  const [resolvedDetail, setResolvedDetail] = useState<any>(initialDetail);
  const [hrData, setHrData] = useState<WorkoutHrResponse | null>(null);
  const [recoveryMuscles, setRecoveryMuscles] = useState<Record<string, Muscle3DStat> | null>(null);
  const [dataReady, setDataReady] = useState(false);
  const [rendering, setRendering] = useState(true);
  const [posterUrl, setPosterUrl] = useState<string | null>(null);
  const [posterErr, setPosterErr] = useState<string | null>(null);
  const [canSystemShare, setCanSystemShare] = useState(false);
  const snapshotCacheRef = useRef<Record<string, BodyMap3DSnapshotResult | null>>({});

  // ---------- 分享到广场状态 ----------
  const defaultTitle = session.plan_title || session.class_name || "";
  const [title, setTitle] = useState(defaultTitle.slice(0, 100));
  const [desc, setDesc] = useState("");
  const [posting, setPosting] = useState(false);
  const [squareErr, setSquareErr] = useState<string | null>(null);

  const isPT = session.training_type_label === "私教";
  const isSelf = session.training_type_label === "自训";
  const label = isPT ? "私教课" : isSelf ? "自训记录" : "团课";
  const canCopy = isPT || isSelf;

  useEffect(() => {
    if (initialDetail) setResolvedDetail(initialDetail);
  }, [initialDetail]);

  // 加载本场详情（含团课 muscles_3d）与训练心率
  useEffect(() => {
    let cancelled = false;
    setDataReady(false);

    const detailPromise = initialDetail
      ? Promise.resolve(initialDetail)
      : cachedApi<any>(`/api/sessions/${session.training_id}`, { ttlMs: 300_000 }).catch(() => null);

    const hrPromise = getAsUser()
      ? Promise.resolve(null)
      : cachedApi<WorkoutHrResponse>(`/api/sessions/${session.training_id}/heart-rate?resolution=15s`, {
          ttlMs: 300_000,
          shouldCache: (r) => Boolean(r?.available && (r.summary?.sampleCount ?? 0) > 0),
        }).catch(() => null);

    Promise.all([detailPromise, hrPromise]).then(([det, hr]) => {
      if (cancelled) return;
      if (det) setResolvedDetail(det);
      setHrData(hr && hr.available ? hr : null);
      setDataReady(true);
    });

    return () => {
      cancelled = true;
    };
  }, [session.training_id, initialDetail]);

  // 切换到“全身7天恢复”时按需懒加载全局 3D 肌群恢复状态
  useEffect(() => {
    if (muscleMode !== "recovery" || recoveryMuscles) return;
    let cancelled = false;
    cachedApi<any>("/api/cc/overview", { ttlMs: 60_000 })
      .then((overview) => {
        if (!cancelled) {
          setRecoveryMuscles(overview?.muscles_3d?.muscles || {});
        }
      })
      .catch(() => {
        if (!cancelled) setRecoveryMuscles({});
      });
    return () => {
      cancelled = true;
    };
  }, [muscleMode, recoveryMuscles]);

  // 渲染 3D 正反双视角截图 + 合成分享图 PNG
  useEffect(() => {
    if (tab !== "poster" || !dataReady) return;
    if (muscleMode === "recovery" && recoveryMuscles === null) {
      setRendering(true);
      return;
    }

    let cancelled = false;
    setRendering(true);
    setPosterErr(null);

    const run = async () => {
      const musclesMap: Record<string, Muscle3DStat> =
        muscleMode === "recovery"
          ? recoveryMuscles || {}
          : (resolvedDetail?.muscles_3d as Record<string, Muscle3DStat> | undefined) || {};

      const cacheKey = `${session.training_id}:${muscleMode}:${muscleMode === "recovery" ? "cc" : Object.keys(musclesMap).length}`;
      let snapshots = snapshotCacheRef.current[cacheKey];
      if (snapshots === undefined) {
        try {
          const { renderBodyMap3DSnapshots } = await import("./BodyMap3D");
          snapshots = await renderBodyMap3DSnapshots({
            muscles: musclesMap,
            mode: muscleMode,
            width: 420,
            height: 680,
          });
        } catch {
          snapshots = null;
        }
        if (cancelled) return;
        snapshotCacheRef.current[cacheKey] = snapshots;
      }

      const dataUrl = generateWorkoutPosterDataUrl({
        session,
        detail: resolvedDetail,
        hr: hrData,
        snapshots,
        muscleMode,
        template,
        showWeight,
      });

      if (!cancelled) {
        setPosterUrl(dataUrl);
        setRendering(false);
      }
    };

    run().catch((err) => {
      if (!cancelled) {
        setPosterErr(err instanceof Error ? err.message : "图片生成失败");
        setRendering(false);
      }
    });

    return () => {
      cancelled = true;
    };
  }, [tab, dataReady, resolvedDetail, hrData, recoveryMuscles, muscleMode, template, showWeight, session]);

  useEffect(() => {
    if (!posterUrl || typeof navigator === "undefined" || typeof navigator.share !== "function") {
      setCanSystemShare(false);
      return;
    }
    setCanSystemShare(typeof navigator.canShare === "function");
  }, [posterUrl]);

  const handleSystemShare = async () => {
    if (!posterUrl || typeof navigator === "undefined" || !navigator.share) return;
    try {
      const blob = await fetch(posterUrl).then((r) => r.blob());
      const file = new File([blob], `gym-log-${session.date}.png`, { type: "image/png" });
      if (navigator.canShare && !navigator.canShare({ files: [file] })) {
        return;
      }
      await navigator.share({
        title: `GYM LOG · ${session.date}`,
        files: [file],
      });
    } catch {
      // 用户取消系统分享无需报错
    }
  };

  const submitSquare = async () => {
    if (!title.trim()) {
      setSquareErr("标题不能为空");
      return;
    }
    setPosting(true);
    setSquareErr(null);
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
      setSquareErr(e?.data?.message || e?.data?.error || e?.message || "发布失败");
    } finally {
      setPosting(false);
    }
  };

  return (
    <div className="share-mask" onClick={onClose}>
      <div className="share-dialog gh-share-dialog" onClick={(e) => e.stopPropagation()}>
        <div className="share-head">
          <b>分享这节{label}</b>
          <button type="button" className="share-close" onClick={onClose}>
            ×
          </button>
        </div>

        <div className="gh-share-tabs" role="tablist" aria-label="分享方式">
          <button
            type="button"
            role="tab"
            aria-selected={tab === "poster"}
            className={`gh-share-tab ${tab === "poster" ? "is-active" : ""}`}
            onClick={() => setTab("poster")}
          >
            生成分享图
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "square"}
            className={`gh-share-tab ${tab === "square" ? "is-active" : ""}`}
            onClick={() => setTab("square")}
          >
            发布到广场
          </button>
        </div>

        {tab === "poster" ? (
          <div>
            <div className="gh-poster-controls">
              <div className="gh-seg" role="group" aria-label="海报模板">
                <button
                  type="button"
                  className={`gh-seg-btn ${template === "detailed" ? "is-active" : ""}`}
                  onClick={() => setTemplate("detailed")}
                >
                  精致竖版长图
                </button>
                <button
                  type="button"
                  className={`gh-seg-btn ${template === "minimal" ? "is-active" : ""}`}
                  onClick={() => setTemplate("minimal")}
                >
                  极简高颜值卡片
                </button>
              </div>

              <div className="gh-seg" role="group" aria-label="3D 肌肉模式">
                <button
                  type="button"
                  className={`gh-seg-btn ${muscleMode === "session" ? "is-active" : ""}`}
                  onClick={() => setMuscleMode("session")}
                >
                  本场命中肌群
                </button>
                <button
                  type="button"
                  className={`gh-seg-btn ${muscleMode === "recovery" ? "is-active" : ""}`}
                  onClick={() => setMuscleMode("recovery")}
                >
                  全身7天恢复
                </button>
              </div>

              {template === "detailed" && Boolean(session.has_detail) && (
                <button
                  type="button"
                  className={`exp-joint-chip ${showWeight ? "ok-on" : ""}`}
                  onClick={() => setShowWeight((v) => !v)}
                >
                  {showWeight ? "显示重量" : "隐藏重量"}
                </button>
              )}
            </div>

            <div className="gh-poster-preview">
              {posterErr ? (
                <div className="err">{posterErr}</div>
              ) : posterUrl && !rendering ? (
                <img src={posterUrl} alt="训练分享海报" className="gh-poster-img" />
              ) : (
                <div style={{ fontSize: 13, color: "var(--text-3)", padding: "36px 0" }}>
                  正在渲染 3D 肌肉与训练海报…
                </div>
              )}
            </div>

            {posterUrl && !rendering && (
              <>
                <div className="gh-poster-tip">📱 手机长按上方图片即可保存到相册</div>
                <div className="gh-poster-actions">
                  <a
                    href={posterUrl}
                    download={`gym-log-${session.date}-${session.training_id}.png`}
                    className="btn-p"
                  >
                    下载高清图片
                  </a>
                  {canSystemShare && (
                    <button type="button" className="btn-g" onClick={handleSystemShare}>
                      系统分享
                    </button>
                  )}
                </div>
              </>
            )}
          </div>
        ) : (
          <div>
            <div style={{ fontSize: 12, color: "var(--text-3)", marginBottom: 14, lineHeight: 1.6 }}>
              {canCopy
                ? "分享后，广场里的其他用户可以把这节课的动作抄进自己的计划下次练。"
                : "团课无动作详情，分享出去主要用于推荐 — 别人能看到店、教练、次数。"}
            </div>

            <label style={{ display: "block", marginBottom: 10 }}>
              <div style={{ fontSize: 11, color: "var(--text-3)", marginBottom: 6, letterSpacing: ".08em" }}>
                标题
              </div>
              <input
                className="auth-input"
                value={title}
                onChange={(e) => setTitle(e.target.value.slice(0, 100))}
                maxLength={100}
              />
            </label>
            <label style={{ display: "block", marginBottom: 12 }}>
              <div style={{ fontSize: 11, color: "var(--text-3)", marginBottom: 6, letterSpacing: ".08em" }}>
                推荐语（选填 · 最多 200 字）
              </div>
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

            {squareErr && (
              <div className="err" style={{ marginBottom: 10 }}>
                {squareErr}
              </div>
            )}

            <button className="btn-p" style={{ height: 44, fontSize: 14 }} onClick={submitSquare} disabled={posting}>
              <Icon name="share" size={16} />
              {posting ? "发布中…" : "发布到广场"}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
