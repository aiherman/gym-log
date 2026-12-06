/**
 * 超猩数据分批同步服务：每次调用处理 N 个 session（避开 50 subrequest 限制）
 */
import type { D1PreparedStatement, Env } from "../env";
import { invalidateAllAnalyticsCache, invalidateUserAnalyticsCache } from "../lib/analytics-cache";
import { decryptSmcToken } from "../lib/auth";
import { batchChunked } from "../lib/db";
import {
  CATEGORY_ENUM,
  EQUIPMENT_ENUM,
  MOVEMENT_ENUM,
  MUSCLE_ENUM,
  extractJson,
  extractText,
  parseInterval,
  parsePlanTitle,
} from "../lib/domain";
import { clearExerciseEnumCache } from "../routes/exercises";

const SMC_BASE = "https://ai-cli.supermonkey.com.cn";
const SMC_UA = "gymlog/1.0";
const LLM_MODEL = "@cf/qwen/qwen3-30b-a3b-fp8";

function resolveImgProxyBase(env: Env): string {
  const raw = (env.IMG_PROXY_BASE || "").trim();
  if (!raw) return "";
  return raw.endsWith("/") ? raw : raw + "/";
}

const LIST_BATCH_SIZE = 6;
const DETAIL_CONCURRENCY = 10;
const MAX_EXTERNAL_FETCHES_PER_STEP = 25;
const MAX_DETAIL_FETCHES_PER_STEP = 25;
const MAX_SESSIONS_INSERTED_PER_STEP = 30;
const MAX_CHECKED_PER_STEP = 200;

export interface PendingSyncItem {
  trainingId: number;
  orderType: number;
  orderId: string | null;
  raw: any;
}

export interface SyncProgressState {
  phase: "listing" | "processing";
  months_total: number;
  months_done: number;
  months_pending: string[];
  tids_pending: PendingSyncItem[];
  tids_done: number;
  tids_total: number;
  new_sessions: number;
  updated_sessions: number;
  new_exercises: number;
  started_at: string;
}

export function publicProgress(prog: SyncProgressState | null) {
  if (!prog) return null;
  return {
    phase: prog.phase,
    months_total: prog.months_total,
    months_done: prog.months_done,
    tids_done: prog.tids_done,
    tids_total: prog.tids_total,
    tids_pending_count: Array.isArray(prog.tids_pending) ? prog.tids_pending.length : 0,
    new_sessions: prog.new_sessions,
    updated_sessions: prog.updated_sessions,
    new_exercises: prog.new_exercises,
    started_at: prog.started_at,
  };
}

async function smcFetch(path: string, body: unknown, token: string): Promise<any> {
  const resp = await fetch(SMC_BASE + path, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "client-id": "gymlog-worker",
      "content-type": "application/json",
      "User-Agent": SMC_UA,
      Accept: "application/json",
    },
    body: JSON.stringify(body),
  });
  if (resp.status === 429) throw new Error("smc_rate_limit");
  if (!resp.ok) throw new Error(`smc api ${path} http ${resp.status}`);
  return resp.json();
}

async function smcGet(path: string, token: string): Promise<any> {
  const resp = await fetch(SMC_BASE + path, {
    headers: {
      Authorization: `Bearer ${token}`,
      "client-id": "gymlog-worker",
      "User-Agent": SMC_UA,
      Accept: "application/json",
    },
  });
  if (!resp.ok) throw new Error(`smc api ${path} http ${resp.status}`);
  return resp.json();
}

export async function smcWhoAmI(token: string): Promise<any> {
  const d = await smcGet("/auth/whoami", token);
  if (d.code !== 0) throw new Error(d.msg || "whoami failed");
  return d.data;
}

export async function startSync(env: Env, userId: string, kind: "full" | "incremental"): Promise<any> {
  const running = await env.DB.prepare(
    "SELECT id FROM sync_jobs WHERE user_id=? AND status='running' ORDER BY id DESC LIMIT 1",
  ).bind(userId).first<{ id: number }>();
  if (running) return getProgress(env, running.id);

  const months = generateMonths(kind);
  const jobRes = await env.DB.prepare(
    "INSERT INTO sync_jobs (user_id, kind, status) VALUES (?, ?, 'running') RETURNING id",
  ).bind(userId, kind).first<{ id: number }>();
  const jobId = jobRes!.id;

  const initProg: SyncProgressState = {
    phase: "listing",
    months_total: months.length,
    months_done: 0,
    months_pending: months,
    tids_pending: [],
    tids_done: 0,
    tids_total: 0,
    new_sessions: 0,
    updated_sessions: 0,
    new_exercises: 0,
    started_at: new Date().toISOString(),
  };
  await setProgress(env, jobId, initProg);

  return { job_id: jobId, status: "running", done: false, progress: publicProgress(initProg) };
}

