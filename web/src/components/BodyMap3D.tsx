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

interface MuscleGroupEntry {
  material: THREE.MeshStandardMaterial;
  meshes: THREE.Mesh[];
  coverage: "exact" | "partial" | "missing";
  displayMode: "normal" | "professional";
}

interface PersistentBodyStage {
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  controls: OrbitControls;
  depthMaterial: THREE.MeshBasicMaterial;
  skinMaterial: THREE.MeshBasicMaterial;
  unboundMaterial: THREE.MeshStandardMaterial;
  unboundMeshes: THREE.Mesh[];
  muscleGroups: Map<string, MuscleGroupEntry>;
  pickableMeshes: THREE.Mesh[];
  model: THREE.Group | null;
  contract: BodyModelContract | null;
  loadState: "loading" | "ready" | "error";
  loadError: string | null;
  loadPromise: Promise<void>;
  onContextLost: (() => void) | null;
  dispose: () => void;
}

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

// 模块级预分配复用颜色与向量常量，避免渲染/刷新循环内产生 GC 抖动
const COLOR_VOL_LOW = new THREE.Color(0x6ba82c);
const COLOR_VOL_MID = new THREE.Color(0xcdff57);
const COLOR_VOL_HIGH = new THREE.Color(0xff8c00);
const COLOR_HIGHLIGHT = new THREE.Color(0x5ef2ff);
const TMP_COLOR = new THREE.Color();
const TMP_VEC = new THREE.Vector3();
const PREV_CAM_POS = new THREE.Vector3();

