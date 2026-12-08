# Gym Log 产品改造需求文档（PRD）：自然健身容量切割与超猩数据融合升级

> **版本**：v1.0（需求确认定稿）  
> **参考原文**：[7watergotu-fitness-volume-split-prompt.md](./7watergotu-fitness-volume-split-prompt.md)  
> **现有架构基线**：[ARCHITECTURE.md](./ARCHITECTURE.md) · [schema_v2.sql](./schema_v2.sql)

---

## 一、文档元信息与已确认决策

本 PRD 基于 `@7watergotu` 提出的「自然健身高频容量切割、时间主权与恢复优先、生物力学动作搭配、3–4 周期动态调容」方法论，结合 `gym-log` 现有 Cloudflare 全栈免费层架构与超级猩猩（Supermonkey）同步数据源，形成可分期落地的产品与研发需求规范。

### 已确认核心决策（Confirmed Decisions）

1. **超猩数据深度融合（`source = 'smc-api'`）**：绝大多数用户训练历史来自超猩私教课与团课。改造必须以现有超猩 4 层结构（`sessions -> modules -> load_groups -> action_motions -> action_sets`）为底座，将超猩历史数据与自训记录统一并入 **16 解剖肌群容量池、单侧标准组数口径、1RM/双进展与 3–4 周期调容闭环**；团课则以「有氧/综合体能负荷」形式融合进恢复与导出上下文。
2. **Phase 1 优先落地「预填充 Prompt 导出 + JSON 一键导入」双轨闭环**：在保持 Cloudflare Free Tier（Workers AI 每日 10,000 Neurons）零成本运行的前提下，**优先落地零 Neurons 消耗的外部旗舰大模型协作闭环**（支持 ChatGPT / Claude / Gemini / DeepSeek）：一键自动拼装含真实历史数据的完整 11 节 Prompt 导出，并将外部 LLM 输出的结构化周期方案通过 JSON 一键校验、映射动作库并导入开练；同时保留现有站内单次课排训（`AIPlan.tsx` / `plan-candidates.ts`）平滑并存。
3. **文档先行沉淀**：以本 Markdown 文档作为 `gym-log` 后续 Phase 1 详细技术设计与开发实施的权威需求基线。

---

## 二、产品定位升级与现状差距（Gap Analysis）

当前 `gym-log` 的定位是「**超猩数据同步 + 单次课 AI 排训（NASM OPT）+ 战况连击统计**」；而新体系要求升级为「**以恢复为先、解剖肌群容量池、高频容量切割、生物力学动作搭配、3–4 周期动态迭代**」的自然健身科学训练操作系统。

| 维度 | 原文方法论要求 | `gym-log` 当前现状 | 核心改造方向 |
|---|---|---|---|
| **1. 规划粒度** | 多日循环（如 4–6 练 / 1 休）+ 周容量切割矩阵（`D1–Dn`） | 仅支持孤立的单次课（`workout_plans`、`AIPlan.tsx`），无周期/分化概念 | 新增「**训练周期（Training Cycle）与容量切割矩阵**」一等公民模型 |
| **2. 肌群与容量口径** | 16 个细分解剖容量池；热身组与正式组分离；单侧左右合计=1组；间接刺激单独按 `0.5` 估算且全身总组数不重复计 | 粗粒度 7 部位（`domain.ts` `PART_KEYWORDS`）；周报/复盘混算组数且偏重总吨位（`command-center.ts`）；`ai-plan.ts` Prompt 将单侧组数×2 | 升级为 **16 解剖容量池 + 精确有效组数引擎**（正式/热身/间接分离、单侧口径修正） |
| **3. 训练质量与强度** | 机械张力、RIR、次数范围、单次容量上限防垃圾组（边际收益递减） | `action_sets` 与 `FinishTrainingPanel.tsx` 仅录重量/次数/间歇，**无 RIR、无组类型、无动作质量/特殊技术标签** | 录入层补齐 `set_type`、`rir`、`technique_tag` 与单次/单肌群过载预警 |
| **4. 动作库与个人偏好** | 尊重用户熟悉动作库与**明确排除动作**；按肌肉长度、阻力曲线、恢复成本/肌腱负担跨日互补；核心动作长期固定追踪 | `exercises` 与 `labeler-worker` 无生物力学/恢复成本标签；`ai-plan.ts` 硬编码偏好深蹲/硬拉，且 `avoid_recent_days=3` 会误杀核心动作 | 扩充动作生物力学打标 + **个人动作偏好/硬排除** + 核心动作稳定追踪 |
| **5. 恢复观与产品情绪** | 「休息与恢复 ＞ 训练 ＞ 饮食」、克制美学、避免未训练愧疚感、保护肌腱关节 | `command-center.ts` `buildBriefingData` 主打连续天数连击，断档 6 天标红「状态在流失」 | 战况室去焦虑化：以**周期完成度 + 恢复就绪度（睡眠/压力/关节）+ 主动休息/减量日**替代纯连击施压 |
| **6. 闭环动态迭代** | 固定跑 3–4 个周期 → 按 A/B/C/D/E 五类反馈微调 1–2 个肌群容量（MV/MEV/MAV/MRV） | 仅有单次 `debrief.ts` 简评和静态 1RM 曲线，无多周期评估与调容记录 | 建立 **3–4 周期复盘引擎（A–E 诊断）+ 双进展提示 + 调容日志** |
| **7. AI 算力协同** | 11 步严格核查的复杂长 Prompt 规划（强推理需求） | Cloudflare Free Tier 每日 10k neurons，站内 Qwen3 仅够 3–5 次单课排训 | Phase 1 先落地**外部 Agent 预填充 Prompt 导出 + JSON 一键导入校验**；站内 Qwen3 聚焦练后点评与微调 |

