/**
 * gym-log-labeler
 * 内部工具 Worker：为动作批量生成结构化标签
 */
import type { Env } from "./env";

const MUSCLES = [
  "胸大肌", "肱三头肌", "肱二头肌", "前臂肌群",
  "三角肌前束", "三角肌中束", "三角肌后束",
  "斜方肌上束", "斜方肌下束", "背阔肌", "大圆肌", "菱形肌", "竖脊肌",
  "腹直肌", "腹内外斜肌", "深层肌群", "髂腰肌",
  "臀大肌", "臀中肌", "股四头肌", "腘绳肌", "小腿后侧肌群", "胫骨前肌",
  "内收肌群", "颈部肌群", "全身",
];
const EQUIPMENT = [
  "自重", "哑铃", "杠铃", "壶铃", "史密斯", "龙门架", "绳索", "TRX", "悬挂带", "弹力带",
  "药球", "平衡软垫", "泡沫轴", "按摩球", "瑜伽垫", "跳箱", "单杠", "双杠",
  "腿举机", "坐姿推胸机", "坐姿划船机", "高位下拉机", "罗马椅", "滑轮", "地雷管",
  "跑步机", "椭圆机", "划船机", "动感单车", "风阻自行车", "战绳", "BOSU球", "滑盘",
];
const MOVEMENT = [
  "squat", "hinge", "lunge", "push_horizontal", "push_vertical",
  "pull_horizontal", "pull_vertical", "carry", "rotation", "anti_rotation",
  "isolation", "mobility", "cardio", "other",
];
const CATEGORY = ["strength", "hypertrophy", "mobility", "activation", "stability", "cardio", "recovery", "assessment"];
const LENGTH_BIAS = ["lengthened", "mid", "shortened", "mixed"];
const RESISTANCE_PROFILE = ["descending", "constant", "ascending", "nonlinear"];
const RECOVERY_COST_TIER = ["low", "medium", "high"];

const SYSTEM_PROMPT = `你是一位专业健身教练与运动解剖学专家。用户会给你一批健身动作的中文名字，你需要为每个动作输出结构化标签。

严格要求：
1. 严格按 JSON 返回，不要任何其他文字，不要 markdown 代码块。
2. muscle 只能从这个白名单选："${MUSCLES.join('","')}"
3. equipment 只能从这个白名单选："${EQUIPMENT.join('","')}"
4. movement_pattern 只能是: ${MOVEMENT.join(", ")}
5. category 只能是: ${CATEGORY.join(", ")}
6. difficulty 是 1-5 的整数（1=新手/热身/放松，5=进阶复合大重量）。
7. unilateral 是 true/false（单侧/双侧）。
8. primary_muscles: 主要发力肌群，1-3 个。secondary_muscles: 协同肌群，0-3 个。
9. muscle_length_bias 只能是: ${LENGTH_BIAS.join(", ")}（lengthened=偏拉长位，mid=偏中间位，shortened=偏缩短位，mixed=混合/全幅度复合）。
10. resistance_profile 只能是: ${RESISTANCE_PROFILE.join(", ")}（descending=下降阻力，constant=相对恒定阻力，ascending=上升阻力，nonlinear=其他非线性阻力）。区分外部阻力、关节力矩与目标肌群实际张力；若缺少具体器械结构或绳索方向信息，填合理估计并将 profile_estimated 设为 true。
11. recovery_cost_tier 只能是: ${RECOVERY_COST_TIER.join(", ")}（low=较低，medium=中等，high=较高），综合轴向负荷、肌腱关节负担、稳定性需求、局部肌肉损伤与全身疲劳评估；不要预设所有拉长位动作都高损伤，也不要预设上升阻力一定低疲劳。
12. fatigue_factors 为简短中文标签数组（0-4 项，如 ["轴向负荷","肌腱关节负担","稳定性需求","局部肌肉损伤"]，无明显因素可为 []）。
13. 如果动作名以"SMR-"开头 → category=recovery, movement_pattern=mobility, equipment=["泡沫轴"]或["按摩球"], recovery_cost_tier="low"。
14. 如果动作名以"静态拉伸"或"动态拉伸"开头 → category=mobility, movement_pattern=mobility, recovery_cost_tier="low"。
15. 如果动作名含"评估" → category=assessment, recovery_cost_tier="low"。
16. 如果动作名含"平衡软垫" → equipment 里必须包含"平衡软垫"，category 至少是 stability。
17. reasoning 一句话说明主要发力肌群与生物力学判断依据，中文，≤40字。

输出格式：
{"labels":[{"name":"动作名","primary_muscles":["..."],"secondary_muscles":["..."],"equipment":["..."],"movement_pattern":"...","category":"...","difficulty":3,"unilateral":false,"muscle_length_bias":"lengthened","resistance_profile":"descending","profile_estimated":true,"recovery_cost_tier":"medium","fatigue_factors":["局部肌肉损伤"],"reasoning":"..."}]}`;

