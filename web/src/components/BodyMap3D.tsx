import { useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { DRACOLoader } from "three/examples/jsm/loaders/DRACOLoader.js";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";

export type BodyMap3DMode = "recovery" | "volume" | "untrained";

export interface Muscle3DStat {
  volume_7d: number;
  days_since: number;
  last_date: string | null;
  recent_exercises: string[];
}

export interface BodyMap3DProps {
  muscles: Record<string, Muscle3DStat>;
  onTrainPart?: (part: string) => void;
  onFallback2D?: () => void;
}

interface ContractMuscle {
  group: string;
  label_zh: string;
  priority: string;
  display_mode: "normal" | "professional";
  coverage: "exact" | "partial" | "missing";
  model_targets: string[];
  highlightable?: boolean;
  pickable?: boolean;
  note?: string;
}

interface BodyModelContract {
  groups: Record<string, { label_zh: string; muscle_ids: string[] }>;
  muscles: Record<string, ContractMuscle>;
}

type MeshBinding = {
  muscleId: string;
  coverage: "exact" | "partial" | "missing";
  displayMode: "normal" | "professional";
  pickable: boolean;
};

type CameraPreset = "front" | "back" | "left" | "right";

const MODEL_URL = "/models/bodyparts3d/bodyparts3d-fitness-taxonomy-draco.glb";
const CONTRACT_URL = "/models/bodyparts3d/body-model-contract.json";

const GROUP_TO_AI_PART: Record<string, string> = {
  chest: "胸",
  shoulders: "肩",
  scapular: "背",
  back: "背",
  upper_arm_anterior: "手臂",
  upper_arm_posterior: "手臂",
  forearm: "手臂",
  core: "腹核心",
  hip: "腹核心",
  glutes: "臀",
  quadriceps: "腿",
  adductors: "腿",
  hamstrings: "腿",
  lower_leg_posterior: "腿",
  lower_leg_anterior: "腿",
  lower_leg_lateral: "腿",
  lower_leg_deep: "腿",
  neck: "肩",
};

const MODE_META: Record<BodyMap3DMode, { label: string; hint: string }> = {
  recovery: {
    label: "恢复状态",
    hint: "红/橙=刚练过恢复中 · 绿=已恢复可练 · 灰=7天以上未练",
  },
  volume: {
    label: "近 7 天负荷",
    hint: "从深绿→荧光绿→橙红代表近 7 天单块肌群刺激负荷递增",
  },
  untrained: {
    label: "久未练提醒",
    hint: "橙色高亮 7 天以上未训练的肌群（越亮说明空窗越久）",
  },
};

const PRESET_OFFSETS: Record<CameraPreset, THREE.Vector3> = {
  front: new THREE.Vector3(0, 0.13, 6.4),
  back: new THREE.Vector3(0, 0.13, -6.4),
  left: new THREE.Vector3(-6.4, 0.13, 0),
  right: new THREE.Vector3(6.4, 0.13, 0),
};

function canUseWebGL(): boolean {
  if (typeof window === "undefined" || typeof window.WebGLRenderingContext === "undefined") {
    return false;
  }
  try {
    const canvas = document.createElement("canvas");
    return Boolean(canvas.getContext("webgl") ?? canvas.getContext("experimental-webgl"));
  } catch {
    return false;
  }
}

function normalizeModelId(value: string): string {
  return value.replace(/[^a-zA-Z0-9]/g, "").toLowerCase();
}

function recoveryStatusText(days: number): string {
  if (days <= 0) return "今日刚练 · 恢复中";
  if (days === 1) return "1 天前 · 恢复中";
  if (days <= 3) return `${days} 天前 · 恢复期`;
  if (days <= 6) return `${days} 天前 · 已恢复可练`;
  if (days >= 999) return "暂无训练记录";
  return `${days} 天前 · 久未练`;
}

function computeMuscleColor(
  mode: BodyMap3DMode,
  stat: Muscle3DStat | undefined,
  maxVolume: number,
  out: THREE.Color,
): { opacity: number } {
  const days = stat?.days_since ?? 999;
  const vol = stat?.volume_7d ?? 0;

  if (mode === "recovery") {
    if (days <= 1) {
      out.setHex(0xff5a5a);
      return { opacity: 0.92 };
    }
    if (days <= 3) {
      out.setHex(0xf5a623);
      return { opacity: 0.85 };
    }
    if (days <= 6) {
      out.setHex(0xcdff57);
      return { opacity: 0.84 };
    }
    out.setHex(0x4b5563);
    return { opacity: 0.62 };
  }

  if (mode === "volume") {
    if (vol <= 0) {
      out.setHex(0x3a404c);
      return { opacity: 0.56 };
    }
    const ratio = Math.min(1, vol / Math.max(maxVolume, 1));
    if (ratio < 0.5) {
      out.setHex(0x6ba82c).lerp(new THREE.Color(0xcdff57), ratio * 2);
    } else {
      out.setHex(0xcdff57).lerp(new THREE.Color(0xff8c00), (ratio - 0.5) * 2);
    }
    return { opacity: 0.74 + ratio * 0.24 };
  }

  // untrained mode
  if (days >= 7) {
    out.setHex(0xff8c00);
    return { opacity: days >= 14 ? 0.94 : 0.78 };
  }
  out.setHex(0x374151);
  return { opacity: 0.52 };
}

export function BodyMap3D({ muscles, onTrainPart, onFallback2D }: BodyMap3DProps) {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const [webglOk] = useState(canUseWebGL);
  const [mode, setMode] = useState<BodyMap3DMode>("recovery");
  const [contract, setContract] = useState<BodyModelContract | null>(null);
  const [loadState, setLoadState] = useState<"loading" | "ready" | "error">(
    webglOk ? "loading" : "error",
  );
  const [errorMsg, setErrorMsg] = useState<string | null>(
    webglOk ? null : "当前浏览器环境不支持 WebGL 3D 渲染",
  );
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [autoRotate, setAutoRotate] = useState(true);
  const [showDeep, setShowDeep] = useState(false);

  const modelRef = useRef<THREE.Object3D | null>(null);
  const controlsRef = useRef<OrbitControls | null>(null);
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const cameraAnimRef = useRef<{
    fromOffset: THREE.Vector3;
    toOffset: THREE.Vector3;
    startTime: number;
    duration: number;
  } | null>(null);
  const autoRotateRef = useRef(autoRotate);
  autoRotateRef.current = autoRotate;

  const maxVolume = useMemo(() => {
    let max = 1;
    for (const s of Object.values(muscles)) {
      if (s.volume_7d > max) max = s.volume_7d;
    }
    return max;
  }, [muscles]);

  // 初始化 Three.js 场景并加载 Contract + Draco GLB 模型
  useEffect(() => {
    if (!webglOk) return;
    const container = mountRef.current;
    if (!container) return;

    let cancelled = false;
    let rafId = 0;

    const width = Math.max(container.clientWidth, 280);
    const height = Math.max(container.clientHeight, 360);

    const renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: true,
      powerPreference: "high-performance",
    });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
    renderer.setSize(width, height);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    container.innerHTML = "";
    container.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(34, width / height, 0.1, 100);
    camera.position.set(0, 0.18, 6.4);
    cameraRef.current = camera;

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.enablePan = false;
    controls.minDistance = 3.0;
    controls.maxDistance = 8.8;
    controls.target.set(0, 0.05, 0);
    controls.autoRotate = autoRotateRef.current;
    controls.autoRotateSpeed = 1.1;
    controlsRef.current = controls;

    // 灯光布置
    scene.add(new THREE.HemisphereLight(0xf4f4f5, 0x161820, 1.05));
    const keyLight = new THREE.DirectionalLight(0xffffff, 1.25);
    keyLight.position.set(3, 5, 4);
    scene.add(keyLight);
    const rimLight = new THREE.DirectionalLight(0xcdff57, 0.45);
    rimLight.position.set(-3, 2, -4);
    scene.add(rimLight);
    const fillLight = new THREE.DirectionalLight(0xa5b4fc, 0.35);
    fillLight.position.set(-3, -1, 3);
    scene.add(fillLight);

    const dracoLoader = new DRACOLoader();
    dracoLoader.setDecoderPath("/draco/");
    const gltfLoader = new GLTFLoader();
    gltfLoader.setDRACOLoader(dracoLoader);

    const raycaster = new THREE.Raycaster();
    const pointerNdc = new THREE.Vector2();
    const pickableMeshes: THREE.Mesh[] = [];
    let downPos = { x: 0, y: 0 };

    const getHitMuscleId = (clientX: number, clientY: number): string | null => {
      if (pickableMeshes.length === 0) return null;
      const rect = renderer.domElement.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return null;
      pointerNdc.x = ((clientX - rect.left) / rect.width) * 2 - 1;
      pointerNdc.y = -((clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(pointerNdc, camera);
      const hits = raycaster.intersectObjects(pickableMeshes, false);
      for (const hit of hits) {
        const obj = hit.object;
        if (obj.visible && obj.userData.taxonomyMuscleId && obj.userData.pickable) {
          return obj.userData.taxonomyMuscleId as string;
        }
      }
      return null;
    };

    const onControlsStart = () => {
      cameraAnimRef.current = null;
      setAutoRotate(false);
    };
    controls.addEventListener("start", onControlsStart);

    const onPointerDown = (e: PointerEvent) => {
      downPos = { x: e.clientX, y: e.clientY };
      setAutoRotate(false);
      cameraAnimRef.current = null;
    };

    const onPointerMove = (e: PointerEvent) => {
      if (e.pointerType !== "mouse") return;
      const hitId = getHitMuscleId(e.clientX, e.clientY);
      setHoveredId((prev) => (prev === hitId ? prev : hitId));
      renderer.domElement.style.cursor = hitId ? "pointer" : "grab";
    };

    const onPointerLeave = () => {
      setHoveredId(null);
      renderer.domElement.style.cursor = "";
    };

    const onPointerUp = (e: PointerEvent) => {
      const dist = Math.hypot(e.clientX - downPos.x, e.clientY - downPos.y);
      if (dist >= 6) return;
      const hitId = getHitMuscleId(e.clientX, e.clientY);
      setSelectedId((prev) => (hitId ? (prev === hitId ? null : hitId) : null));
    };

    renderer.domElement.addEventListener("pointerdown", onPointerDown);
    renderer.domElement.addEventListener("pointermove", onPointerMove);
    renderer.domElement.addEventListener("pointerleave", onPointerLeave);
    renderer.domElement.addEventListener("pointerup", onPointerUp);

    const ro = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) return;
      const w = Math.max(entry.contentRect.width, 200);
      const h = Math.max(entry.contentRect.height, 260);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
    });
    ro.observe(container);

    const tick = () => {
      if (cancelled) return;
      const anim = cameraAnimRef.current;
      if (anim) {
        const t = Math.min(1, (performance.now() - anim.startTime) / anim.duration);
        const eased = t * t * (3 - 2 * t);
        const curOffset = new THREE.Vector3().lerpVectors(anim.fromOffset, anim.toOffset, eased);
        camera.position.copy(controls.target).add(curOffset);
        if (t >= 1) cameraAnimRef.current = null;
      }
      controls.autoRotate = autoRotateRef.current && !anim;
      controls.update();
      renderer.render(scene, camera);
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);

    // 并发加载 Contract 与 GLB
    Promise.all([
      fetch(CONTRACT_URL).then((res) => {
        if (!res.ok) throw new Error(`Contract HTTP ${res.status}`);
        return res.json() as Promise<BodyModelContract>;
      }),
      new Promise<THREE.Group>((resolve, reject) => {
        gltfLoader.load(
          MODEL_URL,
          (gltf) => resolve(gltf.scene),
          undefined,
          (err) => reject(err instanceof Error ? err : new Error("GLB 加载失败")),
        );
      }),
    ])
      .then(([contractJson, gltfScene]) => {
        if (cancelled) return;
        const bindings = new Map<string, MeshBinding>();
        for (const [muscleId, cfg] of Object.entries(contractJson.muscles)) {
          if (cfg.highlightable === false) continue;
          for (const target of cfg.model_targets) {
            bindings.set(normalizeModelId(target), {
              muscleId,
              coverage: cfg.coverage,
              displayMode: cfg.display_mode,
              pickable: cfg.coverage === "exact" && cfg.pickable !== false,
            });
          }
        }

        // 归一化模型包围盒
        const box = new THREE.Box3().setFromObject(gltfScene);
        const size = box.getSize(new THREE.Vector3());
        const center = box.getCenter(new THREE.Vector3());
        const scale = 4.0 / Math.max(size.x, size.y, size.z, 0.001);
        gltfScene.scale.setScalar(scale);
        gltfScene.position.set(
          -center.x * scale,
          -center.y * scale + 0.05,
          -center.z * scale,
        );

        const depthSourceMeshes: THREE.Mesh[] = [];

        gltfScene.traverse((node) => {
          if (!(node instanceof THREE.Mesh)) return;
          const norm = normalizeModelId(node.name);
          if (norm.startsWith("skin")) {
            node.material = new THREE.MeshBasicMaterial({
              color: 0xb8c2d1,
              opacity: 0.11,
              transparent: true,
              depthWrite: false,
              side: THREE.FrontSide,
            });
            node.renderOrder = 1;
            node.raycast = () => {};
            return;
          }

          depthSourceMeshes.push(node);
          const binding = bindings.get(norm);
          node.material = new THREE.MeshStandardMaterial({
            color: binding ? 0x4b5563 : 0x2a2f3a,
            emissive: binding ? 0x4b5563 : 0x1a1e26,
            emissiveIntensity: binding ? 0.08 : 0.02,
            metalness: 0.05,
            roughness: 0.65,
            transparent: true,
            opacity: binding ? 0.78 : 0.2,
            depthWrite: false,
            side: THREE.DoubleSide,
            forceSinglePass: true,
          });
          node.renderOrder = 2;

          if (binding) {
            node.userData.taxonomyMuscleId = binding.muscleId;
            node.userData.coverage = binding.coverage;
            node.userData.displayMode = binding.displayMode;
            node.userData.pickable = binding.pickable;
            if (binding.pickable) {
              pickableMeshes.push(node);
            }
          }
        });

        // 深度预处理避免背面肌肉穿透前面半透明肌肉
        for (const muscle of depthSourceMeshes) {
          const depthMesh = new THREE.Mesh(
            muscle.geometry,
            new THREE.MeshBasicMaterial({
              colorWrite: false,
              depthWrite: true,
              side: THREE.DoubleSide,
            }),
          );
          depthMesh.name = `${muscle.name}.depth`;
          depthMesh.raycast = () => {};
          muscle.add(depthMesh);
        }

        scene.add(gltfScene);
        modelRef.current = gltfScene;
        setContract(contractJson);
        setLoadState("ready");
      })
      .catch((err) => {
        if (cancelled) return;
        setErrorMsg(err instanceof Error ? err.message : "3D 模型加载失败");
        setLoadState("error");
      });

    return () => {
      cancelled = true;
      cancelAnimationFrame(rafId);
      ro.disconnect();
      controls.removeEventListener("start", onControlsStart);
      renderer.domElement.removeEventListener("pointerdown", onPointerDown);
      renderer.domElement.removeEventListener("pointermove", onPointerMove);
      renderer.domElement.removeEventListener("pointerleave", onPointerLeave);
      renderer.domElement.removeEventListener("pointerup", onPointerUp);
      controls.dispose();
      dracoLoader.dispose();
      scene.traverse((obj) => {
        if (obj instanceof THREE.Mesh) {
          obj.geometry?.dispose();
          const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
          for (const m of mats) m?.dispose();
        }
      });
      renderer.dispose();
      modelRef.current = null;
      controlsRef.current = null;
      cameraRef.current = null;
    };
  }, [webglOk]);

  // 动态刷新肌群着色与可见性（不重建场景）
  useEffect(() => {
    const model = modelRef.current;
    if (!model || loadState !== "ready") return;

    const tmpColor = new THREE.Color();
    const highlightColor = new THREE.Color(0x5ef2ff);
    const hasSelection = Boolean(selectedId);

    model.traverse((node) => {
      if (!(node instanceof THREE.Mesh)) return;
      if (node.name.endsWith(".depth")) return;
      const muscleId = node.userData.taxonomyMuscleId as string | undefined;
      const mat = node.material;
      if (!(mat instanceof THREE.MeshStandardMaterial)) return;

      if (!muscleId) {
        mat.opacity = hasSelection ? 0.14 : 0.22;
        return;
      }

      const isSelected = selectedId === muscleId;
      const isHovered = hoveredId === muscleId;
      node.visible =
        showDeep || node.userData.displayMode !== "professional" || isSelected;

      const { opacity } = computeMuscleColor(mode, muscles[muscleId], maxVolume, tmpColor);

      if (isSelected) {
        mat.color.copy(highlightColor);
        mat.emissive.copy(highlightColor);
        mat.emissiveIntensity = 0.42;
        mat.opacity = 1.0;
      } else {
        mat.color.copy(tmpColor);
        mat.emissive.copy(tmpColor);
        mat.emissiveIntensity = isHovered ? 0.28 : 0.08;
        const baseOp = node.userData.coverage === "partial" ? Math.min(opacity, 0.66) : opacity;
        mat.opacity = isHovered
          ? Math.max(baseOp, 0.96)
          : hasSelection
            ? baseOp * 0.42
            : baseOp;
      }
    });
  }, [loadState, mode, muscles, maxVolume, selectedId, hoveredId, showDeep]);

  const jumpPreset = (preset: CameraPreset) => {
    const camera = cameraRef.current;
    const controls = controlsRef.current;
    if (!camera || !controls) return;
    setAutoRotate(false);
    cameraAnimRef.current = {
      fromOffset: camera.position.clone().sub(controls.target),
      toOffset: PRESET_OFFSETS[preset].clone(),
      startTime: performance.now(),
      duration: 350,
    };
  };

  if (loadState === "error") {
    return (
      <div className="bm-card">
        <div className="bm3d-fallback">
          <div style={{ fontSize: 13, fontWeight: 600, color: "var(--text)" }}>
            3D 肌肉模型暂不可用
          </div>
          <div style={{ fontSize: 12, color: "var(--text-3)", marginTop: 4 }}>
            {errorMsg || "设备不支持 WebGL 或模型加载失败"}
          </div>
          {onFallback2D && (
            <button type="button" className="btn-g bm3d-fallback-btn" onClick={onFallback2D}>
              切换至 2D 人体图
            </button>
          )}
        </div>
      </div>
    );
  }

  const selectedMeta = selectedId && contract ? contract.muscles[selectedId] : null;
  const selectedStat = selectedId ? muscles[selectedId] : undefined;
  const selectedGroupLabel =
    selectedMeta && contract ? contract.groups[selectedMeta.group]?.label_zh : null;
  const selectedAiPart = selectedMeta ? GROUP_TO_AI_PART[selectedMeta.group] : null;
  const hoveredLabel = hoveredId && contract ? contract.muscles[hoveredId]?.label_zh : null;

  return (
    <div className="bm-card">
      <div className="bm-modes">
        {(["recovery", "volume", "untrained"] as BodyMap3DMode[]).map((m) => (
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

      <div className="bm3d-stage">
        <div ref={mountRef} className="bm3d-canvas-host" />

        {loadState === "loading" && (
          <div className="bm3d-loading">
            <div className="bm3d-spinner" />
            <span>加载 3D 解剖模型中…</span>
          </div>
        )}

        <div className="bm3d-badge">
          {hoveredLabel
            ? hoveredLabel
            : selectedMeta
              ? `已选中：${selectedMeta.label_zh}`
              : "拖动 360° 旋转 · 点击肌群查看"}
        </div>

        <div className="bm3d-toolbar">
          <button type="button" className="bm3d-tool-btn" onClick={() => jumpPreset("front")}>
            正面
          </button>
          <button type="button" className="bm3d-tool-btn" onClick={() => jumpPreset("back")}>
            背面
          </button>
          <button type="button" className="bm3d-tool-btn" onClick={() => jumpPreset("left")}>
            左侧
          </button>
          <button type="button" className="bm3d-tool-btn" onClick={() => jumpPreset("right")}>
            右侧
          </button>
          <button
            type="button"
            className={`bm3d-tool-btn ${autoRotate ? "active" : ""}`}
            onClick={() => setAutoRotate((v) => !v)}
          >
            旋转
          </button>
          <button
            type="button"
            className={`bm3d-tool-btn ${showDeep ? "active" : ""}`}
            onClick={() => setShowDeep((v) => !v)}
          >
            深层肌
          </button>
        </div>
      </div>

      {selectedMeta && selectedId ? (
        <div className="bm3d-detail">
          <div className="bm3d-detail-head">
            <div className="bm3d-detail-title">
              <span>{selectedMeta.label_zh}</span>
              {selectedGroupLabel && <span className="bm3d-tag">{selectedGroupLabel}</span>}
              {selectedMeta.coverage === "partial" && (
                <span className="bm3d-tag partial">近似区域</span>
              )}
            </div>
            <button
              type="button"
              className="bm3d-clear-btn"
              onClick={() => setSelectedId(null)}
            >
              清除
            </button>
          </div>

          {selectedMeta.note && <div className="bm3d-note">{selectedMeta.note}</div>}

          <div className="bm3d-stats num">
            <span>
              近 7 天负荷 <b>{selectedStat?.volume_7d ?? 0}</b>
            </span>
            <span className="bm-detail-sep">·</span>
            <span>{recoveryStatusText(selectedStat?.days_since ?? 999)}</span>
          </div>

          {selectedStat?.recent_exercises && selectedStat.recent_exercises.length > 0 && (
            <div className="bm3d-ex-row">
              {selectedStat.recent_exercises.map((ex) => (
                <span key={ex} className="bm3d-ex-chip">
                  {ex}
                </span>
              ))}
            </div>
          )}

          {onTrainPart && selectedAiPart && (
            <button
              type="button"
              className="btn-p bm3d-cta"
              onClick={() => onTrainPart(selectedAiPart)}
            >
              针对「{selectedAiPart}」AI 排训
            </button>
          )}
        </div>
      ) : (
        <div className="bm3d-detail idle">
          <div className="bm3d-idle-tip">点击任意 3D 肌肉查看恢复状态与近期动作 · 拖动 360° 旋转</div>
          <div className="bm3d-legend">
            {mode === "recovery" && (
              <>
                <span><i style={{ background: "#ff5a5a" }} />恢复中 (0-1天)</span>
                <span><i style={{ background: "#f5a623" }} />恢复期 (2-3天)</span>
                <span><i style={{ background: "#cdff57" }} />已恢复 (4-6天)</span>
                <span><i style={{ background: "#4b5563" }} />久未练/暂无</span>
              </>
            )}
            {mode === "volume" && (
              <>
                <span><i style={{ background: "#3a404c" }} />未刺激</span>
                <span><i style={{ background: "#6ba82c" }} />低负荷</span>
                <span><i style={{ background: "#cdff57" }} />中负荷</span>
                <span><i style={{ background: "#ff8c00" }} />高负荷</span>
              </>
            )}
            {mode === "untrained" && (
              <>
                <span><i style={{ background: "#374151" }} />近期已练</span>
                <span><i style={{ background: "#ff8c00" }} />7天+未练</span>
              </>
            )}
          </div>
        </div>
      )}

      <div className="bm3d-attrib">
        3D 解剖模型：BodyParts3D (CC BY-SA 2.1 JP) · 肌群分类参考 Fitness-OS
      </div>
    </div>
  );
}

export default BodyMap3D;