export async function stepSync(env: Env, userId: string, jobId: number): Promise<any> {
  const job = await env.DB.prepare("SELECT id, user_id, kind, status FROM sync_jobs WHERE id=? AND user_id=?")
    .bind(jobId, userId).first<{ id: number; user_id: string; kind: string; status: string }>();
  if (!job) return { error: "job_not_found", status: 404 };
  if (job.status !== "running") {
    return { done: true, status: job.status, progress: publicProgress(await readProgress(env, jobId)) };
  }

  const cred = await env.DB.prepare("SELECT ciphertext, iv FROM smc_credentials WHERE user_id=?")
    .bind(userId).first<{ ciphertext: string; iv: string }>();
  if (!cred) return await failJob(env, jobId, "smc_not_bound");

  const smcToken = await decryptSmcToken(cred.ciphertext, cred.iv, env.SMC_TOKEN_KEY);
  const prog = (await readProgress(env, jobId)) as SyncProgressState | null;
  if (!prog) return await failJob(env, jobId, "missing_progress");

  let externalFetchesUsed = 0;

  try {
    if (prog.phase === "listing") {
      const chunk = prog.months_pending.splice(0, LIST_BATCH_SIZE);
      if (chunk.length > 0) {
        const monthResults = await Promise.all(
          chunk.map((m) => smcFetch("/training-records/queryList", { date: m }, smcToken)),
        );
        externalFetchesUsed += chunk.length;

        let emptyStreak = 0;
        for (let i = 0; i < chunk.length; i++) {
          const m = chunk[i];
          const d = monthResults[i];
          if (d.code !== 0) throw new Error(`queryList ${m}: ${d.msg}`);
          const list = (d.data?.list || []) as any[];
          prog.months_done++;
          if (list.length === 0) {
            emptyStreak++;
            if (job.kind === "full" && emptyStreak >= 3 && prog.tids_pending.length > 0) {
              prog.months_pending = [];
              break;
            }
          } else {
            emptyStreak = 0;
            for (const r of list) {
              prog.tids_pending.push({
                trainingId: r.trainingId,
                orderType: r.orderType,
                orderId: r.orderId || null,
                raw: r,
              });
            }
          }
        }
      }

      prog.tids_total = prog.tids_pending.length + prog.tids_done;
      if (prog.months_pending.length === 0) {
        prog.phase = "processing";
      } else {
        await setProgress(env, jobId, prog);
        return { done: false, progress: publicProgress(prog) };
      }
    }

    if (prog.phase === "processing") {
      let detailFetchesRemaining = Math.min(
        MAX_DETAIL_FETCHES_PER_STEP,
        Math.max(0, MAX_EXTERNAL_FETCHES_PER_STEP - externalFetchesUsed),
      );
      let insertsRemaining = MAX_SESSIONS_INSERTED_PER_STEP;
      let checkedInStep = 0;
      const seenInStep = new Set<number>();

      interface ProcessCandidate {
        item: PendingSyncItem;
        needsReplace: boolean;
        needsDetail: boolean;
      }
      const toProcess: ProcessCandidate[] = [];

      // 先查库过滤已存在的场次，再按预算拉取外部 detail，消除增量同步中的无效外部请求
      while (
        prog.tids_pending.length > 0 &&
        checkedInStep < MAX_CHECKED_PER_STEP &&
        insertsRemaining > 0
      ) {
        const peekCount = Math.min(50, prog.tids_pending.length, MAX_CHECKED_PER_STEP - checkedInStep);
        const peek = prog.tids_pending.slice(0, peekCount);
        const uniqueIds = Array.from(new Set(peek.map((t) => t.trainingId)));

        const existingMap = new Map<number, number>();
        if (uniqueIds.length > 0) {
          const ph = uniqueIds.map(() => "?").join(",");
          const existingRows = await env.DB.prepare(
            `SELECT training_id, has_detail FROM sessions WHERE user_id=? AND training_id IN (${ph})`,
          ).bind(userId, ...uniqueIds).all<{ training_id: number; has_detail: number }>();
          for (const r of existingRows.results || []) {
            existingMap.set(r.training_id, r.has_detail);
          }
        }

        let consumed = 0;
        let hitBudget = false;
        for (const item of peek) {
          if (seenInStep.has(item.trainingId)) {
            consumed++;
            checkedInStep++;
            prog.tids_done++;
            continue;
          }

          const existingHasDetail = existingMap.get(item.trainingId);
          const exists = existingHasDetail !== undefined;
          const needsDetail = item.orderType === 20;

          if (exists && (existingHasDetail === 1 || !needsDetail)) {
            seenInStep.add(item.trainingId);
            consumed++;
            checkedInStep++;
            prog.tids_done++;
            continue;
          }

          if (insertsRemaining <= 0 || (needsDetail && detailFetchesRemaining <= 0)) {
            hitBudget = true;
            break;
          }

          seenInStep.add(item.trainingId);
          consumed++;
          checkedInStep++;
          insertsRemaining--;
          if (needsDetail) detailFetchesRemaining--;
          toProcess.push({ item, needsReplace: exists, needsDetail });
        }

        prog.tids_pending.splice(0, consumed);
        if (hitBudget) break;
      }

      let newInStep = 0;
      let updatedInStep = 0;

      if (toProcess.length > 0) {
        const detailByTid = new Map<number, any>();
        const needDetails = toProcess.filter((p) => p.needsDetail);
        for (let i = 0; i < needDetails.length; i += DETAIL_CONCURRENCY) {
          const chunk = needDetails.slice(i, i + DETAIL_CONCURRENCY);
          await Promise.all(
            chunk.map(async ({ item }) => {
              try {
                const body: Record<string, unknown> = { orderType: item.orderType, trainingId: item.trainingId };
                if (item.orderId) body.orderId = item.orderId;
                const d = await smcFetch("/training-records/queryPersonalDetail", body, smcToken);
                if (d.code === 0 && d.data) {
                  detailByTid.set(item.trainingId, d.data);
                }
              } catch {
                // 单条 detail 失败不阻塞整批
              }
            }),
          );
        }

        const motionIds = new Set<number>();
        const detailsForEnsure: { detail: any | null }[] = [];
        for (const d of detailByTid.values()) {
          collectMotionIds(d, motionIds);
          detailsForEnsure.push({ detail: d });
        }
        prog.new_exercises += await ensureExercises(env, motionIds, detailsForEnsure);

        const replaceTids: number[] = [];
        const itemsToInsert: SessionInsertInput[] = [];
        for (const p of toProcess) {
          const detail = p.needsDetail ? (detailByTid.get(p.item.trainingId) ?? null) : null;
          if (p.needsReplace) {
            if (!detail) {
              prog.tids_done++;
              continue;
            }
            replaceTids.push(p.item.trainingId);
            itemsToInsert.push({ rec: p.item.raw, detail, isUpdate: true });
          } else {
            itemsToInsert.push({ rec: p.item.raw, detail, isUpdate: false });
          }
          prog.tids_done++;
        }

        if (replaceTids.length > 0) {
          await batchChunked(
            env.DB,
            replaceTids.map((tid) =>
              env.DB.prepare("DELETE FROM sessions WHERE user_id=? AND training_id=?").bind(userId, tid),
            ),
          );
        }

        if (itemsToInsert.length > 0) {
          const counts = await insertSessionsBatch(env, userId, itemsToInsert);
          newInStep = counts.insertedNew;
          updatedInStep = counts.insertedUpdated;
          prog.new_sessions += newInStep;
          prog.updated_sessions += updatedInStep;
        }
      }

      if (newInStep > 0 || updatedInStep > 0) {
        await invalidateUserAnalyticsCache(env, userId);
      }

      await setProgress(env, jobId, prog);

      if (prog.tids_pending.length === 0) {
        await env.DB.batch([
          env.DB.prepare(
            `UPDATE sync_jobs SET status='success', finished_at=datetime('now'),
               months_scanned=?, new_sessions=?, updated_sessions=?, new_exercises=? WHERE id=?`,
          ).bind(prog.months_done, prog.new_sessions, prog.updated_sessions, prog.new_exercises, jobId),
          env.DB.prepare("UPDATE smc_credentials SET last_used_at=? WHERE user_id=?")
            .bind(Date.now(), userId),
        ]);
        return { done: true, status: "success", progress: publicProgress(prog) };
      }
      return { done: false, progress: publicProgress(prog) };
    }
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e);
    return await failJob(env, jobId, msg);
  }

  return { done: false, progress: publicProgress(prog) };
}

