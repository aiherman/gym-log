import { useEffect, useMemo, useState } from "react";
import { api } from "../api";
import { invalidateCache } from "../cache";
import { Icon } from "../components/Icon";
import {
  VOLUME_POOL_MUSCLES,
  type JointDiscomfortItem,
  type JointSeverity,
  type MusclePriorityConfig,
  type MusclePriorityLevel,
  type RecoveryLog,
  type TrainingProfile,
} from "../types";

const MUSCLE_ZONES: { label: string; muscles: readonly string[] }[] = [
  { label: "推 / 上肢前 PUSH", muscles: ["胸肌", "三角肌前束", "三角肌中束", "肱三头肌"] },
  { label: "拉 / 上肢后 PULL", muscles: ["背阔肌", "上背肌群", "竖脊肌", "三角肌后束", "肱二头肌"] },
  { label: "下肢与核心 LOWER & CORE", muscles: ["股四头肌", "腘绳肌", "臀大肌", "臀中小肌", "大腿内收肌", "小腿", "腹肌"] },
];

const EQUIPMENT_LIST = [
  "自重", "杠铃", "哑铃", "壶铃", "龙门架", "绳索",
  "史密斯", "地雷管", "罗马椅", "高位下拉机", "坐姿划船机",
  "坐姿推胸机", "蝴蝶机", "腿举机", "哈克深蹲机", "腿屈伸机", "腿弯举机",
  "固定器械", "弹力带",
];

const SPLIT_PRESETS = [
  { label: "3练1休", train: 3, rest: 1, dpw: 5 },
  { label: "4练1休", train: 4, rest: 1, dpw: 5 },
  { label: "5练1休", train: 5, rest: 1, dpw: 6 },
  { label: "6练1休", train: 6, rest: 1, dpw: 6 },
  { label: "上下肢4练", train: 4, rest: 3, dpw: 4 },
];

const PHASE_OPTIONS = [
  { code: "bulk", label: "增肌" },
  { code: "recomp", label: "身体重组" },
  { code: "cut", label: "减脂保肌" },
  { code: "maintain", label: "维持" },
];

const LEVEL_OPTIONS = [
  { code: "beginner", label: "新手 (<1年)" },
  { code: "intermediate", label: "进阶 (1-3年)" },
  { code: "advanced", label: "高阶 (3年+)" },
];

const JOINTS = ["肩", "肘", "腕", "腰", "髋", "膝", "踝"];
const SEVERITY_ORDER: JointSeverity[] = ["none", "mild", "moderate", "severe"];
const SEVERITY_LABEL: Record<JointSeverity, string> = {
  none: "无",
  mild: "轻微紧绷",
  moderate: "明显不适",
  severe: "持续疼痛",
};

const QUALITY_LABELS = ["", "很差", "偏低", "一般", "良好", "极佳"];
const STRESS_LABELS = ["", "很低", "较低", "中等", "偏高", "高压"];
const FATIGUE_LABELS = ["", "满电", "轻松", "适中", "较累", "极疲"];

function todayIso(): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function defaultPriorityItem(muscle: string): MusclePriorityConfig {
  const tier1 = new Set(["胸肌", "背阔肌", "三角肌中束", "股四头肌"]);
  const tier2 = new Set(["上背肌群", "三角肌后束", "肱二头肌", "肱三头肌", "腘绳肌", "臀大肌"]);
  if (tier1.has(muscle)) {
    return { muscle, priority: 1, target_weekly_sets: 12, explore_range: [10, 14] };
  }
  if (tier2.has(muscle)) {
    return { muscle, priority: 2, target_weekly_sets: 8, explore_range: [6, 10] };
  }
  return { muscle, priority: 3, target_weekly_sets: 4, explore_range: [2, 6] };
}

function normalizeProfile(raw: Partial<TrainingProfile> | null | undefined): TrainingProfile {
  const map = new Map<string, MusclePriorityConfig>();
  const existing = Array.isArray(raw?.muscle_priorities) ? raw.muscle_priorities : [];
  for (const item of existing) {
    if (!item?.muscle) continue;
    const target = Number.isFinite(Number(item.target_weekly_sets)) ? Number(item.target_weekly_sets) : 8;
    const range: [number, number] =
      Array.isArray(item.explore_range) && item.explore_range.length === 2
        ? [Number(item.explore_range[0]) || 0, Number(item.explore_range[1]) || 0]
        : [Math.max(0, target - 2), target + 2];
    map.set(item.muscle, {
      muscle: item.muscle,
      priority: ([0, 1, 2, 3].includes(Number(item.priority)) ? Number(item.priority) : 2) as MusclePriorityLevel,
      target_weekly_sets: target,
      explore_range: range,
      note: item.note,
    });
  }
  const priorities = VOLUME_POOL_MUSCLES.map((m) => map.get(m) || defaultPriorityItem(m));

  return {
    basics: {
      age: raw?.basics?.age ?? null,
      sex: raw?.basics?.sex || "male",
      height_cm: raw?.basics?.height_cm ?? null,
      weight_kg: raw?.basics?.weight_kg ?? null,
      bodyfat_pct: raw?.basics?.bodyfat_pct ?? null,
      training_years: raw?.basics?.training_years ?? null,
      level: raw?.basics?.level || "intermediate",
      is_natural: raw?.basics?.is_natural ?? true,
      injury_notes: raw?.basics?.injury_notes || "",
      available_equipment: Array.isArray(raw?.basics?.available_equipment)
        ? raw!.basics!.available_equipment
        : ["自重", "杠铃", "哑铃", "龙门架", "高位下拉机", "坐姿划船机"],
    },
    stage: {
      phase: raw?.stage?.phase || "bulk",
      calories_kcal: raw?.stage?.calories_kcal ?? null,
      weight_trend: raw?.stage?.weight_trend || "",
      protein_g: raw?.stage?.protein_g ?? null,
      carbs_g: raw?.stage?.carbs_g ?? null,
      duration_weeks: raw?.stage?.duration_weeks ?? 12,
      note: raw?.stage?.note || "",
    },
    schedule: {
      days_per_week: raw?.schedule?.days_per_week ?? 5,
      train_days: raw?.schedule?.train_days ?? 4,
      rest_days: raw?.schedule?.rest_days ?? 1,
      split_label: raw?.schedule?.split_label || "4练1休",
      session_duration_cap_min: raw?.schedule?.session_duration_cap_min ?? 60,
      session_working_sets_cap: raw?.schedule?.session_working_sets_cap ?? 18,
      cardio_routine: raw?.schedule?.cardio_routine || "",
      preferred_rir: raw?.schedule?.preferred_rir || "1-2",
    },
    muscle_priorities: priorities,
    updated_at: raw?.updated_at ?? null,
  };
}