const LENGTH_BIAS_SET = new Set(LENGTH_BIAS);
const RESISTANCE_PROFILE_SET = new Set(RESISTANCE_PROFILE);
const RECOVERY_COST_TIER_SET = new Set(RECOVERY_COST_TIER);

function normalizeLabelResponse(parsed: Record<string, unknown>): Record<string, unknown> {
  if (!Array.isArray(parsed.labels)) return parsed;
  const labels = parsed.labels.map((item) => {
    if (!item || typeof item !== "object") return item;
    const row = item as Record<string, unknown>;
    const lengthBias = typeof row.muscle_length_bias === "string" && LENGTH_BIAS_SET.has(row.muscle_length_bias)
      ? row.muscle_length_bias
      : null;
    const resistanceProfile = typeof row.resistance_profile === "string" && RESISTANCE_PROFILE_SET.has(row.resistance_profile)
      ? row.resistance_profile
      : null;
    const recoveryCostTier = typeof row.recovery_cost_tier === "string" && RECOVERY_COST_TIER_SET.has(row.recovery_cost_tier)
      ? row.recovery_cost_tier
      : null;
    const profileEstimated = typeof row.profile_estimated === "boolean" ? row.profile_estimated : true;
    const fatigueFactors = Array.isArray(row.fatigue_factors)
      ? row.fatigue_factors.map((x) => String(x).trim()).filter(Boolean).slice(0, 6)
      : [];
    return {
      ...row,
      muscle_length_bias: lengthBias,
      resistance_profile: resistanceProfile,
      profile_estimated: profileEstimated,
      recovery_cost_tier: recoveryCostTier,
      fatigue_factors: fatigueFactors,
    };
  });
  return { ...parsed, labels };
}

function constantTimeEqualStr(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const ab = enc.encode(a);
  const bb = enc.encode(b);
  if (ab.length !== bb.length) return false;
  let diff = 0;
  for (let i = 0; i < ab.length; i++) diff |= ab[i] ^ bb[i];
  return diff === 0;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (request.method !== "POST") {
      return new Response("POST only", { status: 405 });
    }
    const adminToken = (env.ADMIN_TOKEN || "").trim();
    const auth = request.headers.get("authorization") || "";
    if (!adminToken || !constantTimeEqualStr(auth, `Bearer ${adminToken}`)) {
      return new Response("unauthorized", { status: 401 });
    }

    const url = new URL(request.url);
    if (url.pathname !== "/label") {
      return new Response("not found", { status: 404 });
    }

    const body = (await request.json().catch(() => null)) as { names?: string[] } | null;
    if (!body?.names || !Array.isArray(body.names) || body.names.length === 0) {
      return new Response("bad request", { status: 400 });
    }
    const names = body.names.slice(0, 15);
    const userMsg = `动作列表（共 ${names.length} 个，逐一打标签）：\n` +
      names.map((n, i) => `${i + 1}. ${n}`).join("\n");

    let resp: unknown;
    try {
      resp = await env.AI.run("@cf/qwen/qwen3-30b-a3b-fp8", {
        messages: [
          { role: "system", content: SYSTEM_PROMPT },
          { role: "user", content: userMsg },
        ],
        max_tokens: 4096,
        temperature: 0.2,
      });
    } catch (e: unknown) {
      const err = e instanceof Error ? e : new Error(String(e));
      console.error(JSON.stringify({ level: "error", op: "labeler_ai", message: err.message, stack: err.stack }));
      return Response.json({ error: "ai_error", message: "AI labeling failed" }, { status: 500 });
    }

    const r = resp as Record<string, any>;
    const text = typeof resp === "string" ? resp : (r?.response ?? JSON.stringify(resp));
    const json = extractJson(String(text));
    if (!json) {
      return Response.json({ error: "parse_fail", raw: String(text).slice(0, 1000) }, { status: 502 });
    }
    return Response.json(normalizeLabelResponse(json));
  },
};

function extractJson(text: string): Record<string, unknown> | null {
  try { return JSON.parse(text); } catch {}
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start >= 0 && end > start) {
    try { return JSON.parse(text.slice(start, end + 1)); } catch {}
  }
  const m = text.match(/```(?:json)?\s*([\s\S]+?)```/);
  if (m) {
    try { return JSON.parse(m[1]); } catch {}
  }
  return null;
}