---

## 三、目标产品闭环

将 `gym-log` 打造为兼容「超猩私教/团课 + 自主训练」的 **6 步科学增肌闭环**：

```text
① 个人画像与 16 肌群优先级（含超猩历史回填 / 熟悉动作库 / 硬排除 / 恢复基线）
        ↓
② 预填充 Prompt 导出（外部强 LLM 规划）或 初始容量池估算 & 切割矩阵（D1–Dn）
        ↓
③ JSON 一键导入 & 6 项确定性核查（总量一致性 / 排除动作 / 肌腱关节恢复间隔 / 阻力曲线搭配）
        ↓
④ 跟练执行与高质量记录（超猩同步融合 / 正式组与热身分离 / RIR / 双进展提示 / 垃圾容量预警）
        ↓
⑤ 练后复盘与每周可视化监控（周容量柱状图 / 每日分布 / 频率热力图 / 3D 肌群达成度）
        ↓
⑥ 每 3–4 周期动态调容（A/B/C/D/E 自动诊断 → 每次微调 1–2 个肌群 → 写入调容日志并进入下轮）
```

---

## 四、超猩数据深度融合规范（Confirmed）

鉴于用户存量数据与日常重要数据流来自超猩同步（`sync.ts`），所有历史及新增超猩场次均需在不破坏 `raw_detail_json` 与原 4 层结构的前提下，无缝进入新容量与恢复体系：

### 4.1 超猩私教课（`has_detail = 1`）：正式组 vs 热身/恢复组自动识别
结合 `sync.ts` 落库结构与 `session-plan.ts` 现行过滤约定，定义统一判定规则：

1. **剔除无效分组**：忽略 `load_groups.disabled = 1` 的分组。
2. **有效组筛选**：每个 `action_motion` 下优先取 `action_sets.required = 1` 的组；若该动作所有组均未标 `required = 1`，则回退取全部分组（与 `session-plan.ts` 一致）。
3. **默认 `set_type` 自动归类规则**：
   - **归为正式工作组（`set_type = 'working'`，计入肌群容量池）**：
     - 所属 `modules.module_name IN ('主要练习', '辅助练习')`（或 `load_groups.group_name` 含抗阻力/主训语义），**且**对应 `exercises.category NOT IN ('mobility', 'recovery', 'activation', 'assessment')`。
   - **归为热身/激活/恢复组（`set_type = 'warmup'`，不计入正式容量池）**：
     - 所属 `modules.module_name IN ('训练准备', '神经肌肉激活', '训练恢复', '热身', '放松')`；**或** `exercises.category IN ('mobility', 'recovery', 'activation', 'assessment')`；**或** 动作名以 `SMR-`、`静态拉伸`、`动态拉伸` 开头。
4. **用户手动覆写**：允许用户在历史详情页对单条 `action_motion` 或 `action_set` 手动切换 `working` / `warmup` / `dropset` / `superset`，仅更新 `action_sets.set_type`，**绝不篡改 `raw_detail_json`**；重新同步时尊重已人工修正标记（或按幂等合并）。

### 4.2 单侧动作口径融合与历史 Bug 修复
- **问题现状**：
  - 超猩私教同步数据中，部分单侧动作会在 `action_sets` 中记录为 `alternate = 1`（左右轮换记为一组，或拆成左右两行），同时 `exercises.unilateral = 1`。
  - 旧版 `ai-plan.ts` 第 264 行强制要求模型「`unilateral=1` 时 `sets` 填左右总组数（如需 3 组 → 填 6）」，直接导致单侧动作容量被放大一倍。
- **统一口径**：
  - 全系统严格执行原文第 04 节规则：**单侧动作左右各完成一轮 = 该肌群 `1` 个有效工作组**。
  - 对 `action_sets` 统计时：若同一 `action_motion` 在超猩或自训中存在显式左右配对标记（`alternate = 1` 且组数为偶数对或单边拆分行），归并为等效双侧组数，同时在训练耗时预估中按 **单侧耗时系数 `×1.8`** 计算。
  - 修复 `ai-plan.ts`、`PlanResultCard.tsx`、`FinishTrainingPanel.tsx` 的单侧组数显示为「`N 组（单侧，每侧 N 组）`」。