async function failJob(env: Env, jobId: number, msg: string) {
  await env.DB.prepare(
    "UPDATE sync_jobs SET status='failed', finished_at=datetime('now'), error=? WHERE id=?",
  ).bind(msg, jobId).run();
  return { done: true, status: "failed", error: msg };
}

async function getProgress(env: Env, jobId: number) {
  const job = await env.DB.prepare(
    "SELECT id, kind, status, started_at, finished_at, new_sessions, updated_sessions, new_exercises FROM sync_jobs WHERE id=?",
  ).bind(jobId).first<any>();
  const rawProg = (await readProgress(env, jobId)) as SyncProgressState | null;
  return {
    job_id: jobId,
    status: job.status,
    done: job.status !== "running",
    progress: publicProgress(rawProg),
    stats: job,
  };
}

async function setProgress(env: Env, jobId: number, prog: unknown) {
  await env.DB.prepare(
    "INSERT INTO sync_job_progress (job_id, data) VALUES (?, ?) ON CONFLICT(job_id) DO UPDATE SET data=excluded.data",
  ).bind(jobId, JSON.stringify(prog)).run();
}

export async function readProgress(env: Env, jobId: number): Promise<any> {
  const r = await env.DB.prepare("SELECT data FROM sync_job_progress WHERE job_id=?").bind(jobId).first<{ data: string }>();
  if (!r) return null;
  try {
    return JSON.parse(r.data);
  } catch {
    return null;
  }
}