let sharedStage: PersistentBodyStage | null = null;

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
      out.copy(COLOR_VOL_LOW).lerp(COLOR_VOL_MID, ratio * 2);
    } else {
      out.copy(COLOR_VOL_MID).lerp(COLOR_VOL_HIGH, (ratio - 0.5) * 2);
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

function createPersistentStage(): PersistentBodyStage {
  const renderer = new THREE.WebGLRenderer({
    antialias: true,
    alpha: true,
    preserveDrawingBuffer: true,
    powerPreference: "high-performance",
  });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
  renderer.outputColorSpace = THREE.SRGBColorSpace;

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(34, 1, 0.1, 100);
  camera.position.set(0, 0.18, 6.4);

  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.enablePan = false;
  controls.minDistance = 3.0;
  controls.maxDistance = 8.8;
  controls.target.set(0, 0.05, 0);
  controls.autoRotate = true;
  controls.autoRotateSpeed = 1.1;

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

  // 所有深度剔除 mesh 共享单一材质，所有皮肤/未绑定 mesh 也分别共享单材质
  const depthMaterial = new THREE.MeshBasicMaterial({
    colorWrite: false,
    depthWrite: true,
    side: THREE.DoubleSide,
  });
  const skinMaterial = new THREE.MeshBasicMaterial({
    color: 0xb8c2d1,
    opacity: 0.11,
    transparent: true,
    depthWrite: false,
    side: THREE.FrontSide,
  });
  const unboundMaterial = new THREE.MeshStandardMaterial({
    color: 0x2a2f3a,
    emissive: 0x1a1e26,
    emissiveIntensity: 0.02,
    metalness: 0.05,
    roughness: 0.65,
    transparent: true,
    opacity: 0.2,
    depthWrite: false,
    side: THREE.DoubleSide,
    forceSinglePass: true,
  });

  let disposed = false;
  const dracoLoader = new DRACOLoader();
  dracoLoader.setDecoderPath("/draco/");
  const gltfLoader = new GLTFLoader();
  gltfLoader.setDRACOLoader(dracoLoader);

  const stage: PersistentBodyStage = {
    renderer,
    scene,
    camera,
    controls,
    depthMaterial,
    skinMaterial,
    unboundMaterial,
    unboundMeshes: [],
    muscleGroups: new Map(),
    pickableMeshes: [],
    model: null,
    contract: null,
    loadState: "loading",
    loadError: null,
    loadPromise: Promise.resolve(),
    onContextLost: null,
    dispose: () => {},
  };

  const handleContextLost = (e: Event) => {
    e.preventDefault();
    if (sharedStage === stage) {
      sharedStage = null;
    }
    const notify = stage.onContextLost;
    stage.dispose();
    notify?.();
  };
  renderer.domElement.addEventListener("webglcontextlost", handleContextLost);

  stage.dispose = () => {
    if (disposed) return;
    disposed = true;
    renderer.domElement.removeEventListener("webglcontextlost", handleContextLost);
    controls.dispose();
    dracoLoader.dispose();
    const disposedGeos = new Set<THREE.BufferGeometry>();
    scene.traverse((obj) => {
      if (obj instanceof THREE.Mesh && obj.geometry && !disposedGeos.has(obj.geometry)) {
        disposedGeos.add(obj.geometry);
        obj.geometry.dispose();
      }
    });
    depthMaterial.dispose();
    skinMaterial.dispose();
    unboundMaterial.dispose();
    for (const entry of stage.muscleGroups.values()) {
      entry.material.dispose();
    }
    stage.muscleGroups.clear();
    stage.unboundMeshes.length = 0;
    stage.pickableMeshes.length = 0;
    renderer.dispose();
  };

  stage.loadPromise = Promise.all([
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
      if (disposed) return;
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
          node.material = skinMaterial;
          node.renderOrder = 1;
          node.raycast = () => {};
          return;
        }

        depthSourceMeshes.push(node);
        const binding = bindings.get(norm);
        if (!binding) {
          node.material = unboundMaterial;
          node.renderOrder = 2;
          stage.unboundMeshes.push(node);
          return;
        }

        let group = stage.muscleGroups.get(binding.muscleId);
        if (!group) {
          const mat = new THREE.MeshStandardMaterial({
            color: 0x4b5563,
            emissive: 0x4b5563,
            emissiveIntensity: 0.08,
            metalness: 0.05,
            roughness: 0.65,
            transparent: true,
            opacity: 0.78,
            depthWrite: false,
            side: THREE.DoubleSide,
            forceSinglePass: true,
          });
          group = {
            material: mat,
            meshes: [],
            coverage: binding.coverage,
            displayMode: binding.displayMode,
          };
          stage.muscleGroups.set(binding.muscleId, group);
        }

        node.material = group.material;
        node.renderOrder = 2;
        node.userData.taxonomyMuscleId = binding.muscleId;
        node.userData.coverage = binding.coverage;
        node.userData.displayMode = binding.displayMode;
        node.userData.pickable = binding.pickable;
        group.meshes.push(node);
        if (binding.pickable) {
          stage.pickableMeshes.push(node);
        }
      });

      // 深度预处理避免背面肌肉穿透前面半透明肌肉（全部共享单一 depthMaterial）
      for (const muscle of depthSourceMeshes) {
        const depthMesh = new THREE.Mesh(muscle.geometry, depthMaterial);
        depthMesh.name = `${muscle.name}.depth`;
        depthMesh.raycast = () => {};
        muscle.add(depthMesh);
      }

      dracoLoader.dispose();
      scene.add(gltfScene);
      stage.model = gltfScene;
      stage.contract = contractJson;
      stage.loadState = "ready";
    })
    .catch((err) => {
      if (disposed) return;
      stage.loadError = err instanceof Error ? err.message : "3D 模型加载失败";
      stage.loadState = "error";
    });

  return stage;
}

function acquirePersistentStage(): PersistentBodyStage {
  if (sharedStage && sharedStage.loadState === "error") {
    sharedStage.dispose();
    sharedStage = null;
  }
  if (!sharedStage) {
    sharedStage = createPersistentStage();
  }
  return sharedStage;
}

export interface BodyMap3DSnapshotResult {
  front: HTMLCanvasElement;
  back: HTMLCanvasElement;
  primaryLabels: string[];
  secondaryLabels: string[];
}

function suggestGroupSnapshotLabel(labelZh: string): string {
  return labelZh.replace(/（.*?）/g, "").trim();
}