### 4.3 超猩团课（`training_type = 1`, `has_detail = 0`）融合策略
- **不虚构肌肥大组数**：团课无逐组明细，**不向 16 肌群直接工作组容量池注入估算组数**，避免污染力量/增肌剂量分析。
- **有氧与全身疲劳建模**：将团课按课程名分类（如搏击/单车/跑酷/高强度间歇 → 高全身有氧疲劳；核心/拉伸/瑜伽 → 低负荷恢复/核心活动），记录到周期日历与「每周恢复/有氧上下文」中。
- **Prompt 自动注入**：在导出「7水预填充 Prompt」时，自动汇总近 28 天超猩团课频次与类型（例如：`每周约 1.5 节超猩团课：BODYCOMBAT 4 次、动感单车 2 次`），精准填充 Prompt 第 02 节「**日常活动量及有氧训练安排**」。

### 4.4 统一时间线与历史资产盘活
- 超猩私教课与自训课（`self-runner` / `self-manual`）共同构成用户的 **90 天历史周容量基线**、**个人动作库使用频次（熟悉动作筛选）** 与 **动作 PR / 估算 1RM 曲线**。
- 导出 Prompt 时，自动区分「**超猩私教常用动作（教练曾带练且有历史负重）**」与「**用户自主常练核心动作**」，帮助外部大模型充分尊重用户已建立的神经肌肉适应。

---

## 五、分模块详细改造需求

### 模块 1：训练者画像与恢复基线（P0）
对应原文：`01 / 02 / 03 / 08 节` + `Prompt 02 节`

1. **个人训练档案（`user_training_profiles`）**
   - **基础与体征**：年龄、性别、身高（cm）、体重（kg）、估计体脂率（%）、健身年限、训练水平、自然训练者标识、慢性伤病/恢复影响因素备注。
   - **当前训练阶段与营养**：阶段（`增肌` / `减脂` / `身体重组` / `维持`）、当前热量摄入与体重变化趋势、蛋白质/碳水大致摄入、预计阶段持续时间。
   - **时间主权与偏好**：每周可练天数、目标分化节奏（如 `3练1休`、`4练1休`、`6练1休`）、单次时长预算（分钟）、单次正式组数软上限（默认 `16–18` 组）。
   - **16 解剖肌群优先级与容量配比**：对 16 个肌群分别设置：
     - `一级`（重点发展）/ `二级`（持续发展）/ `三级`（补充发展或维持）/ `放弃直接训练`
     - 可选手动目标周容量（试运行起点）与动态探索区间 `[min, max]`（如三角肌中束 `[10, 14]`），系统明确提示「当前属于个人试运行估计，需 3–4 周期后验证」。
2. **轻量化每日/训前恢复打卡（`recovery_logs`）**
   - 10 秒快速录入：睡眠时长与质量（1–5）、工作/学习/生活压力（1–5）、全身疲劳感（1–5）、当日体重、肌肉酸痛部位、**肌腱/关节不适部位及程度（无 / 轻微紧绷 / 明显或持续疼痛）**、当日额外有氧。
   - 沉淀数据直接流向战况室就绪度展示、导出 Prompt 上下文以及 3–4 周期诊断引擎。

---

### 模块 2：16 解剖容量池与精确有效组数引擎（P0）
对应原文：`04 / 05 / 07 节` + `Prompt 03 / 04 节`

1. **16 解剖容量池标准定义**
   在 `api-worker/src/lib/domain.ts` 中新增与 `muscle-3d.ts`（67 个 3D 解剖 ID）对齐的 **16 肌群容量池映射**（保留旧 7 部位 `PART_KEYWORDS` 兼容旧接口）：

   | 大区 | 16 解剖容量池（对应 Prompt 02/04 节） | 映射现有 `MUSCLE_ENUM` / 3D 肌群 |
   |---|---|---|
   | **推/上肢前** | `胸肌`、`三角肌前束`、`三角肌中束`、`肱三头肌` | 胸大肌（含上/中/下）；三角肌前束；三角肌中束；肱三头肌 |
   | **拉/上肢后** | `背阔肌`、`上背肌群`、`竖脊肌`、`三角肌后束`、`肱二头肌` | 背阔肌+大圆肌；菱形肌+斜方肌上/下束；竖脊肌；三角肌后束；肱二头肌 |
   | **下肢与核心** | `股四头肌`、`腘绳肌`、`臀大肌`、`臀中小肌`、`大腿内收肌`、`小腿`、`腹肌` | 股四头肌；腘绳肌；臀大肌；臀中/小肌；内收肌群；小腿后侧/胫骨前肌；腹直肌+腹内外斜肌+深层肌群 |