function parseArray<T>(val: unknown): T[] {
  if (Array.isArray(val)) return val as T[];
  if (typeof val === "string" && val.trim()) {
    try {
      const p = JSON.parse(val);
      return Array.isArray(p) ? p : [];
    } catch {
      return [];
    }
  }
  return [];
}

function normalizeRecoveryLog(raw: any): RecoveryLog {
  const jointsRaw = parseArray<any>(raw?.joint_discomfort ?? raw?.joint_discomfort_json);
  const joints: JointDiscomfortItem[] = jointsRaw
    .filter((j) => j && j.joint && j.severity && j.severity !== "none")
    .map((j) => ({
      joint: String(j.joint),
      severity: (SEVERITY_ORDER.includes(j.severity) ? j.severity : "mild") as JointSeverity,
      note: j.note ? String(j.note) : undefined,
    }));
  return {
    date: String(raw?.date || todayIso()),
    sleep_hours: raw?.sleep_hours != null ? Number(raw.sleep_hours) : 7.5,
    sleep_quality: raw?.sleep_quality != null ? Number(raw.sleep_quality) : 3,
    stress_level: raw?.stress_level != null ? Number(raw.stress_level) : 3,
    fatigue_level: raw?.fatigue_level != null ? Number(raw.fatigue_level) : 3,
    bodyweight_kg: raw?.bodyweight_kg != null ? Number(raw.bodyweight_kg) : null,
    soreness: parseArray<string>(raw?.soreness ?? raw?.soreness_json),
    joint_discomfort: joints,
    cardio_note: raw?.cardio_note ?? "",
    updated_at: raw?.updated_at ?? null,
  };
}