export async function renderBodyMap3DSnapshots(opts: {
  muscles: Record<string, Muscle3DStat>;
  mode: "session" | "recovery";
  width?: number;
  height?: number;
}): Promise<BodyMap3DSnapshotResult | null> {
  if (!canUseWebGL()) return null;
  const stage = acquirePersistentStage();
  await stage.loadPromise;
  if (stage.loadState !== "ready" || !stage.model) return null;

  const w = opts.width ?? 420;
  const h = opts.height ?? 680;
  const prevPixelRatio = stage.renderer.getPixelRatio();
  const prevSize = new THREE.Vector2();
  stage.renderer.getSize(prevSize);
  const prevAspect = stage.camera.aspect;
  const prevCamPos = stage.camera.position.clone();
  const prevTarget = stage.controls.target.clone();
  const prevAutoRotate = stage.controls.autoRotate;
  const prevUnboundOpacity = stage.unboundMaterial.opacity;

  const savedGroups = new Map<
    string,
    {
      color: THREE.Color;
      emissive: THREE.Color;
      emissiveIntensity: number;
      opacity: number;
      vis: boolean[];
    }
  >();

  for (const [id, group] of stage.muscleGroups.entries()) {
    savedGroups.set(id, {
      color: group.material.color.clone(),
      emissive: group.material.emissive.clone(),
      emissiveIntensity: group.material.emissiveIntensity,
      opacity: group.material.opacity,
      vis: group.meshes.map((m) => m.visible),
    });
  }

  let maxVolume = 1;
  for (const stat of Object.values(opts.muscles)) {
    if (stat.volume_7d > maxVolume) maxVolume = stat.volume_7d;
  }

  const primaryLabels: string[] = [];
  const secondaryLabels: string[] = [];
  const seenPrimary = new Set<string>();
  const seenSecondary = new Set<string>();

  try {
    stage.unboundMaterial.opacity = 0.2;
    for (const [muscleId, group] of stage.muscleGroups.entries()) {
      const stat = opts.muscles[muscleId];
      const showMesh = group.displayMode !== "professional";
      for (const mesh of group.meshes) {
        mesh.visible = showMesh;
      }

      let opacity = 0.5;
      let emissiveIntensity = 0.05;
      if (opts.mode === "session") {
        const days = stat?.days_since ?? 999;
        if (days === 0) {
          TMP_COLOR.setHex(0xff5a5a);
          opacity = 0.95;
          emissiveIntensity = 0.24;
        } else if (days <= 2) {
          TMP_COLOR.setHex(0xf5a623);
          opacity = 0.82;
          emissiveIntensity = 0.14;
        } else {
          TMP_COLOR.setHex(0x3b4252);
          opacity = 0.48;
          emissiveIntensity = 0.03;
        }
      } else {
        const cRes = computeMuscleColor("recovery", stat, maxVolume, TMP_COLOR);
        opacity = group.coverage === "partial" ? Math.min(cRes.opacity, 0.66) : cRes.opacity;
        emissiveIntensity = 0.09;
      }

      group.material.color.copy(TMP_COLOR);
      group.material.emissive.copy(TMP_COLOR);
      group.material.emissiveIntensity = emissiveIntensity;
      group.material.opacity = opacity;

      const labelZh = stage.contract?.muscles[muscleId]?.label_zh;
      if (labelZh && stat) {
        const cleanLabel = suggestGroupSnapshotLabel(labelZh);
        if (stat.days_since === 0 && !seenPrimary.has(cleanLabel)) {
          seenPrimary.add(cleanLabel);
          primaryLabels.push(cleanLabel);
        } else if (stat.days_since > 0 && stat.days_since <= 2 && !seenSecondary.has(cleanLabel)) {
          seenSecondary.add(cleanLabel);
          secondaryLabels.push(cleanLabel);
        }
      }
    }

    stage.renderer.setPixelRatio(1);
    stage.renderer.setSize(w, h, false);
    stage.camera.aspect = w / h;
    stage.camera.updateProjectionMatrix();
    stage.controls.autoRotate = false;
    stage.controls.target.set(0, 0.05, 0);

    const captureSide = (zPos: number): HTMLCanvasElement => {
      stage.camera.position.set(0, 0.1, zPos);
      stage.camera.lookAt(0, 0.05, 0);
      stage.camera.updateMatrixWorld();
      stage.renderer.render(stage.scene, stage.camera);

      const out = document.createElement("canvas");
      out.width = w;
      out.height = h;
      const ctx = out.getContext("2d");
      if (ctx) {
        ctx.drawImage(stage.renderer.domElement, 0, 0, w, h);
      }
      return out;
    };

    const front = captureSide(5.7);
    const back = captureSide(-5.7);
    return { front, back, primaryLabels, secondaryLabels };
  } finally {
    stage.unboundMaterial.opacity = prevUnboundOpacity;
    for (const [id, saved] of savedGroups.entries()) {
      const group = stage.muscleGroups.get(id);
      if (!group) continue;
      group.material.color.copy(saved.color);
      group.material.emissive.copy(saved.emissive);
      group.material.emissiveIntensity = saved.emissiveIntensity;
      group.material.opacity = saved.opacity;
      group.meshes.forEach((m, idx) => {
        if (saved.vis[idx] !== undefined) m.visible = saved.vis[idx];
      });
    }
    stage.renderer.setPixelRatio(prevPixelRatio);
    if (prevSize.x > 0 && prevSize.y > 0) {
      stage.renderer.setSize(prevSize.x, prevSize.y, false);
    }
    stage.camera.aspect = prevAspect;
    stage.camera.position.copy(prevCamPos);
    stage.controls.target.copy(prevTarget);
    stage.controls.autoRotate = prevAutoRotate;
    stage.camera.updateProjectionMatrix();
    stage.camera.lookAt(stage.controls.target);
    if (stage.renderer.domElement.isConnected) {
      stage.renderer.render(stage.scene, stage.camera);
    }
  }
}