2. **7 条容量统计铁律（Engine Invariants）**
   - **Rule 1**：热身组（`set_type = 'warmup'`）单独展示统计，**严禁计入**正式工作组容量池。
   - **Rule 2**：正式工作组按 `exercises.primary_muscles` 归入主要目标肌群（若一个复合动作标注了多个平等主发力肌群，按 `1.0` 计入主池或按动作权重分配，并在明细中透明展示）。
   - **Rule 3**：单侧动作左右各完成一轮计为 `1` 组有效容量，耗时按双侧 `1.8×` 估算。
   - **Rule 4 & 5**：`secondary_muscles` 产生的间接刺激单独统计在 `indirect_sets` 列，默认权重 **`0.5` 组**（支持按动作在 `indirect_weights_json` 中覆写，如卧推对前束/三头 `0.5`，划船对二头 `0.5`）。
   - **Rule 6**：全身总正式组数（Session Total / Weekly Total）**严格按唯一 `action_sets` 行计数**，同一工作组只计入一次全身总量，绝不因双肌群或多间接肌群重复累加。
   - **Rule 7**：递减组（`dropset`）、超级组（`superset`）等特殊训练技术单独打标展示，不盲目等效为多组常规直组，并提示其额外局部/全身恢复成本。
3. **边际收益递减与垃圾容量预警**
   - 参考 `MV / MEV / MAV / MRV` 概念，在周期编辑和单次排训/记录时，当 **单肌群单次正式组 ＞ 8–10 组** 或 **单次总正式组 ＞ 18 组** 时，界面给出温和预警，提示「单次容量过高易落入收益递减区，建议拆分为高频小容量（容量切割）」。

---

### 模块 3：动作库生物力学升级与个人动作偏好（P0/P1）
对应原文：`06 / 07 节` + `Prompt 06 节`