export function TrainingProfileView({
  onBack,
  initialTab = "profile",
  onSaved,
}: {
  onBack?: () => void;
  initialTab?: "profile" | "recovery";
  onSaved?: () => void;
}) {
  const [tab, setTab] = useState<"profile" | "recovery">(initialTab);
  const [profile, setProfile] = useState<TrainingProfile>(() => normalizeProfile(null));
  const [loadingProfile, setLoadingProfile] = useState(true);
  const [savingProfile, setSavingProfile] = useState(false);
  const [profileMsg, setProfileMsg] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  // Recovery check-in state
  const [logs, setLogs] = useState<RecoveryLog[]>([]);
  const [loadingLogs, setLoadingLogs] = useState(false);
  const [savingLog, setSavingLog] = useState(false);
  const [logMsg, setLogMsg] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const [recDate, setRecDate] = useState(todayIso());
  const [sleepHours, setSleepHours] = useState(7.5);
  const [sleepQuality, setSleepQuality] = useState(4);
  const [stressLevel, setStressLevel] = useState(2);
  const [fatigueLevel, setFatigueLevel] = useState(2);
  const [bodyweightKg, setBodyweightKg] = useState<string>("");
  const [soreness, setSoreness] = useState<string[]>([]);
  const [jointMap, setJointMap] = useState<Record<string, JointSeverity>>({});
  const [cardioNote, setCardioNote] = useState("");

  useEffect(() => {
    setTab(initialTab);
  }, [initialTab]);

  useEffect(() => {
    let cancelled = false;
    setLoadingProfile(true);
    api<{ profile?: TrainingProfile } & Partial<TrainingProfile>>("/api/profile/training")
      .then((res) => {
        if (cancelled) return;
        const p = normalizeProfile(res?.profile || res);
        setProfile(p);
        if (p.basics.weight_kg != null && !bodyweightKg) {
          setBodyweightKg(String(p.basics.weight_kg));
        }
      })
      .catch(() => {
        if (!cancelled) setProfile(normalizeProfile(null));
      })
      .finally(() => {
        if (!cancelled) setLoadingProfile(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const loadRecoveryLogs = async () => {
    setLoadingLogs(true);
    try {
      const res = await api<{ items?: any[] }>("/api/recovery/logs?days=14");
      const normalized = (res?.items || []).map(normalizeRecoveryLog);
      setLogs(normalized);
      const todayRow = normalized.find((r) => r.date === recDate);
      if (todayRow) applyLogToForm(todayRow);
    } catch {
      // keep defaults
    } finally {
      setLoadingLogs(false);
    }
  };

  useEffect(() => {
    loadRecoveryLogs();
  }, []);

  const applyLogToForm = (row: RecoveryLog) => {
    setRecDate(row.date);
    setSleepHours(row.sleep_hours ?? 7.5);
    setSleepQuality(row.sleep_quality ?? 3);
    setStressLevel(row.stress_level ?? 3);
    setFatigueLevel(row.fatigue_level ?? 3);
    setBodyweightKg(row.bodyweight_kg != null ? String(row.bodyweight_kg) : "");
    setSoreness(row.soreness || []);
    const jm: Record<string, JointSeverity> = {};
    for (const j of row.joint_discomfort || []) {
      jm[j.joint] = j.severity;
    }
    setJointMap(jm);
    setCardioNote(row.cardio_note || "");
  };

  const muscleSummary = useMemo(() => {
    const counts = { p1: 0, p2: 0, p3: 0, p0: 0, totalSets: 0 };
    for (const m of profile.muscle_priorities) {
      if (m.priority === 1) counts.p1++;
      else if (m.priority === 2) counts.p2++;
      else if (m.priority === 3) counts.p3++;
      else counts.p0++;
      if (m.priority !== 0) counts.totalSets += Number(m.target_weekly_sets) || 0;
    }
    return counts;
  }, [profile.muscle_priorities]);

  const updateMuscle = (muscle: string, patch: Partial<MusclePriorityConfig>) => {
    setProfile((prev) => ({
      ...prev,
      muscle_priorities: prev.muscle_priorities.map((m) => {
        if (m.muscle !== muscle) return m;
        const next = { ...m, ...patch };
        if (patch.priority !== undefined) {
          if (patch.priority === 0) {
            next.target_weekly_sets = 0;
            next.explore_range = [0, 0];
          } else if (m.priority === 0 && patch.target_weekly_sets === undefined) {
            const def = patch.priority === 1 ? 12 : patch.priority === 2 ? 8 : 4;
            next.target_weekly_sets = def;
            next.explore_range = [Math.max(0, def - 2), def + 2];
          }
        }
        return next;
      }),
    }));
  };

  const toggleEquip = (name: string) => {
    const cur = profile.basics.available_equipment || [];
    const next = cur.includes(name) ? cur.filter((x) => x !== name) : [...cur, name];
    setProfile((p) => ({ ...p, basics: { ...p.basics, available_equipment: next } }));
  };

  const saveProfile = async () => {
    setSavingProfile(true);
    setProfileMsg(null);
    try {
      await api("/api/profile/training", {
        method: "PUT",
        body: JSON.stringify({
          basics: profile.basics,
          stage: profile.stage,
          schedule: profile.schedule,
          muscle_priorities: profile.muscle_priorities,
        }),
      });
      invalidateCache("/api/profile");
      invalidateCache("/api/stats/volume-pools");
      invalidateCache("/api/cc/");
      setProfileMsg({ kind: "ok", text: "训练档案与 16 肌群配置已保存" });
      onSaved?.();
    } catch (e: any) {
      setProfileMsg({ kind: "err", text: e?.message || "保存失败" });
    } finally {
      setSavingProfile(false);
    }
  };

  const cycleJoint = (joint: string) => {
    setJointMap((prev) => {
      const cur = prev[joint] || "none";
      const next = SEVERITY_ORDER[(SEVERITY_ORDER.indexOf(cur) + 1) % SEVERITY_ORDER.length];
      const copy = { ...prev };
      if (next === "none") delete copy[joint];
      else copy[joint] = next;
      return copy;
    });
  };

  const toggleSoreness = (m: string) => {
    setSoreness((prev) => (prev.includes(m) ? prev.filter((x) => x !== m) : [...prev, m]));
  };

  const saveRecovery = async () => {
    setSavingLog(true);
    setLogMsg(null);
    const jointList: JointDiscomfortItem[] = Object.entries(jointMap)
      .filter(([, sev]) => sev !== "none")
      .map(([joint, severity]) => ({ joint, severity }));
    try {
      await api("/api/recovery/logs", {
        method: "POST",
        body: JSON.stringify({
          date: recDate,
          sleep_hours: sleepHours,
          sleep_quality: sleepQuality,
          stress_level: stressLevel,
          fatigue_level: fatigueLevel,
          bodyweight_kg: bodyweightKg.trim() ? Number(bodyweightKg) : null,
          soreness,
          joint_discomfort: jointList,
          cardio_note: cardioNote.trim() || null,
        }),
      });
      invalidateCache("/api/recovery");
      invalidateCache("/api/cc/");
      setLogMsg({ kind: "ok", text: `${recDate} 恢复状态已记录` });
      await loadRecoveryLogs();
      onSaved?.();
    } catch (e: any) {
      setLogMsg({ kind: "err", text: e?.message || "保存打卡失败" });
    } finally {
      setSavingLog(false);
    }
  };

  const hasSevereJoint = Object.values(jointMap).some((s) => s === "severe");

  return (
    <div>
      {onBack && (
        <div style={{ display: "flex", alignItems: "center", gap: 10, marginTop: 14, marginBottom: 4 }}>
          <button className="btn-g" style={{ height: 38, padding: "0 14px", fontSize: 13 }} onClick={onBack}>
            <Icon name="arrow-left" size={16} />返回
          </button>
          <span style={{ fontSize: 15, fontWeight: 650 }}>训练档案与恢复基线</span>
        </div>
      )}

      <div className="seg" style={{ marginTop: onBack ? 10 : 4 }}>
        <button className={tab === "profile" ? "on" : ""} onClick={() => setTab("profile")}>
          训练档案 · 16肌群
        </button>
        <button className={tab === "recovery" ? "on" : ""} onClick={() => setTab("recovery")}>
          每日恢复打卡 (10s)
        </button>
      </div>

      {tab === "profile" && (
        <div className="pane">
          {loadingProfile ? (
            <div className="loading">加载训练档案…</div>
          ) : (
            <>
              <div className="slabel">基础体征 BASICS</div>
              <div className="vol-card">
                <div className="vol-form-grid cols-3">
                  <div className="vol-field">
                    <label>年龄</label>
                    <input
                      type="number"
                      className="vol-input num"
                      placeholder="28"
                      value={profile.basics.age ?? ""}
                      onChange={(e) =>
                        setProfile((p) => ({
                          ...p,
                          basics: { ...p.basics, age: e.target.value ? Number(e.target.value) : null },
                        }))
                      }
                    />
                  </div>
                  <div className="vol-field">
                    <label>性别</label>
                    <select
                      className="vol-select"
                      value={profile.basics.sex || "male"}
                      onChange={(e) => setProfile((p) => ({ ...p, basics: { ...p.basics, sex: e.target.value } }))}
                    >
                      <option value="male">男</option>
                      <option value="female">女</option>
                      <option value="other">其他</option>
                    </select>
                  </div>
                  <div className="vol-field">
                    <label>身高 (cm)</label>
                    <input
                      type="number"
                      className="vol-input num"
                      placeholder="175"
                      value={profile.basics.height_cm ?? ""}
                      onChange={(e) =>
                        setProfile((p) => ({
                          ...p,
                          basics: { ...p.basics, height_cm: e.target.value ? Number(e.target.value) : null },
                        }))
                      }
                    />
                  </div>
                  <div className="vol-field">
                    <label>体重 (kg)</label>
                    <input
                      type="number"
                      step="0.1"
                      className="vol-input num"
                      placeholder="72.0"
                      value={profile.basics.weight_kg ?? ""}
                      onChange={(e) =>
                        setProfile((p) => ({
                          ...p,
                          basics: { ...p.basics, weight_kg: e.target.value ? Number(e.target.value) : null },
                        }))
                      }
                    />
                  </div>
                  <div className="vol-field">
                    <label>估计体脂 (%)</label>
                    <input
                      type="number"
                      step="0.5"
                      className="vol-input num"
                      placeholder="16"
                      value={profile.basics.bodyfat_pct ?? ""}
                      onChange={(e) =>
                        setProfile((p) => ({
                          ...p,
                          basics: { ...p.basics, bodyfat_pct: e.target.value ? Number(e.target.value) : null },
                        }))
                      }
                    />
                  </div>
                  <div className="vol-field">
                    <label>健身年限 (年)</label>
                    <input
                      type="number"
                      step="0.5"
                      className="vol-input num"
                      placeholder="2.5"
                      value={profile.basics.training_years ?? ""}
                      onChange={(e) =>
                        setProfile((p) => ({
                          ...p,
                          basics: { ...p.basics, training_years: e.target.value ? Number(e.target.value) : null },
                        }))
                      }
                    />
                  </div>
                </div>

                <div style={{ marginTop: 12 }}>
                  <label style={{ fontSize: 11.5, color: "var(--text-2)", display: "block", marginBottom: 6 }}>
                    训练水平
                  </label>
                  <div className="chips">
                    {LEVEL_OPTIONS.map((lv) => (
                      <button
                        key={lv.code}
                        type="button"
                        className={`chip sm ${profile.basics.level === lv.code ? "on" : ""}`}
                        onClick={() => setProfile((p) => ({ ...p, basics: { ...p.basics, level: lv.code } }))}
                      >
                        {lv.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="togglerow" style={{ marginTop: 12, padding: "12px 14px", borderRadius: 12 }}>
                  <div>
                    <b style={{ fontSize: 13.5 }}>自然训练者</b>
                    <p style={{ fontSize: 11.5 }}>决定单次防垃圾容量上限与恢复优先策略</p>
                  </div>
                  <label className="switch">
                    <input
                      type="checkbox"
                      checked={profile.basics.is_natural !== false}
                      onChange={(e) =>
                        setProfile((p) => ({ ...p, basics: { ...p.basics, is_natural: e.target.checked } }))
                      }
                    />
                    <i />
                  </label>
                </div>

                <div className="vol-field full" style={{ marginTop: 12 }}>
                  <label>慢性伤病 / 关节与恢复影响因素备注</label>
                  <textarea
                    rows={2}
                    className="vol-textarea"
                    placeholder="如：左肩前侧推举易紧绷、久坐下背易累、工作偶有加班熬夜…"
                    value={profile.basics.injury_notes || ""}
                    onChange={(e) =>
                      setProfile((p) => ({ ...p, basics: { ...p.basics, injury_notes: e.target.value } }))
                    }
                  />
                </div>
              </div>

              <div className="slabel">训练阶段与营养 STAGE & NUTRITION</div>
              <div className="vol-card">
                <div className="chips" style={{ marginBottom: 12 }}>
                  {PHASE_OPTIONS.map((ph) => (
                    <button
                      key={ph.code}
                      type="button"
                      className={`chip sm ${profile.stage.phase === ph.code ? "on" : ""}`}
                      onClick={() => setProfile((p) => ({ ...p, stage: { ...p.stage, phase: ph.code } }))}
                    >
                      {ph.label}
                    </button>
                  ))}
                </div>
                <div className="vol-form-grid">
                  <div className="vol-field">
                    <label>日均热量 (kcal)</label>
                    <input
                      type="number"
                      className="vol-input num"
                      placeholder="2400"
                      value={profile.stage.calories_kcal ?? ""}
                      onChange={(e) =>
                        setProfile((p) => ({
                          ...p,
                          stage: { ...p.stage, calories_kcal: e.target.value ? Number(e.target.value) : null },
                        }))
                      }
                    />
                  </div>
                  <div className="vol-field">
                    <label>体重变化趋势</label>
                    <input
                      className="vol-input"
                      placeholder="如：平稳 / 每周+0.2kg"
                      value={profile.stage.weight_trend || ""}
                      onChange={(e) =>
                        setProfile((p) => ({ ...p, stage: { ...p.stage, weight_trend: e.target.value } }))
                      }
                    />
                  </div>
                  <div className="vol-field">
                    <label>日均蛋白质 (g)</label>
                    <input
                      type="number"
                      className="vol-input num"
                      placeholder="140"
                      value={profile.stage.protein_g ?? ""}
                      onChange={(e) =>
                        setProfile((p) => ({
                          ...p,
                          stage: { ...p.stage, protein_g: e.target.value ? Number(e.target.value) : null },
                        }))
                      }
                    />
                  </div>
                  <div className="vol-field">
                    <label>日均碳水 (g)</label>
                    <input
                      type="number"
                      className="vol-input num"
                      placeholder="280"
                      value={profile.stage.carbs_g ?? ""}
                      onChange={(e) =>
                        setProfile((p) => ({
                          ...p,
                          stage: { ...p.stage, carbs_g: e.target.value ? Number(e.target.value) : null },
                        }))
                      }
                    />
                  </div>
                </div>
              </div>

              <div className="slabel">时间主权与分化节奏 SCHEDULE</div>
              <div className="vol-card">
                <div className="chips" style={{ marginBottom: 12 }}>
                  {SPLIT_PRESETS.map((sp) => (
                    <button
                      key={sp.label}
                      type="button"
                      className={`chip sm ${profile.schedule.split_label === sp.label ? "on" : ""}`}
                      onClick={() =>
                        setProfile((p) => ({
                          ...p,
                          schedule: {
                            ...p.schedule,
                            split_label: sp.label,
                            train_days: sp.train,
                            rest_days: sp.rest,
                            days_per_week: sp.dpw,
                          },
                        }))
                      }
                    >
                      {sp.label}
                    </button>
                  ))}
                </div>

                <div className="vol-form-grid cols-3" style={{ marginBottom: 14 }}>
                  <div className="vol-field">
                    <label>循环训练日</label>
                    <input
                      type="number"
                      min={1}
                      max={7}
                      className="vol-input num"
                      value={profile.schedule.train_days ?? 4}
                      onChange={(e) => {
                        const td = Math.max(1, Math.min(7, Number(e.target.value) || 4));
                        const rd = profile.schedule.rest_days ?? 1;
                        setProfile((p) => ({
                          ...p,
                          schedule: { ...p.schedule, train_days: td, split_label: `${td}练${rd}休` },
                        }));
                      }}
                    />
                  </div>
                  <div className="vol-field">
                    <label>循环休息日</label>
                    <input
                      type="number"
                      min={0}
                      max={4}
                      className="vol-input num"
                      value={profile.schedule.rest_days ?? 1}
                      onChange={(e) => {
                        const rd = Math.max(0, Math.min(4, Number(e.target.value) || 0));
                        const td = profile.schedule.train_days ?? 4;
                        setProfile((p) => ({
                          ...p,
                          schedule: { ...p.schedule, rest_days: rd, split_label: `${td}练${rd}休` },
                        }));
                      }}
                    />
                  </div>
                  <div className="vol-field">
                    <label>每周可练天数</label>
                    <input
                      type="number"
                      min={1}
                      max={7}
                      className="vol-input num"
                      value={profile.schedule.days_per_week ?? 5}
                      onChange={(e) =>
                        setProfile((p) => ({
                          ...p,
                          schedule: { ...p.schedule, days_per_week: Math.max(1, Math.min(7, Number(e.target.value) || 4)) },
                        }))
                      }
                    />
                  </div>
                </div>

                <div className="slider-row">
                  <div className="slider-head">
                    <b>单次时长预算</b>
                    <span className="val num">{profile.schedule.session_duration_cap_min ?? 60} min</span>
                  </div>
                  <input
                    type="range"
                    min={30}
                    max={120}
                    step={5}
                    value={profile.schedule.session_duration_cap_min ?? 60}
                    onChange={(e) =>
                      setProfile((p) => ({
                        ...p,
                        schedule: { ...p.schedule, session_duration_cap_min: Number(e.target.value) },
                      }))
                    }
                    style={{
                      background: `linear-gradient(90deg, var(--accent) ${Math.round(
                        (((profile.schedule.session_duration_cap_min ?? 60) - 30) / 90) * 100,
                      )}%, #26262b 0%)`,
                    }}
                  />
                </div>

                <div className="slider-row" style={{ marginTop: 10 }}>
                  <div className="slider-head">
                    <b>
                      单次正式工作组软上限 <span className="slider-note">推荐 16–18 组</span>
                    </b>
                    <span className="val num">{profile.schedule.session_working_sets_cap ?? 18} 组</span>
                  </div>
                  <input
                    type="range"
                    min={10}
                    max={24}
                    step={1}
                    value={profile.schedule.session_working_sets_cap ?? 18}
                    onChange={(e) =>
                      setProfile((p) => ({
                        ...p,
                        schedule: { ...p.schedule, session_working_sets_cap: Number(e.target.value) },
                      }))
                    }
                    style={{
                      background: `linear-gradient(90deg, var(--accent) ${Math.round(
                        (((profile.schedule.session_working_sets_cap ?? 18) - 10) / 14) * 100,
                      )}%, #26262b 0%)`,
                    }}
                  />
                </div>

                <div className="vol-field full" style={{ marginTop: 12 }}>
                  <label>可用器械清单（用于 Prompt 导出与周期合规核查）</label>
                  <div className="chips" style={{ marginTop: 4 }}>
                    {EQUIPMENT_LIST.map((eq) => (
                      <button
                        key={eq}
                        type="button"
                        className={`chip sm ${(profile.basics.available_equipment || []).includes(eq) ? "on" : ""}`}
                        onClick={() => toggleEquip(eq)}
                      >
                        {eq}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <div className="slabel">
                16 解剖肌群优先级与周容量试运行目标
                <span className="slabel-extra num">合计 {muscleSummary.totalSets} 组/周</span>
              </div>

              <div className="vol-note-banner">
                <Icon name="info" size={16} style={{ color: "var(--accent)", marginTop: 1 }} />
                <span>
                  <b>个体试运行估计</b>：下方周目标组数与探索区间 `[min, max]` 仅为初始试运行起点，不代表个人真实 MRV 峰值；建议固定执行 3–4 个周期后按实际力量进展与恢复反馈微调。
                </span>
              </div>

              <div className="vol-kpis cols-4" style={{ marginBottom: 14, marginTop: 0 }}>
                <div className="vol-kpi">
                  <div className="vol-kpi-k">一级重点</div>
                  <div className="vol-kpi-v acc num">{muscleSummary.p1}</div>
                </div>
                <div className="vol-kpi">
                  <div className="vol-kpi-k">二级持续</div>
                  <div className="vol-kpi-v warn num">{muscleSummary.p2}</div>
                </div>
                <div className="vol-kpi">
                  <div className="vol-kpi-k">三级补充</div>
                  <div className="vol-kpi-v num">{muscleSummary.p3}</div>
                </div>
                <div className="vol-kpi">
                  <div className="vol-kpi-k">周直接总组</div>
                  <div className="vol-kpi-v num">
                    {muscleSummary.totalSets}
                    <small>组</small>
                  </div>
                </div>
              </div>

              <div className="vol-card">
                {MUSCLE_ZONES.map((zone) => (
                  <div key={zone.label}>
                    <div className="vol-zone-head">
                      <span>{zone.label}</span>
                      <span className="num">
                        {profile.muscle_priorities
                          .filter((m) => zone.muscles.includes(m.muscle) && m.priority !== 0)
                          .reduce((s, m) => s + (Number(m.target_weekly_sets) || 0), 0)}{" "}
                        组/周
                      </span>
                    </div>
                    {zone.muscles.map((muscleName) => {
                      const row =
                        profile.muscle_priorities.find((m) => m.muscle === muscleName) ||
                        defaultPriorityItem(muscleName);
                      return (
                        <div key={muscleName} className={`vol-mp-row p${row.priority}`}>
                          <div className="vol-mp-top">
                            <span className="vol-mp-name">{row.muscle}</span>
                            <div className="vol-prio-pills">
                              {(
                                [
                                  [1, "一级"],
                                  [2, "二级"],
                                  [3, "三级"],
                                  [0, "放弃"],
                                ] as [MusclePriorityLevel, string][]
                              ).map(([lvl, text]) => (
                                <button
                                  key={lvl}
                                  type="button"
                                  className={`vol-prio-pill ${row.priority === lvl ? `on-${lvl}` : ""}`}
                                  onClick={() => updateMuscle(row.muscle, { priority: lvl })}
                                >
                                  {text}
                                </button>
                              ))}
                            </div>
                          </div>

                          {row.priority !== 0 && (
                            <div className="vol-mp-bottom">
                              <div style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                                <span>周目标</span>
                                <div className="vol-stepper">
                                  <button
                                    type="button"
                                    onClick={() =>
                                      updateMuscle(row.muscle, {
                                        target_weekly_sets: Math.max(0, row.target_weekly_sets - 1),
                                      })
                                    }
                                  >
                                    −
                                  </button>
                                  <span className="num">{row.target_weekly_sets}</span>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      updateMuscle(row.muscle, {
                                        target_weekly_sets: Math.min(30, row.target_weekly_sets + 1),
                                      })
                                    }
                                  >
                                    +
                                  </button>
                                </div>
                              </div>

                              <div className="vol-range-pair">
                                <span>探索区间</span>
                                <input
                                  type="number"
                                  min={0}
                                  max={30}
                                  className="vol-range-input num"
                                  value={row.explore_range[0]}
                                  onChange={(e) =>
                                    updateMuscle(row.muscle, {
                                      explore_range: [Number(e.target.value) || 0, row.explore_range[1]],
                                    })
                                  }
                                />
                                <span>–</span>
                                <input
                                  type="number"
                                  min={0}
                                  max={30}
                                  className="vol-range-input num"
                                  value={row.explore_range[1]}
                                  onChange={(e) =>
                                    updateMuscle(row.muscle, {
                                      explore_range: [row.explore_range[0], Number(e.target.value) || 0],
                                    })
                                  }
                                />
                                <span>组</span>
                              </div>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                ))}
              </div>

              {profileMsg && <div className={profileMsg.kind === "ok" ? "ok" : "err"}>{profileMsg.text}</div>}

              <div className="cta-bar" style={{ marginTop: 18 }}>
                <button className="btn-p" onClick={saveProfile} disabled={savingProfile}>
                  <Icon name="save" size={16} />
                  {savingProfile ? "保存中…" : "保存训练档案与 16 肌群配置"}
                </button>
              </div>
            </>
          )}
        </div>
      )}

      {tab === "recovery" && (
        <div className="pane">
          <div className="vol-note-banner" style={{ marginTop: 14 }}>
            <Icon name="flame" size={16} style={{ color: "var(--accent)", marginTop: 1 }} />
            <span>
              休息与恢复优先于训练。10 秒打卡将同步用于导出 Prompt 上下文、战况室就绪度及 3–4 周期动态调容诊断。
            </span>
          </div>

          <div className="vol-card">
            <div className="vol-form-grid" style={{ marginBottom: 14 }}>
              <div className="vol-field">
                <label>打卡日期</label>
                <input
                  type="date"
                  className="vol-input num"
                  value={recDate}
                  onChange={(e) => {
                    const nextDate = e.target.value;
                    setRecDate(nextDate);
                    const found = logs.find((l) => l.date === nextDate);
                    if (found) applyLogToForm(found);
                  }}
                />
              </div>
              <div className="vol-field">
                <label>当日晨重 (kg · 可选)</label>
                <input
                  type="number"
                  step="0.1"
                  className="vol-input num"
                  placeholder="72.5"
                  value={bodyweightKg}
                  onChange={(e) => setBodyweightKg(e.target.value)}
                />
              </div>
            </div>

            <div className="slider-row">
              <div className="slider-head">
                <b>昨夜睡眠时长</b>
                <span className="val num">{sleepHours.toFixed(1)} h</span>
              </div>
              <input
                type="range"
                min={3}
                max={11}
                step={0.5}
                value={sleepHours}
                onChange={(e) => setSleepHours(Number(e.target.value))}
                style={{
                  background: `linear-gradient(90deg, var(--accent) ${Math.round(((sleepHours - 3) / 8) * 100)}%, #26262b 0%)`,
                }}
              />
            </div>

            <div style={{ marginTop: 14 }}>
              <label style={{ fontSize: 12, color: "var(--text-2)", fontWeight: 600 }}>睡眠质量 (1–5)</label>
              <div className="vol-scale">
                {[1, 2, 3, 4, 5].map((n) => (
                  <button
                    key={n}
                    type="button"
                    className={`vol-scale-btn ${sleepQuality === n ? (n <= 2 ? "on-warn" : "on") : ""}`}
                    onClick={() => setSleepQuality(n)}
                  >
                    <b className="num">{n}</b>
                    <span>{QUALITY_LABELS[n]}</span>
                  </button>
                ))}
              </div>
            </div>

            <div style={{ marginTop: 14 }}>
              <label style={{ fontSize: 12, color: "var(--text-2)", fontWeight: 600 }}>工作 / 生活压力 (1–5)</label>
              <div className="vol-scale">
                {[1, 2, 3, 4, 5].map((n) => (
                  <button
                    key={n}
                    type="button"
                    className={`vol-scale-btn ${
                      stressLevel === n ? (n >= 4 ? "on-danger" : n === 3 ? "on-warn" : "on") : ""
                    }`}
                    onClick={() => setStressLevel(n)}
                  >
                    <b className="num">{n}</b>
                    <span>{STRESS_LABELS[n]}</span>
                  </button>
                ))}
              </div>
            </div>

            <div style={{ marginTop: 14 }}>
              <label style={{ fontSize: 12, color: "var(--text-2)", fontWeight: 600 }}>全身疲劳感 (1–5)</label>
              <div className="vol-scale">
                {[1, 2, 3, 4, 5].map((n) => (
                  <button
                    key={n}
                    type="button"
                    className={`vol-scale-btn ${
                      fatigueLevel === n ? (n >= 4 ? "on-danger" : n === 3 ? "on-warn" : "on") : ""
                    }`}
                    onClick={() => setFatigueLevel(n)}
                  >
                    <b className="num">{n}</b>
                    <span>{FATIGUE_LABELS[n]}</span>
                  </button>
                ))}
              </div>
            </div>

            <div style={{ marginTop: 16 }}>
              <label style={{ fontSize: 12, color: "var(--text-2)", fontWeight: 600 }}>
                肌肉酸痛部位 <span style={{ color: "var(--text-3)", fontWeight: 400 }}>（可多选）</span>
              </label>
              <div className="chips" style={{ marginTop: 6 }}>
                {VOLUME_POOL_MUSCLES.map((m) => (
                  <button
                    key={m}
                    type="button"
                    className={`chip sm ${soreness.includes(m) ? "on-sore on" : ""}`}
                    onClick={() => toggleSoreness(m)}
                  >
                    {m}
                  </button>
                ))}
              </div>
            </div>

            <div style={{ marginTop: 16 }}>
              <label style={{ fontSize: 12, color: "var(--text-2)", fontWeight: 600 }}>
                肌腱 / 关节不适{" "}
                <span style={{ color: "var(--text-3)", fontWeight: 400 }}>
                  （点按切换：无 → 轻微紧绷 → 明显不适 → 持续疼痛）
                </span>
              </label>
              <div className="vol-joint-grid">
                {JOINTS.map((j) => {
                  const sev = jointMap[j] || "none";
                  return (
                    <button
                      key={j}
                      type="button"
                      className={`vol-joint-chip ${sev !== "none" ? sev : ""}`}
                      onClick={() => cycleJoint(j)}
                    >
                      <span>{j}</span>
                      {sev !== "none" && <span style={{ fontSize: 10.5 }}>· {SEVERITY_LABEL[sev]}</span>}
                    </button>
                  );
                })}
              </div>
              {hasSevereJoint && (
                <div className="vol-note-banner danger" style={{ marginTop: 10, marginBottom: 0 }}>
                  <span>
                    已标记持续关节/肌腱疼痛：建议立即避开诱发轨迹或安排主动恢复；若连续 ≥2 轮周期持续疼痛，请及时接受运动康复或医疗专业评估。
                  </span>
                </div>
              )}
            </div>

            <div className="vol-field full" style={{ marginTop: 14 }}>
              <label>当日额外有氧 / 备注（可选）</label>
              <input
                className="vol-input"
                placeholder="如：快走 40 分钟 / 超猩搏击课"
                value={cardioNote}
                onChange={(e) => setCardioNote(e.target.value)}
              />
            </div>

            {logMsg && <div className={logMsg.kind === "ok" ? "ok" : "err"}>{logMsg.text}</div>}

            <button
              className="btn-p"
              style={{ marginTop: 14, height: 46 }}
              onClick={saveRecovery}
              disabled={savingLog}
            >
              <Icon name="check" size={16} />
              {savingLog ? "保存中…" : `保存 ${recDate} 恢复打卡`}
            </button>
          </div>

          <div className="slabel">
            近 14 天恢复记录 RECENT LOGS
            <span className="slabel-extra num">{logs.length} 天</span>
          </div>
          {loadingLogs && logs.length === 0 && <div className="loading">加载中…</div>}
          {!loadingLogs && logs.length === 0 && (
            <div className="vol-card calm" style={{ textAlign: "center", color: "var(--text-3)", fontSize: 13 }}>
              暂无打卡记录，完成上方今日 10 秒打卡即可开始追踪恢复趋势
            </div>
          )}
          {logs.map((item) => (
            <div key={item.date} className="vol-rec-row" onClick={() => applyLogToForm(item)}>
              <div>
                <div className="num" style={{ fontSize: 13.5, fontWeight: 650 }}>
                  {item.date}
                  {item.bodyweight_kg ? (
                    <span style={{ color: "var(--text-3)", marginLeft: 8, fontWeight: 500 }}>
                      {item.bodyweight_kg}kg
                    </span>
                  ) : null}
                </div>
                <div style={{ fontSize: 12, color: "var(--text-3)", marginTop: 3 }} className="num">
                  睡眠 {item.sleep_hours ?? "—"}h (Q{item.sleep_quality ?? "—"}) · 压力 {item.stress_level ?? "—"} ·
                  疲劳 {item.fatigue_level ?? "—"}
                </div>
              </div>
              <div style={{ display: "flex", gap: 4, flexWrap: "wrap", justifyContent: "flex-end" }}>
                {(item.joint_discomfort || []).map((jd, idx) => (
                  <span
                    key={idx}
                    className={`vol-badge ${jd.severity === "severe" ? "danger" : "warn"}`}
                  >
                    {jd.joint}·{SEVERITY_LABEL[jd.severity]}
                  </span>
                ))}
                {(item.joint_discomfort || []).length === 0 && (
                  <span className="vol-badge acc">关节良好</span>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export default TrainingProfileView;