export function BodyMap3D({ muscles, onTrainPart, onFallback2D }: BodyMap3DProps) {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const [webglOk] = useState(canUseWebGL);
  const [mode, setMode] = useState<BodyMap3DMode>("recovery");
  const [contract, setContract] = useState<BodyModelContract | null>(
    () => (sharedStage?.loadState === "ready" ? sharedStage.contract : null),
  );
  const [loadState, setLoadState] = useState<"loading" | "ready" | "error">(() => {
    if (!webglOk) return "error";
    if (sharedStage?.loadState === "ready") return "ready";
    return "loading";
  });
  const [errorMsg, setErrorMsg] = useState<string | null>(
    webglOk ? null : "当前浏览器环境不支持 WebGL 3D 渲染",
  );
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [autoRotate, setAutoRotate] = useState(true);
  const [showDeep, setShowDeep] = useState(false);

  const stageRef = useRef<PersistentBodyStage | null>(null);
  const visiblePickableRef = useRef<THREE.Mesh[]>([]);
  const requestRenderRef = useRef<(() => void) | null>(null);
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

  // 挂载持久化 WebGL 舞台并开启按需渲染（切回 Tab 零解码复用）
  useEffect(() => {
    if (!webglOk) return;
    const container = mountRef.current;
    if (!container) return;

    const stage = acquirePersistentStage();
    stageRef.current = stage;

    let cancelled = false;
    let rafId = 0;
    let hoverRafId = 0;
    let isRendering = false;
    let isPointerDown = false;
    let inViewport = true;
    let cachedRect: DOMRect | null = null;
    let pendingMoveEvent: { clientX: number; clientY: number } | null = null;

    const dom = stage.renderer.domElement;
    container.innerHTML = "";
    container.appendChild(dom);

    stage.onContextLost = () => {
      if (cancelled) return;
      setErrorMsg("WebGL 上下文已重置，请切换 2D 或刷新重试");
      setLoadState("error");
    };

    function requestRender() {
      if (cancelled || !inViewport || document.hidden || rafId !== 0 || isRendering) return;
      rafId = requestAnimationFrame(tick);
    }
    requestRenderRef.current = requestRender;

    function tick() {
      rafId = 0;
      if (cancelled || !inViewport || document.hidden) return;
      isRendering = true;
      let moving = false;
      try {
        const anim = cameraAnimRef.current;
        if (anim) {
          const t = Math.min(1, (performance.now() - anim.startTime) / anim.duration);
          const eased = t * t * (3 - 2 * t);
          TMP_VEC.lerpVectors(anim.fromOffset, anim.toOffset, eased);
          stage.camera.position.copy(stage.controls.target).add(TMP_VEC);
          if (t >= 1) cameraAnimRef.current = null;
        }
        stage.controls.autoRotate = autoRotateRef.current && !anim;
        PREV_CAM_POS.copy(stage.camera.position);
        const changed = stage.controls.update();
        stage.renderer.render(stage.scene, stage.camera);

        moving =
          Boolean(cameraAnimRef.current) ||
          autoRotateRef.current ||
          isPointerDown ||
          (changed && stage.camera.position.distanceToSquared(PREV_CAM_POS) > 1e-10);
      } finally {
        isRendering = false;
      }
      if (moving) {
        requestRender();
      }
    }

    const updateSize = (w: number, h: number) => {
      const cw = Math.max(w, 200);
      const ch = Math.max(h, 260);
      stage.camera.aspect = cw / ch;
      stage.camera.updateProjectionMatrix();
      stage.renderer.setSize(cw, ch);
      cachedRect = null;
      requestRender();
    };

    const raycaster = new THREE.Raycaster();
    const pointerNdc = new THREE.Vector2();
    let downPos = { x: 0, y: 0 };

    const getHitMuscleId = (clientX: number, clientY: number): string | null => {
      const targets =
        visiblePickableRef.current.length > 0 ? visiblePickableRef.current : stage.pickableMeshes;
      if (targets.length === 0) return null;
      if (!cachedRect) {
        cachedRect = dom.getBoundingClientRect();
      }
      if (cachedRect.width <= 0 || cachedRect.height <= 0) return null;
      pointerNdc.x = ((clientX - cachedRect.left) / cachedRect.width) * 2 - 1;
      pointerNdc.y = -((clientY - cachedRect.top) / cachedRect.height) * 2 + 1;
      raycaster.setFromCamera(pointerNdc, stage.camera);
      const hits = raycaster.intersectObjects(targets, false);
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
      requestRender();
    };
    const onControlsChange = () => {
      requestRender();
    };
    stage.controls.addEventListener("start", onControlsStart);
    stage.controls.addEventListener("change", onControlsChange);

    const onPointerDown = (e: PointerEvent) => {
      isPointerDown = true;
      downPos = { x: e.clientX, y: e.clientY };
      setAutoRotate(false);
      cameraAnimRef.current = null;
      requestRender();
    };

    const onPointerMove = (e: PointerEvent) => {
      if (e.pointerType !== "mouse" || isPointerDown) return;
      pendingMoveEvent = { clientX: e.clientX, clientY: e.clientY };
      if (hoverRafId !== 0) return;
      hoverRafId = requestAnimationFrame(() => {
        hoverRafId = 0;
        if (cancelled || !pendingMoveEvent || isPointerDown) return;
        const { clientX, clientY } = pendingMoveEvent;
        pendingMoveEvent = null;
        const hitId = getHitMuscleId(clientX, clientY);
        setHoveredId((prev) => (prev === hitId ? prev : hitId));
        dom.style.cursor = hitId ? "pointer" : "grab";
      });
    };

    const onPointerLeave = () => {
      pendingMoveEvent = null;
      setHoveredId(null);
      dom.style.cursor = "";
    };

    const onPointerUp = (e: PointerEvent) => {
      isPointerDown = false;
      const dist = Math.hypot(e.clientX - downPos.x, e.clientY - downPos.y);
      if (dist >= 6) return;
      const hitId = getHitMuscleId(e.clientX, e.clientY);
      setSelectedId((prev) => (hitId ? (prev === hitId ? null : hitId) : null));
    };

    const onWindowPointerEnd = () => {
      isPointerDown = false;
    };

    const onInvalidateRect = () => {
      cachedRect = null;
    };

    const onVisibilityChange = () => {
      if (!document.hidden && inViewport) {
        requestRender();
      }
    };

    dom.addEventListener("pointerdown", onPointerDown);
    dom.addEventListener("pointermove", onPointerMove);
    dom.addEventListener("pointerleave", onPointerLeave);
    dom.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointerup", onWindowPointerEnd);
    window.addEventListener("pointercancel", onWindowPointerEnd);
    window.addEventListener("scroll", onInvalidateRect, { passive: true, capture: true });
    window.addEventListener("resize", onInvalidateRect, { passive: true });
    document.addEventListener("visibilitychange", onVisibilityChange);

    const ro = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) return;
      updateSize(entry.contentRect.width, entry.contentRect.height);
    });
    ro.observe(container);

    let io: IntersectionObserver | null = null;
    if (typeof IntersectionObserver !== "undefined") {
      io = new IntersectionObserver(
        (entries) => {
          const entry = entries[0];
          if (!entry) return;
          inViewport = entry.isIntersecting;
          if (inViewport) requestRender();
        },
        { threshold: 0.01 },
      );
      io.observe(container);
    }

    updateSize(container.clientWidth || 280, container.clientHeight || 360);

    if (stage.loadState === "ready") {
      setContract(stage.contract);
      setLoadState("ready");
      requestRender();
    } else {
      stage.loadPromise.then(() => {
        if (cancelled) return;
        if (stage.loadState === "ready") {
          setContract(stage.contract);
          setLoadState("ready");
          requestRender();
        } else if (stage.loadState === "error") {
          setErrorMsg(stage.loadError || "3D 模型加载失败");
          setLoadState("error");
        }
      });
    }

    return () => {
      cancelled = true;
      requestRenderRef.current = null;
      if (stage.onContextLost) stage.onContextLost = null;
      if (rafId) cancelAnimationFrame(rafId);
      if (hoverRafId) cancelAnimationFrame(hoverRafId);
      ro.disconnect();
      io?.disconnect();
      stage.controls.removeEventListener("start", onControlsStart);
      stage.controls.removeEventListener("change", onControlsChange);
      dom.removeEventListener("pointerdown", onPointerDown);
      dom.removeEventListener("pointermove", onPointerMove);
      dom.removeEventListener("pointerleave", onPointerLeave);
      dom.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointerup", onWindowPointerEnd);
      window.removeEventListener("pointercancel", onWindowPointerEnd);
      window.removeEventListener("scroll", onInvalidateRect, true);
      window.removeEventListener("resize", onInvalidateRect);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      dom.style.cursor = "";
      if (dom.parentNode === container) {
        container.removeChild(dom);
      }
      stageRef.current = null;
    };
  }, [webglOk]);

  // 动态刷新肌群着色与可见性（直接迭代 muscleGroups Map，不遍历整棵场景树）
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage || loadState !== "ready") return;

    const hasSelection = Boolean(selectedId);
    stage.unboundMaterial.opacity = hasSelection ? 0.14 : 0.22;

    for (const [muscleId, group] of stage.muscleGroups.entries()) {
      const isSelected = selectedId === muscleId;
      const isHovered = hoveredId === muscleId;
      const visible = showDeep || group.displayMode !== "professional" || isSelected;
      for (const mesh of group.meshes) {
        mesh.visible = visible;
      }

      const mat = group.material;
      const { opacity } = computeMuscleColor(mode, muscles[muscleId], maxVolume, TMP_COLOR);

      if (isSelected) {
        mat.color.copy(COLOR_HIGHLIGHT);
        mat.emissive.copy(COLOR_HIGHLIGHT);
        mat.emissiveIntensity = 0.42;
        mat.opacity = 1.0;
      } else {
        mat.color.copy(TMP_COLOR);
        mat.emissive.copy(TMP_COLOR);
        mat.emissiveIntensity = isHovered ? 0.28 : 0.08;
        const baseOp = group.coverage === "partial" ? Math.min(opacity, 0.66) : opacity;
        mat.opacity = isHovered
          ? Math.max(baseOp, 0.96)
          : hasSelection
            ? baseOp * 0.42
            : baseOp;
      }
    }

    // 同步当前可拾取的可见网格集合
    visiblePickableRef.current = stage.pickableMeshes.filter((m) => m.visible);
    requestRenderRef.current?.();
  }, [loadState, mode, muscles, maxVolume, selectedId, hoveredId, showDeep]);

  // 自动旋转开启时唤醒按需渲染循环
  useEffect(() => {
    if (autoRotate && loadState === "ready") {
      requestRenderRef.current?.();
    }
  }, [autoRotate, loadState]);

  const jumpPreset = (preset: CameraPreset) => {
    const stage = stageRef.current;
    if (!stage) return;
    setAutoRotate(false);
    cameraAnimRef.current = {
      fromOffset: stage.camera.position.clone().sub(stage.controls.target),
      toOffset: PRESET_OFFSETS[preset].clone(),
      startTime: performance.now(),
      duration: 350,
    };
    requestRenderRef.current?.();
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