1. **个人动作偏好与「硬排除」机制（P0 · `user_exercise_prefs`）**
   - 支持用户在 [Exercises.tsx](file:///home/antigravity/aiherman/gym-log/web/src/views/Exercises.tsx) 与历史课动作卡片中快速标记：
     - `core`（**核心追踪动作**）：长期保留用于追踪渐进超负荷与 1RM，**不受 `avoid_recent_days` 规避误杀**。
     - `favorite`（**熟悉/高 SFR 动作**）：体感好、能稳定进步，导出 Prompt 时优先推荐。
     - `excluded`（**明确排除动作**）：用户明确不喜欢或不适用的动作（如硬拉、杠铃深蹲）。**系统与导出 Prompt 均需硬尊重，且默认禁止自动替换其高相似变式**（`exclude_variants = 1`）。
     - `caution`（**关节/肌腱警示动作**）：标记曾引发不适的关节（肩/肘/腕/腰/膝），周期校验或超频时高亮提醒。
   - **自定义动作补全**：支持在 `exercises` 表中由用户自建超猩动作库缺失的固定器械动作（`is_custom = 1, created_by_user_id = uid`），同步参与训练记录与 16 肌群容量统计。
2. **动作生物力学与恢复成本打标（P1 · `exercises` + `labeler-worker`）**
   - 扩展字段：`muscle_length_bias`（`lengthened` 偏拉长位 / `mid` 偏中间位 / `shortened` 偏缩短位）、`resistance_profile`（`descending` 下降 / `constant` 恒定 / `ascending` 上升 / `nonlinear` 非线性）、`profile_estimated`（缺具体器械结构时标为估计）、`recovery_cost_tier`（`low` / `medium` / `high`）、`fatigue_factors_json`（轴向负荷、肌腱关节负担、稳定性需求、局部肌肉损伤）。
   - 对用户已用过的 ~324 个动作通过 `labeler-worker` 分批重打标，不假设所有拉长位动作都高损伤、也不假设上升阻力一定低疲劳，允许用户单动作人工微调。

---

### 模块 4：训练周期、高频容量切割矩阵与 6 项确定性核查（P0）
对应原文：`04 / 06 / 07 / 09 节` + `Prompt 05 / 07 / 11 节`

1. **新增「训练周期（`training_cycles` & `cycle_days`）」管理**
   - 在 [Plans.tsx](file:///home/antigravity/aiherman/gym-log/web/src/views/Plans.tsx) 顶部新增 **「当前周期」** 分段页（与「我的计划 / 广场 / 我分享的」并列），支持查看多日循环（例如 `D1–D6 + D7 休`）、当前第 `N` 轮、今日轮次高亮与「一键开练」。
   - 单日计划复用 `workout_plans` 表并扩展计划项元数据：`target_muscle`、`reps_range`（如 `8–12`）、`target_rir`、`muscle_length_bias`、`resistance_profile`、`recovery_cost_tier`、`alternatives`（推荐替代动作列表）。
2. **交互式容量切割矩阵（Split Matrix）**
   - 以 `16 肌群 × D1..Dn × 周直接组数 × 周间接组数 × 刺激频率` 表格呈现，支持可视化微调每天的各肌群安排组数与动作。
3. **Prompt 第 11 节「6 项确定性质量校验器」（纯 TypeScript 规则校验，零 AI 消耗）**
   在导入外部 JSON 或手动修改周期时实时运行，输出通过/警告/阻断报告：
   1. **周-日矩阵一致性**：每个肌群 `D1..Dn` 直接组数之和 == 矩阵周直接容量；每日动作表正式组数之和 == 矩阵当日总量。
   2. **全身总量无重复统计**：按唯一动作组汇总的周/日正式总组数无重复翻倍。
   3. **个人约束合规性**：无任何 `excluded` 硬排除动作及其禁用变式；器械全部在用户可用器械集内；单日预估耗时 ≤ 用户时间上限。
   4. **连续刺激与高疲劳冲突预警**：同一肌群相邻训练日出现连续大组数直接刺激（或前日胸+肩前束次日紧接高压推类），或连续多日堆叠高轴向负荷/高恢复成本动作时标橙提醒。
   5. **动作多样性与软组织保护**：同一肌群每周安排 ≥ 2 次刺激时，检测各训练日是否合理穿插不同肌肉长度侧重或阻力特性，避免单一关节轨迹高频重复磨损。
   6. **边际收益区间校验**：单肌群单次正式组 ＞ 8–10 组或单日总正式组 ＞ 18–20 组时触发容量再切割提示。

---

### 模块 5：双轨 AI 协作——预填充 Prompt 导出 + JSON 一键导入（Phase 1 核心交付 · P0）
对应原文：`09 节` + `Prompt 01–11 节`

保留原有 [AIPlan.tsx](file:///home/antigravity/aiherman/gym-log/web/src/views/AIPlan.tsx)「单次快速排课 / 教练课复用」路径，并新增 **「周期容量切割工作台（AI 协作）」** 主入口：

1. **一键导出「全量数据预填充版 7水 Prompt」（`GET /api/cycles/export-prompt`）**
   - 自动从 D1 拉取并拼装为完整、可直接粘贴到 ChatGPT / Claude / Gemini / DeepSeek 的结构化 Markdown Prompt，包含 4 块内容：
     1. **完整方法论指令**：原文「自然健身高频训练与容量切割 AI Prompt」第 `01–11` 节全部规则（含 MV/MEV/MAV/MRV 框架、7 条容量规则、动作属性、A–E 调整机制、质量核查要求）。
     2. **已预填充的个人信息（来自模块 1 & 4）**：基础体征、训练阶段与热量/蛋白情况、目标分化节奏与单次时长上限、16 肌群一/二/三级发展需求。
     3. **真实历史数据快照（融合超猩 + 自训）**：
        - 过去 90 天按 16 解剖肌群统计的平均周直接组数、历史最高周容量及恢复体感；
        - 过去 28 天超猩团课频次与有氧负荷摘要；
        - 个人熟悉动作库（含超猩私教常用动作、核心动作近期重量×次数/e1RM、动作熟悉度）；
        - **明确排除动作列表**与可用器械清单；
        - 近 14 天睡眠、压力、疲劳与关节不适记录。
     4. **双模式输出指令（可切换）**：
        - **讨论模式**：按原文要求先核查信息缺口并讨论容量分配；
        - **直接生成可导入 JSON 模式**：要求外部大模型在给出可读表格/图表的同时，在末尾附带严格符合 `gym-log` Schema 的 JSON 代码块。
2. **外部 AI 方案 JSON 一键导入与动作映射（`POST /api/cycles/import-json`）**
   - 前端提供「粘贴外部 AI 输出 / JSON」大文本框（自动从带解释文字的回复中提取 ` ```json ... ``` ` 代码块）。
   - **智能动作对齐**：将 JSON 中的动作名称自动匹配系统 `exercises.motion_id`（精确匹配 → 模糊候选下拉选择 → 一键创建自定义动作）。
   - **实时预览与核查**：导入前预览容量切割矩阵与每日动作表，自动运行模块 4 的 **6 项确定性校验**，确认无误后一键落库生成 `training_cycles`、`cycle_days` 与对应 `workout_plans`。

#### 附：外部 LLM 导入 JSON 标准契约草案（供前后端与 Prompt 共同遵守）
```json
{
  "schema_version": "1.0",
  "cycle": {
    "name": "自然增肌6练1休 · 容量切割试运行v1",
    "split_label": "6练1休",
    "train_days": 6,
    "rest_days": 1,
    "target_weekly_working_sets": 102,
    "target_daily_avg_sets": 17,
    "notes": "试运行起始容量，执行3-4个周期后按A-E反馈动态微调"
  },
  "muscle_pools": [
    {
      "muscle": "三角肌中束",
      "priority": 1,
      "weekly_direct_sets": 12,
      "explore_range": [10, 14],
      "indirect_sources": ["推举类复合动作(约0.5组/组)"],
      "suggested_freq": 3,
      "rationale": "一级重点发展，12组拆分为4+4+4减少单次后半程疲劳"
    }
  ],
  "days": [
    {
      "day_index": 1,
      "day_type": "train",
      "title": "D1 · 背阔肌+中束+三头",
      "priority_muscles": ["背阔肌", "三角肌中束", "肱三头肌"],
      "estimated_duration_min": 60,
      "modules": [
        {
          "name": "热身与激活",
          "items": [
            {
              "name": "胸椎灵活性动态拉伸",
              "motion_id": null,
              "set_type": "warmup",
              "sets": 1,
              "duration_s": 45,
              "rest_s": 30
            }
          ]
        },
        {
          "name": "主要练习",
          "items": [
            {
              "name": "高位下拉",
              "motion_id": 1024,
              "set_type": "working",
              "target_muscle": "背阔肌",
              "sets": 4,
              "reps_range": [8, 12],
              "rir": "1-2",
              "rest_s": 120,
              "muscle_length_bias": "lengthened",
              "resistance_profile": "descending",
              "recovery_cost": "medium",
              "alternatives": ["单臂绳索高位下拉", "辅助引体向上"],
              "cue": "沉肩启动，小臂沿绳索方向下拉至上胸"
            }
          ]
        }
      ]
    },
    {
      "day_index": 7,
      "day_type": "rest",
      "title": "D7 · 主动恢复与休息日",
      "priority_muscles": [],
      "modules": []
    }
  ]
}
```

---

### 模块 6：跟练质量记录、双进展提示与 3–4 周期动态调容闭环（P1）
对应原文：`05 / 07 节` + `Prompt 08 / 09 节`

1. **升级跟练录入（[PlanRunner.tsx](file:///home/antigravity/aiherman/gym-log/web/src/views/PlanRunner.tsx) & [FinishTrainingPanel.tsx](file:///home/antigravity/aiherman/gym-log/web/src/views/FinishTrainingPanel.tsx)）**
   - 支持每组快速标记：`组类型`（`W 热身` / `N 正式` / `D 递减` / `S 超级组`）与 `RIR`（`0 / 1 / 2 / 3+` 一键点选，不打断训练节奏）。
   - **双进展（Double Progression）提示**：动作标题下方自动显示「上次同动作记录（如 `60kg × 12,12,11 @RIR 1-2`）」；当上次所有正式组均达到目标 `reps_range[1]` 上限且 `rir <= 目标上限` 时，高亮建议「本次可试着加片（+2.5kg）或在同等 RIR 下提升动作稳定性」。
   - **单次容量提示**：实时计算本场正式工作组总计与各肌群单次组数，接近/超过边际收益阈值时给予轻量提醒。
   - **完训体感反馈**：提交训练时增加极简反馈项（目标肌群充血/恢复感、是否有新发关节/肌腱不适），并支持关联「当前周期第 `N` 轮第 `D` 天」。
2. **3–4 周期动态调容向导（Cycle Review Engine）**
   - 当某周期连续完成 `3–4` 轮后，自动汇总每个肌群的「核心动作 1RM/有效次数进步趋势 + 局部酸痛恢复 + 整体睡眠疲劳 + 关节反馈」，按原文第 09 节输出 5 类诊断与一键微调方案：
     - **情况 A（持续进步 + 恢复良好）**：建议保持当前容量不变。
     - **情况 B（进度停滞 + 恢复充分）**：先展示「饮食/睡眠/动作技术/RIR/记录完整性」自检清单；用户确认稳定后，一键为该肌群 **`+1~2 组/周`**。
     - **情况 C（局部恢复不足）**：建议 **`-1~2 组/周`**、拉长该肌群双次刺激间隔，或替换高局部损伤动作。
     - **情况 D（全身恢复不足）**：建议插入 1 周 **减量周（Deload，正式组降 40–50%）**。
     - **情况 E（肌腱或关节持续不适）**：高亮近期高频重复动作，推荐不同阻力曲线/低关节负荷替代动作，并对连续 ≥2 轮疼痛提醒及时接受专业评估。
   - **调容防抖护栏**：单次复盘默认仅允许调整 **`1–2` 个肌群**，并在 `cycle_adjustment_logs` 中保留每次调容理由与前后对比，防止变量同时剧变无法归因。

---

### 模块 7：战况室去焦虑化与 8 大科学可视化（P1/P2）
对应原文：`01 / 04 / 07 / 08 节` + `Prompt 10 节`

继续严格保持 `CommandCenter`（本周期实时决策）与 `StatsPane`（长期跨周期归档）的职责边界：

1. **战况室（[CommandCenter.tsx](file:///home/antigravity/aiherman/gym-log/web/src/views/CommandCenter.tsx)）重构**
   - **Hero 去焦虑化**：移除断档标红的「状态在流失」焦虑文案；主视角改为「**当前周期进度（如本轮 4/6 练 · 今日推荐 D5 或 计划休息日）+ 近期恢复就绪度**」，连续/累计训练天保留为温和的正向里程碑。
   - **本周报重构**：将「**有效正式组数（实练 / 周期目标）**」与「**本周恢复评分（睡眠/疲劳）**」置于首位，与训练次数、总容量并列，防止盲目堆吨位或堆组数。
   - **3D 肌肉热力图升级（[BodyMap3D.tsx](file:///home/antigravity/aiherman/gym-log/web/src/components/BodyMap3D.tsx)）**：按 **16 解剖肌群本周有效组数 / 个人目标区间完成度** 着色（未达标 / 落入理想 MAV 区间 / 逼近过载），点击肌肉弹出本周直接+间接组数、距上次刺激天数及下次周期计划日。
   - **站内练后点评升级（[debrief.ts](file:///home/antigravity/aiherman/gym-log/api-worker/src/services/debrief.ts)）**：单次复盘改写 Prompt，重点评估「本次正式组有效刺激与单次容量上限、热身组剥离情况、RIR 达标度、下一次双进展建议」，导出的外部复盘 Prompt 同步带上当前周期切割矩阵上下文。
2. **补齐 Prompt 第 10 节的 8 大可视化组件**
   - **周期工作台 / 战况室（短期与当前周期）**：
     1. **各肌群周容量柱状图**：16 肌群横向/纵向堆叠柱状图（深色主色=直接组，浅色=0.5×间接组），叠加个人试运行目标线。
     2. **每日训练容量分布图**：`D1–Dn` 每日正式组数柱状图，叠加「15–18 组高质区间参考线」。
     3. **肌群刺激频率热力图**：近 7 / 14 / 28 天 × 16 解剖肌群矩阵热力格，直观识别连续刺激冲突或长期遗漏。
     4. **完整容量切割矩阵**：`16 肌群 × D1..Dn × 周容量 × 刺激频率` 交互表。
     5. **每日训练动作表**：含 `肌肉长度侧重 / 阻力特性 / 恢复成本 / RIR / 替代动作`。
     6. **动作恢复成本分类表**：按 `较低 / 中等 / 较高` 归类当前周期全部动作，辅助平衡软组织负担。
   - **数据统计页（[StatsPane.tsx](file:///home/antigravity/aiherman/gym-log/web/src/views/StatsPane.tsx) · 长期档案）**：
     7. **容量与净收益概念曲线**：明确标注「**概念示意（非个人实测峰值）**」，标出用户当前周容量定位；当用户累计完成 ≥ 3 个历史周期后，叠加真实「周期周容量 vs 核心动作 e1RM 增长率 & 恢复分」历史散点，帮用户找到自己的**真实净收益最大化区间**。
     8. **每周期训练反馈与容量调整记录表**：时间轴展示每轮调容（A–E 原因、增减组数、后续 3–4 周期力量与关节结果）。

---

## 六、D1 数据库 Schema 增量改造草案（向后兼容）

所有迁移通过增量 `ALTER TABLE` + 新增表实现，不破坏存量超猩同步与已有前端查询：

| 表名 | 变更类型 | 关键字段与设计说明 |
|---|---|---|
| `exercises` | 扩展列 | `muscle_length_bias TEXT` (`lengthened`/`mid`/`shortened`/`mixed`), `resistance_profile TEXT` (`descending`/`constant`/`ascending`/`nonlinear`), `profile_estimated INTEGER DEFAULT 1`, `recovery_cost_tier TEXT`, `fatigue_factors_json TEXT`, `indirect_weights_json TEXT`, `is_custom INTEGER DEFAULT 0`, `created_by_user_id TEXT` |
| `action_sets` | 扩展列 | `set_type TEXT NOT NULL DEFAULT 'working'` (`working`/`warmup`/`dropset`/`superset`/`other`), `rir REAL`, `technique_tag TEXT` |
| `sessions` | 扩展列 | `cycle_id INTEGER`, `cycle_day_index INTEGER`, `cycle_round INTEGER`, `readiness_json TEXT`, `post_feedback_json TEXT` |
| `user_training_profiles` | **新表** | `user_id PK`, `basics_json`（年龄/性别/身高/体重/体脂/年限/自然标识）, `stage_json`（增肌减脂/热量/蛋白碳水）, `schedule_json`（周天数/几练几休/单次时长与组数上限）, `muscle_priorities_json`（16 肌群优先级/目标组数/探索区间）, `updated_at` |
| `user_exercise_prefs` | **新表** | `PRIMARY KEY (user_id, motion_id)`, `pref_status TEXT` (`core`/`favorite`/`excluded`/`caution`), `exclude_variants INTEGER DEFAULT 1`, `caution_joints_json TEXT`, `note TEXT`, `updated_at` |
| `training_cycles` | **新表** | `id PK`, `user_id`, `name`, `split_label`, `train_days`, `rest_days`, `target_weekly_sets`, `round_count INTEGER DEFAULT 0`, `status TEXT` (`active`/`archived`), `matrix_json`, `validation_json`, `source TEXT` (`external_ai`/`manual`), `created_at`, `updated_at` |
| `cycle_days` | **新表** | `id PK`, `cycle_id REFERENCES training_cycles(id) ON DELETE CASCADE`, `day_index`, `day_type` (`train`/`rest`), `title`, `priority_muscles_json`, `workout_plan_id INTEGER REFERENCES workout_plans(id)` |
| `recovery_logs` | **新表** | `PRIMARY KEY (user_id, date)`, `sleep_hours REAL`, `sleep_quality INTEGER`, `stress_level INTEGER`, `fatigue_level INTEGER`, `bodyweight_kg REAL`, `soreness_json TEXT`, `joint_discomfort_json TEXT`, `cardio_note TEXT`, `updated_at` |
| `cycle_adjustment_logs` | **新表** | `id PK`, `user_id`, `cycle_id`, `round_from INTEGER`, `round_to INTEGER`, `diagnosis_case TEXT` (`A`/`B`/`C`/`D`/`E`), `muscle TEXT`, `old_weekly_sets INTEGER`, `new_weekly_sets INTEGER`, `rationale TEXT`, `created_at` |

---

## 七、API 端点增量规划

### Phase 1（P0 · 档案、精准容量、Prompt 导出 & JSON 导入闭环）
- `GET / PUT /api/profile/training` — 读取与保存训练者画像及 16 肌群优先级配置
- `GET / PUT /api/exercises/prefs` & `POST /api/exercises/custom` — 管理个人动作偏好（核心/熟悉/硬排除/关节警示）与自定义器械动作
- `PATCH /api/sessions/:trainingId/sets/classify` — 允许修正历史超猩/自训的组类型（正式 vs 热身）
- `GET /api/stats/volume-pools?days=90` — 基于融合口径（超猩+自训、去热身、单侧归并、0.5 间接）输出 16 解剖肌群周容量基线
- `GET /api/cycles/export-prompt` — 一键生成预填充完整数据的 7水 Prompt（含 JSON 输出契约）
- `POST /api/cycles/import-json` — 解析外部 AI 输出 JSON、模糊对齐 `motion_id`、跑 6 项确定性核查并落库创建周期
- `GET / POST / PATCH / DELETE /api/cycles*` — 周期与每日切割矩阵的读取、编辑、激活切换与确定性校验接口（`POST /api/cycles/validate`）

### Phase 2（P1 · 跟练 RIR、恢复打卡、战况室重构）
- `GET / POST /api/recovery/logs` — 读取/提交每日恢复状态（睡眠/压力/关节不适）
- 扩展 `POST /api/self-training/from-plan` 与 `create` — 接收 `set_type`、`rir`、`cycle_id`、`cycle_day_index`、`post_feedback_json`
- `GET /api/exercises/:motionId/progression` — 返回同动作最近表现与双进展提示建议
- 扩展 `GET /api/cc/overview` — 补充周期进度、有效正式组目标完成度、16 肌群 3D 达成度着色数据与本周平均恢复分
- 升级 `GET /api/sessions/:trainingId/debrief` — 输出融合周期上下文与有效组数/RIR 点评

### Phase 3（P1/P2 · 生物力学打标、8 大可视化与 3–4 周期调容）
- 升级 `labeler-worker` `/label` 与 `sync.ts` `labelUnlabeled` — 批量补齐 `muscle_length_bias`、`resistance_profile`、`recovery_cost_tier`
- `GET /api/cycles/:id/review` & `POST /api/cycles/:id/adjust` — 3–4 周期 A–E 自动诊断与安全调容（限制每次 1–2 个肌群）
- `GET /api/stats/cycle-iterations` — 返回「容量与净收益散点 + 每周期反馈调容记录表」长期统计数据

---

## 八、分期落地路线图与验收标准

| 阶段 | 核心目标 | 关键交付物 | 验收标准（Definition of Done） |
|---|---|---|---|
| **Phase 1：数据融合 + 外部 AI 双轨闭环（MVP）** | 打通「超猩融合口径 + 画像偏好 + 导出预填充 Prompt + JSON 导入周期」 | 1. 16 解剖容量池 & 7 条组数规则引擎（超猩 PT 剥离热身、单侧归并、团课识别为有氧）<br>2. 训练者档案 + 个人动作库偏好/硬排除<br>3. `training_cycles` + 容量切割矩阵 + 6 项确定性核查器<br>4. 一键导出预填充 7水 Prompt + JSON 一键导入 | 1. 零 Workers AI Neurons 消耗下，能用超猩真实历史导出 Prompt，在外部大模型生成计划后一键 JSON 导入 `gym-log` 开练<br>2. 单元测试覆盖：热身剥离、单侧 1:1 计组、全身组数不重复计数、硬排除拦截 100% 通过 |
| **Phase 2：跟练质量 + 恢复优先战况室** | 升级日常跟练与战况室体验 | 1. `FinishTrainingPanel` 与 `PlanRunner` 支持 `set_type` + `RIR` + 双进展提示 + 垃圾容量预警<br>2. 每日恢复打卡（睡眠/压力/关节）<br>3. 战况室去焦虑化 + 3D 肌肉按周期达成度着色 + 升级版 `debrief.ts` | 1. 跟练可录 RIR 且与周期 `D1–Dn` 自动关联计数<br>2. 战况室首页去除断档焦虑文案，直观回答「当前周期该练 D 几 / 该休息否 / 哪些肌群还差几组」 |
| **Phase 3：生物力学打标 + 3–4 周期自适应迭代** | 补齐长期科学迭代闭环 | 1. `labeler-worker` 生物力学 & 恢复成本批量重打标<br>2. 8 大可视化图表完整上线（含概念曲线与历史周期实测散点）<br>3. 3–4 周期 A–E 自动诊断与调容日志 | 1. 同肌群高频日在矩阵中可校验长度/阻力互补与肌腱恢复间隔<br>2. 完成 3–4 轮周期后可一键执行 A–E 诊断并记录 `1–2` 个肌群调容结果 |