function generateMonths(kind: "full" | "incremental"): string[] {
  const now = new Date();
  const months: string[] = [];
  if (kind === "full") {
    const START_Y = 2024;
    const START_M = 1;
    for (let y = START_Y; y <= now.getUTCFullYear(); y++) {
      const mMax = y === now.getUTCFullYear() ? now.getUTCMonth() + 1 : 12;
      for (let m = y === START_Y ? START_M : 1; m <= mMax; m++) {
        months.push(`${y}-${String(m).padStart(2, "0")}`);
      }
    }
    months.reverse();
  } else {
    const cur = new Date(now.getFullYear(), now.getMonth(), 1);
    for (let i = 0; i < 2; i++) {
      const d = new Date(cur.getFullYear(), cur.getMonth() - i, 1);
      months.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`);
    }
  }
  return months;
}

function collectMotionIds(o: unknown, into: Set<number>) {
  if (o && typeof o === "object") {
    if (Array.isArray(o)) {
      for (const it of o) collectMotionIds(it, into);
    } else {
      const obj = o as Record<string, unknown>;
      if (typeof obj.motionId === "number") into.add(obj.motionId);
      for (const v of Object.values(obj)) collectMotionIds(v, into);
    }
  }
}

function collectMotions(o: unknown, into: Map<number, any>) {
  if (o && typeof o === "object") {
    if (Array.isArray(o)) {
      for (const it of o) collectMotions(it, into);
    } else {
      const obj = o as Record<string, any>;
      if (obj.motionId && obj.motionName && !into.has(obj.motionId)) into.set(obj.motionId, obj);
      for (const v of Object.values(obj)) collectMotions(v, into);
    }
  }
}

async function ensureExercises(env: Env, motionIds: Set<number>, details: { detail: any | null }[]): Promise<number> {
  if (motionIds.size === 0) return 0;
  const ids = [...motionIds];
  const known = new Set<number>();

  const queryStmts: D1PreparedStatement[] = [];
  for (let i = 0; i < ids.length; i += 90) {
    const chunk = ids.slice(i, i + 90);
    const placeholders = chunk.map(() => "?").join(",");
    queryStmts.push(
      env.DB.prepare(`SELECT motion_id FROM exercises WHERE motion_id IN (${placeholders})`).bind(...chunk),
    );
  }
  const existingBatches = await batchChunked<{ motion_id: number }>(env.DB, queryStmts);
  for (const res of existingBatches) {
    for (const r of res.results || []) known.add(r.motion_id);
  }

  const missing = ids.filter((id) => !known.has(id));
  if (missing.length === 0) return 0;

  const motionMap = new Map<number, any>();
  for (const { detail } of details) if (detail) collectMotions(detail, motionMap);

  const imgProxyBase = resolveImgProxyBase(env);
  const insertStmts: D1PreparedStatement[] = [];
  for (const mid of missing) {
    const m = motionMap.get(mid);
    if (!m) continue;
    const imgOrigin = m.image || null;
    const imgProxy = imgOrigin
      ? (imgProxyBase
          ? imgProxyBase + String(imgOrigin).replace(/^https?:\/\/[^/]+\/smartapp\/personal_motion\//, "")
          : String(imgOrigin))
      : null;
    insertStmts.push(
      env.DB.prepare(
        `INSERT OR IGNORE INTO exercises (motion_id, name, image_origin, image, unit, root_id, total_occurrences, first_seen_date, last_seen_date)
         VALUES (?, ?, ?, ?, ?, ?, 1, date('now'), date('now'))`,
      ).bind(mid, m.motionName, imgOrigin, imgProxy, m.unit || null, m.rootId || null),
    );
  }

  if (insertStmts.length > 0) {
    await batchChunked(env.DB, insertStmts);
    clearExerciseEnumCache();
  }
  return insertStmts.length;
}

/** 找出未打标的动作 → 用 LLM 补标签 */
export async function labelUnlabeled(env: Env, limit = 8): Promise<{ labeled: number }> {
  const rows = await env.DB.prepare(
    "SELECT motion_id, name FROM exercises WHERE primary_muscles IS NULL LIMIT ?",
  ).bind(limit).all<{ motion_id: number; name: string }>();
  const items = rows.results || [];
  if (items.length === 0) return { labeled: 0 };
  try {
    await labelNewExercises(env, items);
  } catch (e: unknown) {
    console.error(JSON.stringify({ level: "error", op: "labelUnlabeled", message: String(e) }));
  }
  return { labeled: items.length };
}

async function labelNewExercises(env: Env, items: { motion_id: number; name: string }[]) {
  const sys = `你是运动解剖学专家。为动作打结构化标签。严格返回JSON。
枚举白名单：
- muscles: ${MUSCLE_ENUM.join(",")}
- equipment: ${EQUIPMENT_ENUM.join(",")}
- movement_pattern: ${MOVEMENT_ENUM.join(",")}
- category: ${CATEGORY_ENUM.join(",")}
- SMR-开头→category=recovery
- 静态/动态拉伸→category=mobility
- 含"评估"→category=assessment
输出: {"labels":[{"name":"","primary_muscles":[],"secondary_muscles":[],"equipment":[],"movement_pattern":"","category":"","difficulty":3,"unilateral":false}]}`;

  let anyUpdated = false;
  for (let i = 0; i < items.length; i += 8) {
    const batch = items.slice(i, i + 8);
    const user = "动作:\n" + batch.map((it, j) => `${j + 1}. ${it.name}`).join("\n");
    try {
      const resp = await env.AI.run(LLM_MODEL, {
        messages: [{ role: "system", content: sys }, { role: "user", content: user }],
        max_tokens: 2000,
        temperature: 0.1,
      });
      const parsed = extractJson(extractText(resp));
      if (!parsed?.labels) continue;
      const updateStmts: D1PreparedStatement[] = [];
      for (const lbl of parsed.labels) {
        const item = batch.find((b) => b.name === lbl.name);
        if (!item) continue;
        updateStmts.push(
          env.DB.prepare(
            `UPDATE exercises SET
              primary_muscles=?, secondary_muscles=?, equipment=?,
              movement_pattern=?, category=?, difficulty=?, unilateral=?,
              labeled_at=datetime('now') WHERE motion_id=?`,
          ).bind(
            JSON.stringify(filterAllowed(lbl.primary_muscles, MUSCLE_ENUM)),
            JSON.stringify(filterAllowed(lbl.secondary_muscles, MUSCLE_ENUM)),
            JSON.stringify(filterAllowed(lbl.equipment, EQUIPMENT_ENUM)),
            MOVEMENT_ENUM.includes(lbl.movement_pattern) ? lbl.movement_pattern : "other",
            CATEGORY_ENUM.includes(lbl.category) ? lbl.category : "strength",
            Math.max(1, Math.min(5, Number(lbl.difficulty) || 3)),
            lbl.unilateral ? 1 : 0,
            item.motion_id,
          ),
        );
      }
      if (updateStmts.length > 0) {
        await batchChunked(env.DB, updateStmts);
        anyUpdated = true;
      }
    } catch {
      // 单批打标失败跳过
    }
  }
  if (anyUpdated) {
    clearExerciseEnumCache();
    await invalidateAllAnalyticsCache(env);
  }
}

function filterAllowed(arr: unknown, allow: string[]): string[] {
  if (!Array.isArray(arr)) return [];
  return arr.filter((x): x is string => typeof x === "string" && allow.includes(x)).slice(0, 3);
}

const TRAINING_TYPE_LABELS: Record<number, string> = {
  1: "团体课",
  2: "训练营",
  3: "私教",
  4: "甄选商品",
  5: "SGO",
};

export interface SessionInsertInput {
  rec: any;
  detail: any | null;
  isUpdate?: boolean;
}

export async function insertSessionsBatch(
  env: { DB: Env["DB"] },
  userId: string,
  items: SessionInsertInput[],
): Promise<{ insertedNew: number; insertedUpdated: number }> {
  if (items.length === 0) return { insertedNew: 0, insertedUpdated: 0 };

  // Level 0: sessions（通过 RETURNING training_id 确认实际插入的行，防止并发重复写入子树）
  const sessStmts: D1PreparedStatement[] = items.map(({ rec, detail }) => {
    const st = rec.startTime || "";
    const date = st.slice(0, 10);
    const month = st.slice(0, 7);
    const trainingType = rec.trainingType;
    const typeLabel = TRAINING_TYPE_LABELS[trainingType as number] || null;
    const plan = detail?.plan || {};
    const [series, goal, part, loadType] = parsePlanTitle(plan.title || null);

    return env.DB.prepare(
      `INSERT OR IGNORE INTO sessions (
        training_id, user_id, start_time, end_time, date, month, box_name, class_name, trainer,
        training_type, training_type_label, order_type, order_id, checkin, has_detail,
        plan_id, plan_title, plan_image, plan_series, plan_goal, plan_part, plan_load_type,
        plan_training_stage, plan_training_total, plan_finish_count, detail_photo, raw_detail_json, source
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?, 'smc-api')
      RETURNING training_id`,
    ).bind(
      rec.trainingId, userId, st, rec.endTime || null, date, month,
      rec.boxName || null, rec.className || null, rec.trainerStageName || null,
      trainingType, typeLabel, rec.orderType, rec.orderId || null, rec.checkin ?? null,
      detail ? 1 : 0,
      plan.planId || null, plan.title || null, plan.image || null,
      series, goal, part, loadType,
      plan.trainingStage || null, plan.trainingTotalNum || null, plan.finishTrainingCount || null,
      detail?.photo || null,
      detail ? JSON.stringify(detail) : null,
    );
  });

  const sessResults = await batchChunked<{ training_id: number }>(env.DB, sessStmts);
  const insertedItems: SessionInsertInput[] = [];
  let insertedNew = 0;
  let insertedUpdated = 0;

  for (let i = 0; i < items.length; i++) {
    if ((sessResults[i].results || []).length > 0) {
      insertedItems.push(items[i]);
      if (items[i].isUpdate) insertedUpdated++;
      else insertedNew++;
    }
  }

  const withDetail = insertedItems.filter((it) => it.detail);
  if (withDetail.length === 0) return { insertedNew, insertedUpdated };

  // Level 1: session_body_load + modules
  const bodyLoadStmts: D1PreparedStatement[] = [];
  const modStmts: D1PreparedStatement[] = [];
  const modRefs: { trainingId: number; date: string | null; mod: any }[] = [];

  for (const { rec, detail } of withDetail) {
    const tid = rec.trainingId as number;
    const date = rec.startTime?.slice(0, 10) || null;
    for (const [bp, level] of Object.entries(detail.bodyPartMap || {})) {
      bodyLoadStmts.push(
        env.DB.prepare(
          "INSERT OR IGNORE INTO session_body_load (user_id, training_id, body_part, level) VALUES (?, ?, ?, ?)",
        ).bind(userId, tid, bp, level),
      );
    }
    for (const mod of detail.moduleList || []) {
      modRefs.push({ trainingId: tid, date, mod });
      modStmts.push(
        env.DB.prepare(
          `INSERT INTO modules (user_id, training_id, data_order, module_name, required, training_total_num)
           VALUES (?, ?, ?, ?, ?, ?) RETURNING id`,
        ).bind(userId, tid, mod.dataOrder ?? 0, mod.moduleName || "", mod.required ?? null, mod.trainingTotalNum ?? null),
      );
    }
  }

  const level1Stmts = [...bodyLoadStmts, ...modStmts];
  if (level1Stmts.length === 0) return { insertedNew, insertedUpdated };
  const level1Results = await batchChunked<{ id: number }>(env.DB, level1Stmts);

  // Level 2: load_groups
  const lgStmts: D1PreparedStatement[] = [];
  const lgRefs: { trainingId: number; moduleId: number; date: string | null; load: any }[] = [];

  for (let i = 0; i < modRefs.length; i++) {
    const moduleId = level1Results[bodyLoadStmts.length + i].results?.[0]?.id;
    if (!moduleId) continue;
    const { trainingId, date, mod } = modRefs[i];
    for (const load of mod.loadList || []) {
      lgRefs.push({ trainingId, moduleId, date, load });
      lgStmts.push(
        env.DB.prepare(
          `INSERT INTO load_groups (user_id, training_id, module_id, data_order, show_order, load_type, org_type, group_name, required, disabled)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
        ).bind(
          userId, trainingId, moduleId,
          load.dataOrder ?? 0, load.showOrder ?? null,
          load.loadType || null, load.orgType || null, load.groupName || null,
          load.required ?? null, load.disabled ?? null,
        ),
      );
    }
  }

  if (lgStmts.length === 0) return { insertedNew, insertedUpdated };
  const lgResults = await batchChunked<{ id: number }>(env.DB, lgStmts);

  // Level 3: action_motions
  const amStmts: D1PreparedStatement[] = [];
  const amRefs: { motionId: number; date: string | null; acts: any[] }[] = [];

  for (let i = 0; i < lgRefs.length; i++) {
    const loadGroupId = lgResults[i].results?.[0]?.id;
    if (!loadGroupId) continue;
    const { trainingId, moduleId, date, load } = lgRefs[i];
    for (const am of load.actionMotionList || []) {
      const motion = am.motion || {};
      const motionId = motion.motionId;
      if (!motionId) continue;
      const acts = am.actionList || [];
      const maxRm = Math.max(0, ...acts.map((a: any) => Number(a.rm) || 0));
      const maxReps = Math.max(0, ...acts.map((a: any) => Number(a.times) || 0));
      const firstAct = acts.find((a: any) => a.required) || acts[0] || {};

      amRefs.push({ motionId, date, acts });
      amStmts.push(
        env.DB.prepare(
          `INSERT INTO action_motions (user_id, training_id, module_id, load_group_id, motion_id, data_order, show_order, required, description, date, max_rm_kg, max_reps, first_set_interval)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
        ).bind(
          userId, trainingId, moduleId, loadGroupId, motionId,
          am.dataOrder ?? 0, am.showOrder ?? null, am.required ?? null,
          am.description || null, date,
          maxRm > 0 ? maxRm : null, maxReps > 0 ? maxReps : null,
          firstAct.interval || null,
        ),
      );
    }
  }

  if (amStmts.length === 0) return { insertedNew, insertedUpdated };
  const amResults = await batchChunked<{ id: number }>(env.DB, amStmts);

  // Level 4: action_sets
  const setStmts: D1PreparedStatement[] = [];
  for (let i = 0; i < amRefs.length; i++) {
    const actionMotionId = amResults[i].results?.[0]?.id;
    if (!actionMotionId) continue;
    const { motionId, date, acts } = amRefs[i];
    for (const act of acts) {
      const [intMin, intMax] = parseInterval(act.interval);
      setStmts.push(
        env.DB.prepare(
          `INSERT INTO action_sets (user_id, action_motion_id, motion_id, data_order, required, alternate, rm_kg, times, second, interval_raw, interval_min_s, interval_max_s, date)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).bind(
          userId, actionMotionId, motionId,
          act.dataOrder ?? 0, act.required ?? 0, act.alternate ?? 0,
          act.rm ? Number(act.rm) : null,
          act.times ? Number(act.times) : null,
          act.second ? Number(act.second) : null,
          act.interval || null, intMin, intMax,
          date,
        ),
      );
    }
  }

  if (setStmts.length > 0) {
    await batchChunked(env.DB, setStmts);
  }

  return { insertedNew, insertedUpdated };
}
