# Gym Log · 项目架构与功能总览

> 基于 Cloudflare 全套免费服务的多租户智能训练日志系统 —— 从超级猩猩 App 同步训练数据，做 AI 排训、数据统计、教练课复用、社区分享等。

**最后更新**：2026-12-04

---

## 一、项目定位

**Gym Log** 是一个把「超级猩猩」App 里的训练数据同步到自己的云端，再基于历史数据做智能分析、训练规划和社区分享的 Web 应用。

**核心价值**：
- **数据资产化**：把超猩私教/团课的训练轨迹结构化落库，用户拥有对自己数据的完全控制权
- **智能排训**：基于个人历史数据 + NASM OPT 阶段化模型，AI 教练排单节课
- **教练课复用**：优先复用近期私教教练已排的课（比 AI 现编更靠谱）
- **社区分享**：把自己练得爽的课分享到广场，别人一键抄课
- **战况管理**：像运动员一样管理数据 —— 今日战况 / 连击 / 新 PR / 冲关目标 / 部位平衡雷达
- **数据洞察**：训练容量、部位负荷、力量增长、热门动作、Top 团课等多维度统计

**用户模型**：
- **邀请制注册**（每个普通用户可发 1 个邀请码，admin 无限）
- 单用户 = 单个超猩账号绑定（AES-GCM 加密存储 token）
- Admin 可以以任意用户视角查看数据（as_user 参数）

---

## 二、技术栈总览

| 层 | 技术 | 部署位置 |
|---|---|---|
| 前端 | React 18 + TypeScript + Vite | Cloudflare Pages (`app.your-domain.com`) |
| 主 API | Cloudflare Workers + TypeScript | `api.your-domain.com` |
| 图片代理 | Cloudflare Workers + Cache API | `img.your-domain.com` |
| LLM 打标 | Cloudflare Workers + Workers AI | 内部 Worker |
| 数据库 | Cloudflare D1 (SQLite) | 免费额度 |
| AI | Cloudflare Workers AI (Llama 3.3 70B) | 免费额度 |
| 定时任务 | Cloudflare Cron Triggers | 每日北京 03:00 |
| 数据源 | 超级猩猩 CLI API (`ai-cli.supermonkey.com.cn`) | 第三方 |

**全免费栈**：目前所有服务跑在 Cloudflare 免费额度内。AI 每天 10k neurons，够个人使用。

---

## 三、系统架构图

```
┌─────────────────────────────────────────────────────────────────┐
│                     用户浏览器（Web/PWA）                          │
│                     app.your-domain.com (Pages)                  │
└───────────────────────────────┬─────────────────────────────────┘
                                │ HTTPS + Bearer Token
                                ▼
┌─────────────────────────────────────────────────────────────────┐
│                api.your-domain.com (Workers · 主 API)             │
│  ┌────────┬────────┬────────┬────────┬────────┬──────────────┐   │
│  │  Auth  │  SMC   │ Plans  │ Stats  │ Shares │ CommandCenter│   │
│  │ 邀请码  │ 同步    │存/复用  │聚合查询 │ 社区广场 │  战况室     │   │
│  └────┬───┴────┬───┴────┬───┴────┬───┴────┬───┴──────┬───────┘   │
│       │        │        │        │        │          │            │
│       ▼        ▼        ▼        ▼        ▼          ▼            │
│  ┌─────────────────────────────────────────────────────────┐    │
│  │           D1 数据库 (gym-log SQLite)                     │    │
│  │  users / sessions / modules / action_sets / exercises  │    │
│  │  workout_plans / shared_items / invite_codes           │    │
│  └─────────────────────────────────────────────────────────┘    │
└──────┬──────────────────────────┬───────────────────────────────┘
       │                          │
       │ 每天 03:00 定时           │ 拉取动作图
       ▼                          ▼
┌────────────────┐        ┌──────────────────────┐
│ 超猩 CLI API   │        │ img.your-domain.com   │
│ (供每用户 token) │        │ (Workers · 图片代理 + Cache)│
└────────────────┘        └──────────────────────┘
                                   │
                                   ▼
                          ┌────────────────────┐
                          │ 超猩 CDN 原图源    │
                          │ img8.supermonkey  │
                          └────────────────────┘
```

---

## 四、目录结构

```
gym-log/
├── api-worker/                      # 主 API Worker（分层模块化架构）
│   ├── src/
│   │   ├── index.ts                 # 入口：装配 Router + 导出 fetch / scheduled
│   │   ├── env.d.ts                 # Cloudflare Workers 绑定类型声明
│   │   ├── lib/                     # 公共基础设施与领域模型
│   │   │   ├── router.ts            # 零依赖轻量 Router + 统一鉴权/错误处理
│   │   │   ├── http.ts              # 统一 JSON 响应、CORS 头、参数解析
│   │   │   ├── auth.ts              # PBKDF2 / AES-GCM / Token 工具
│   │   │   ├── middleware.ts        # authenticate() / resolveTargetUserId()
│   │   │   ├── date.ts              # 北京时间（UTC+8）日期与连击计算
│   │   │   ├── domain.ts            # 肌群/部位/阶段映射与纯解析工具（单一事实来源）
│   │   │   └── session-plan.ts      # Session → Plan 统一转换器
│   │   ├── services/                # 核心业务服务
│   │   │   ├── sync.ts              # 超猩分批同步 + 断点续传
│   │   │   ├── ai-plan.ts           # AI 排训（Llama 3.3 70B）
│   │   │   ├── plan-candidates.ts   # 教练课匹配 + 复用
│   │   │   └── cron.ts              # 定时增量同步
│   │   └── routes/                  # 按领域拆分的 HTTP 路由处理器
│   │       ├── auth.ts              # /api/auth/*
│   │       ├── smc.ts               # /api/smc/*
│   │       ├── admin.ts             # /api/admin/*
│   │       ├── settings.ts          # /api/settings + /api/invites/*
│   │       ├── exercises.ts         # /api/exercises* + /api/muscles + /api/equipment
│   │       ├── sessions.ts          # /api/sessions*
│   │       ├── stats.ts             # /api/stats/*
│   │       ├── command-center.ts    # /api/cc/*
│   │       ├── plans.ts             # /api/plans* + /api/ai/plan + /api/plan/*
│   │       ├── shares.ts            # /api/shares*
│   │       └── self-training.ts     # /api/self-training/*
│   ├── tests/                       # 单元测试（node:test）
│   ├── tsconfig.json
│   ├── tsconfig.test.json
│   └── wrangler.toml                # 含 Workers Logs & Traces 可观测性
│
├── img-worker/                      # 图片代理 Worker（Cache API + 体积上限保护）
│   ├── src/index.ts
│   ├── src/env.d.ts
│   ├── tsconfig.json
│   └── wrangler.toml
│
├── labeler-worker/                  # LLM 动作打标 Worker（恒定时间鉴权）
│   ├── src/index.ts
│   ├── src/env.d.ts
│   ├── tsconfig.json
│   └── wrangler.toml
│
├── web/                             # 前端 React 应用
│   ├── .env.example                 # 可配置 VITE_API_BASE
│   └── src/
│       ├── App.tsx                  # 路由 + 顶层 Layout + tabbar
│       ├── api.ts                   # fetch 封装 + as_user 支持
│       ├── types.ts                 # 前端共享 DTO 类型定义
│       ├── styles.css               # 全局 CSS（暗色 + 荧光绿 #CDFF57）
│       ├── components/Icon.tsx      # 内联 SVG 图标库
│       └── views/
│           ├── Auth.tsx             # 登录/注册
│           ├── CommandCenter.tsx    # 战况室（首页）
│           ├── AIPlan.tsx           # AI 排训主流程
│           ├── ai-plan/             # ThinkingOverlay / CandidatesView
│           ├── Plans.tsx            # 我的计划
│           ├── SquareShares.tsx     # 社区广场 + 我分享的
│           ├── PlanEditor.tsx       # 计划编辑器
│           ├── PlanRunner.tsx       # 计划执行器
│           ├── FinishTrainingPanel.tsx # 自训完成记录面板
│           ├── PlanResultCard.tsx   # 计划展示卡（共用）
│           ├── Exercises.tsx        # 动作库浏览
│           ├── Data.tsx             # 数据 Tab 容器
│           ├── StatsPane.tsx        # 长期统计视图
│           ├── Sessions.tsx         # 训练历史 + 分享弹窗
│           ├── SmcBind.tsx          # 超猩 token 绑定 + 同步 UI
│           ├── Me.tsx               # 账号页
│           ├── Invite.tsx           # 邀请好友
│           └── Admin.tsx            # 管理后台
│
├── migrations/                      # D1 增量迁移 SQL
│   └── 001_sync_schema_drift.sql
├── scripts/legacy/                  # 归档的历史一次性脚本与导库产物
├── schema_v2.sql                    # D1 完整权威 Schema
├── package.json                     # 根工程 typecheck / test 脚本
├── ARCHITECTURE.md                  # 本文档
└── .gitignore
```

---

## 五、数据模型（D1 Schema）

### 5.1 用户系统
- **users**：账号主表（含 role / smc_user_id / invite_quota / plan）
- **invite_codes**：邀请码（created_by → used_by 关联，30d 过期）
- **auth_sessions**：登录 session token（30d 有效期，随机 32 字节 hex）
- **smc_credentials**：**AES-GCM 加密**存储的超猩 token
- **sync_jobs** + **sync_job_progress**：同步任务状态 + 断点续传进度
- **user_settings**：自动同步开关等

### 5.2 动作库（全局共享）
- **exercises**（主表）
  - `motion_id` PK（来自超猩）
  - `name / image_origin / image`（原图 URL / 代理后 URL）
  - LLM 打标字段：`primary_muscles / secondary_muscles / equipment / movement_pattern / category / difficulty / unilateral`
  - 目前库中 **~5000 个动作**，其中 ~324 个用户实际用过并已 LLM 打标

### 5.3 训练记录（按 user 分区）—— 4 层结构对齐超猩原生 API

```
sessions              — 一次训练场次
  └─ modules          — 模块（训练准备/激活/主训练/放松）
       └─ load_groups — 分组（抗阻力组/柔韧性-SMR/超级组）
            └─ action_motions — 具体动作实例（用哪个 exercise）
                 └─ action_sets — 每组的 rm/times/second/interval
```

- **session_body_load**：session 的部位负荷（body_part × level=high/mid/low）
- 全部保留 `raw_detail_json` 原始备份便于查错

### 5.4 训练计划
- **workout_plans**：用户保存的训练计划（`source` 区分：ai_generated / from_session / from_share）
  - `modules_json` 存整份计划结构

### 5.5 社区分享（新）
- **shared_items**：跨用户可见的分享
  - `kind`: `'pt_session'`（私教，可抄课）| `'group_class'`（团课，仅推荐）
  - 快照字段（class_name / trainer / box_name / plan_title 等）：避免 session 被删后失效
  - `view_count` / `save_count`：热度指标

### 5.6 视图
- `v_user_exercise_pr`：用户每个动作的历史最大 RM + 累计训练天数

---

## 六、核心功能模块

### 6.1 用户认证与邀请体系
- 邮箱 + 密码注册（PBKDF2 100k 轮，salt 唯一）
- **邀请码机制**：每个普通用户 1 个额度，admin 无限；30d 过期，用后作废
- Session token 30d 有效，`Bearer` 头传递
- 三级角色：`admin` / `user`；admin 可用 `?as_user=<uid>` 参数以任意用户视角查看数据
- 邀请页可生成"完整分享话术"（含邀请链接 + 邀请码 + 超猩 API Key 获取步骤）

### 6.2 超猩数据同步（`sync.ts`）
**关键设计**：分批同步 + 断点续传（避开 Workers 30s CPU 限制）

- **两阶段流程**：
  - Phase 1 (`listing`)：分月拉训练列表（`queryList`），一次 6 个月
  - Phase 2 (`processing`)：拉每 session 的 detail（`queryPersonalDetail`），10 个/批，一次 step 跑最多 3 批
- **性能优化**：
  - `Promise.all` 并行拉 detail（10 个同时发起）
  - `env.DB.batch()` 批量写 `action_sets`
  - **同批 training_id 去重** + `INSERT OR IGNORE` 兜底
- **触发方式**：
  - 手动：前端点"同步"按钮，轮询 `/api/smc/sync/step` 直到 done
  - 自动：Cron 每日 03:00 扫开了自动同步的用户
  - Admin 强制同步：`POST /api/admin/users/:id/sync` / `.../sync/step`

**典型耗时**：163 场次全量同步约 10-15s（老版 50-80s）。

### 6.3 图片代理（`img-worker`）
- 用户看到的所有动作图都走 `img.your-domain.com/img/<key>`
- 首次请求回源 `img8.supermonkey.com.cn/smartapp/personal_motion/<key>`，Cache API 存 30 天
- 白名单校验：只接受 `orp_xxx` 格式的 key，防止被当白嫖 CDN

### 6.4 LLM 动作打标（`labeler-worker`）
- **模型**：Workers AI · Llama 3.3 70B FP8
- **输出结构化**：`primary_muscles / secondary_muscles / equipment / movement_pattern / category / difficulty / unilateral`
- **严格枚举校验**：LLM 输出的肌群/器械必须在预定义白名单里，防造词
- **触发时机**：同步时如遇新 motion → 后台 fire-and-forget 调用打标 Worker，不阻塞主流程

### 6.5 AI 排训（`plan.ts`）
用户输入 → 目标部位（多选，上限 3 个）、时长、NASM 阶段、可用器械、状态（体能/酸痛/伤病）、规避天数

**流程**：
1. 目标部位 → 展开成目标肌群集合（PART_MUSCLE_MAP）
2. NASM 阶段 → 期望的 category（strength/hypertrophy/mobility 等）
3. 从 exercises 里筛出**候选池**（打标数据 + 用户能覆盖的器械 + 排除伤病相关）
4. 从最近训练历史里查用户对每个动作的 PR
5. 组装 system prompt + user prompt → 调 Llama
6. 解析 JSON，回填 exercises id → 前端 PlanResultCard 展示

**错误友好化**：
- AI 额度耗尽 (4006) → "今日小普的 AI 额度已用完，等待明天重置后使用"
- 其他 AI 异常 → "AI 教练暂时抽风，稍后再试一次吧"

**UI 交互**：
- 「深度思考中」全屏 Overlay（9 步任务清单 + 进度条 + 三点脉冲，10-20s）
- 顶部错误 Toast（红色胶囊，8s 自动消失，全局可见）

### 6.6 教练课匹配复用（`plan-candidates.ts`）
**问题**：AI 现编总有不确定性，教练排过的课往往是更好的模板。

**方案**：生成计划时**先查候选**（近 2 个月私教课），有候选就展示 3 个卡片给用户选，无候选或用户不满意再走 AI。

**三层过滤机制**（层层递进）：

**Layer 1：精确 body_part 白名单**  
完整肌群名白名单（`胸大肌 / 背阔肌 / 大圆肌 / 三角肌前束 ...`），精确对齐 `session_body_load` 实际值

**Layer 2：负荷主导性硬门槛**  
- 计算 session 上肢/下肢/核心的加权负荷（`high=3 mid=2 low=1`）
- 目标是上肢 → 要求 `upperRatio ≥ 45% && 上肢负荷 > 下肢负荷`
- 目标是下肢 → 对称条件
- 混合选择（上肢+下肢都选）或选全身 → 不做主导性过滤

**Layer 3：教练标题意图**  
- 从 `plan_part` 和 `plan_title` 提取关键词
- 用户目标上肢 → 教练明确写了"腿/臀/深蹲/硬拉"就否决
- 只用独有词（不用"推""拉""塑形"等通用词）

**打分维度**：
| 维度 | 权重 |
|---|---|
| 部位命中（session_body_load × level） | +1~+3 每部位 |
| NASM 阶段关键词匹配（P1..P5） | +2 |
| 器械覆盖 | +2 / +1 / 惩罚 |
| 伤病部位命中 | -3 |
| 15 天内近期加成 | +1 |

**复用**：用户选卡片 → `POST /api/plan/reuse/:tid` → 从库里把该 session 的完整结构还原成 PlanResult 格式。

### 6.7 训练计划管理（`Plans.tsx`）
3 个 seg 切换：

**我的计划**：
- AI 生成的、自己保存的、抄自广场的（`source` 字段区分）
- 收藏 / 重命名 / 删除 / 使用统计

**广场**：
- chip 过滤：全部 / 私教（可抄）/ 团课（推荐）
- ShareCard 左边框颜色区分：私教荧光绿，团课橙色
- 点开 ShareDetailModal：
  - **私教**：显示完整动作清单 + 「保存到我的计划」/「直接开始」
  - **团课**：显示店/教练，提示"去超猩 App 预约"

**我分享的**：我发的所有条目，可查看 view/save 数据，可撤回

### 6.8 社区分享（`shares-routes.ts`）—— 新功能
**入口**：Sessions 页每条记录（含团课）→ 点开 → 分享按钮

**类型区分**：
- **私教**（可抄课）：有完整动作数据，广场上显示模块和动作清单
- **团课**（只推荐）：没有动作详情，广场上显示店/教练/次数，别人看到能去超猩 App 预约

**抄课**：`POST /api/shares/:id/save` → 从发布者的 session 提取 modules → 塞进抄课者的 `workout_plans` 表（`source='from_share'`）。**原作者的 PR 不带过去**，每个用户练自己的重量。

**统计**：`view_count`（查看数）+ `save_count`（被抄次数），激励发布者。

### 6.9 战况室（`command-center-routes.ts` / `CommandCenter.tsx`）—— 新功能
**定位**：**首页 · 面向"今天该干嘛"的实时决策**（与统计页做严格边界切分，见 §7）

**5 大模块**：

**① Hero · 今日战况**（`GET /api/cc/briefing`）
- 状态：`fresh / ready / should-train / streak-risk / broken` 五级 + 对应颜色
- 主指标：累计训练天数、当前连击、最长连击
- **今日建议练**：3 天内没练过、且距上次训练最久的部位（前 3 个）
- CTA：按状态动态文案

**② 本周报**（`GET /api/cc/weekly`）
- 3 大指标：训练次数、容量（吨）、总组数
- 环比徽章（↑↓ 荧光绿升 / 红降 / 灰持平）

**③ PR 榜**（`GET /api/cc/prs`）
- **本月新 PR**：⭐ 徽章 + `从 X → Y +Δ`
- **冲关推荐**：🎯 差 0.5-5kg 才推荐（下一个 5 的整数倍）

**④ 部位平衡雷达**
- **SVG 手写 7 边形雷达图**（胸/背/肩/臂/腹核心/臀/腿）
- 4 层网格 + 荧光绿数据多边形 + 数据点
- 底部提示："最久没练：X（Y 天前），今天可以加进训练"

**关键实现：双通道部位判定**  
用于最近 3 天已练部位、各部位距上次天数、周雷达图。
- **优先**：`session_body_load` 表（超猩粗粒度标签）
- **兜底**：`action_motions × exercises.primary_muscles`（LLM 打标细粒度）
- 解决：有些私教 session 没有 body_load（超猩不填），但实际做了动作 —— 靠打标数据兜底

### 6.10 数据统计（`Data.tsx` · 生涯档案）
6 大模块：

1. **累计训练容量** / 场次数（生涯总账）
2. **近 12 个月柱状图**（固定 12 格骨架槽 + 有数据月份荧光绿填充）
3. **部位负荷 BODY LOAD**（全期 body_part 聚合 high/mid/low）
4. **练过的肌群 MUSCLES**（primary_muscles 打标数据聚合）
5. **力量增长 STRENGTH GROWTH** —— **上下肢分栏**，各 3 个
   - 同名 motion 合并（按 `exercises.name`），首日 max vs 峰值 max
6. **最近半年热门 HOT MOTIONS** —— **上下肢分栏**，各 3 个
   - 综合分 = 0.6×容量归一化 + 0.4×天数归一化，橙色渐变
7. **训练地图 TOP CLASSES** —— 团课 class_name 按次数 top 5

**上下肢分组判定**：用 `exercises.primary_muscles` 打标数据 + SQL CASE 表达式：
- **UPPER**：胸大肌 / 背阔肌 / 大圆肌 / 菱形肌 / 斜方肌 / 三角肌 / 肱二头肌 / 肱三头肌 / 前臂
- **LOWER**：股四头肌 / 腘绳肌 / 臀大肌 / 臀中肌 / 臀小肌 / 小腿 / 内收肌 / 胫骨 / 竖脊肌
- 复合动作（primary_muscles 同时有上下肢肌群）→ 用 INSTR 位置判定归属

### 6.11 管理后台（Admin 独立路由 `/#admin`）
- 用户列表（含 smc 绑定、场次数、最近同步）
- 用户强制同步 / 重置密码 / 删除用户
- 邀请码全量查看
- 同步任务日志

---

## 七、页面边界：战况室 vs 统计

**核心原则**：
> 战况室看"这一周"，统计看"这一辈子"  
> 战况室每次打开都在变化，统计一年内都差不多  
> 战况室每个数字后面跟着「所以你该…」，统计是「你已经…」

| 维度 | 战况室（近期决策） | 统计（历史档案） |
|---|---|---|
| 时态 | 现在 / 未来 | 过去 / 全景 |
| 视角 | 教练视角 | 分析师视角 |
| 用户来干嘛 | 决策"今天怎么练" | 复盘"练得怎样" |
| 类比 | 每日站会 | 年终总结 |
| 训练量 | 本周 3 次 / 12.5t · 环比 +2t | 21 个月共 163 次 / 240t |
| PR | 本月新破 2 个 · 距下 PR 差 5kg | 生涯前 3 delta：硬拉 +140 / 深蹲 +90 |
| 部位分布 | 雷达图（近 7 天）显示"偏了" | hbar 图（全期）显示总覆盖 |
| 打卡 | 连击天数 / 距上次训练 | 12 月柱状图（全年） |

---

## 八、API 端点一览

### 公开
- `POST /api/auth/register` `{ email, password, display_name?, invite_code }`
- `POST /api/auth/login` `{ email, password }`

### 已登录（Bearer token）
- `GET /api/auth/me`
- `POST /api/auth/logout`
- `PATCH /api/settings` — 自动同步开关
- `GET /api/invites/mine` / `POST /api/invites/create`

### 超猩绑定与同步
- `POST /api/smc/bind` `{ token }`
- `POST /api/smc/unbind`
- `POST /api/smc/sync` `{ kind: "full" | "incremental" }` → `{ job_id }`
- `POST /api/smc/sync/step` `{ job_id }` → 轮询获取进度

### 业务查询（支持 admin `?as_user=<uid>`）
- `GET /api/exercises` `?limit=&offset=&search=`
- `GET /api/exercises/:motionId`
- `GET /api/sessions` `?limit=&offset=&month=&type=`
- `GET /api/sessions/:trainingId`
- `POST /api/sessions/:trainingId/save-as-plan`
- `GET /api/muscles` / `GET /api/equipment`

### 统计（Stats · 长期）
- `GET /api/stats/monthly` — 近 12 月
- `GET /api/stats/body-part` — 部位负荷
- `GET /api/stats/strength-growth` — 上下肢各 3 个力量增长
- `GET /api/stats/hot-motions` — 上下肢各 3 个热门动作
- `GET /api/stats/top-classes` — Top 5 团课
- `GET /api/stats/pr/:motionId` — 单动作 PR 时间线

### 战况室（Command Center · 短期决策）
- `GET /api/cc/briefing` — 今日战况 + 连击 + 推荐部位
- `GET /api/cc/weekly` — 本周三指标 + 环比 + 雷达
- `GET /api/cc/prs` — 本月新 PR + 冲关列表

### AI + 计划
- `POST /api/ai/plan` — LLM 排训
- `POST /api/plan/candidates` — 教练课候选
- `POST /api/plan/reuse/:trainingId` — 复用某节课
- `GET/POST/PATCH/DELETE /api/plans*` — 计划 CRUD

### 社区分享
- `POST /api/shares` — 发布分享（自动判 kind；同 session 唯一）
- `GET /api/shares?kind=` — 广场列表
- `GET /api/shares/mine` — 我发的
- `GET /api/shares/:id` — 详情（view +1；私教含 modules）
- `DELETE /api/shares/:id` — 撤回
- `POST /api/shares/:id/save` — 抄课到自己计划（仅私教）

### Admin 独占（`/api/admin/*`）
- `GET /api/admin/users` / `DELETE /api/admin/users/:id`
- `POST /api/admin/users/:id/sync` / `.../sync/step`
- `POST /api/admin/users/:id/reset-password`
- `GET /api/admin/invites` / `POST /api/admin/invites`
- `GET /api/admin/sync-jobs`

---

## 九、前端 UI 设计要点

### Tabbar（底部/侧栏）
```
[战况] [生成] [计划] [动作库] [数据] [我的]
```
默认落地：`#home`（战况室）

### 视觉规范
- **暗色主题**：`--bg: #0A0A0C` + `--surface: #121216`
- **主色**：荧光绿 `--accent: #CDFF57`
- **次色**：橙色 `#ff8c00`（用于下肢分组、警告状态、冲关目标）
- **危险色**：`--danger: #FF6060`
- **字体**：等宽数字用 `--num` 变量，正文用无衬线

### 交互反馈
- AI 排训"深度思考中" Overlay（9 步任务清单 + 进度条 + 三点脉冲）
- 顶部错误 Toast（红色胶囊，8s 自动消失，点击关闭）
- 数据加载骨架槽（12 格月份柱铺满 100% 高做骨架）

### 组件复用
- `Icon` 内联 SVG（无第三方图标库依赖）
- `PlanResultCard` 共用于 AI / 复用 / 已保存计划 / 抄课
- `Modal` 通用弹层
- 上下肢分组标题（荧光绿点 = 上肢，橙色点 = 下肢）

---

## 十、部署与运维

### 部署命令
```bash
# 本地检查与测试
npm run typecheck
npm test

# 后端（三个 Worker 均已开启 observability logs & traces）
cd api-worker && wrangler deploy
cd img-worker && wrangler deploy
cd labeler-worker && wrangler deploy

# 前端
cd web && npm run build && wrangler pages deploy dist --project-name=gym-log-web

# 数据库 schema / 增量迁移
wrangler d1 execute gym-log --remote --file schema_v2.sql
# 或仅同步历史漂移结构：wrangler d1 execute gym-log --remote --file migrations/001_sync_schema_drift.sql
```

### 关键环境变量 / Secret
- `CLOUDFLARE_API_TOKEN` — 部署用
- `SMC_TOKEN_KEY` — AES-GCM 加密超猩 token 的密钥（Worker secret）
- `ADMIN_EMAIL` — 注册后自动 role=admin 的邮箱

### 域名
- `app.your-domain.com` — 前端 Pages
- `api.your-domain.com` — 主 API Worker
- `img.your-domain.com` — 图片代理 Worker

### 定时任务
- **每日 UTC 19:00（北京 03:00）**：Cron 扫开了 `auto_sync_enabled` 的用户，跑增量同步（距上次 >20h）

### Git 分支
- `main` — 稳定版
- `feature/command-center` — 战况室 + 双通道部位判定（当前）

---

## 十一、已解决的关键技术难点

| 难点 | 方案 |
|---|---|
| Workers 30s CPU 限制 vs 163 场同步 | 分批 + 轮询 + `Promise.all` 并行 detail |
| D1 UNIQUE 冲突（跨月同 tid） | 单批去重 + `INSERT OR IGNORE` |
| 同名动作被拆成多个 motion_id | 统计 SQL 按 `exercises.name` 聚合 |
| 部位判定：body_load 缺失时误判"没练过" | **双通道**：body_load 优先 + primary_muscles 兜底 |
| 教练课匹配：下肢课混入上肢结果 | 三层过滤：精确白名单 + 负荷主导性 + 标题意图 |
| 上下肢动作自动分类 | SQL CASE + INSTR 判定 primary_muscles 归属 |
| 超猩 token 泄露风险 | Web Crypto AES-GCM 加密 + 密钥放 Worker secret |
| 图片全走超猩 CDN 白嫖不稳 | 自建 img.your-domain.com + Cache API 30d |
| Workers AI 免费额度耗尽 | 错误码 4006 识别 + 友好文案 |
| 教练课复用 vs AI 排训 | 先查候选，无匹配再降级 AI |
| 团课不可分享 | 允许分享但只推荐（无 modules），点开显示店/教练/预约提示 |
| 移动端 vs 桌面端一套代码 | Grid + Sticky CTA + tabbar/sidebar 分工 |
| 战况室 vs 统计页职责重合 | 明确边界表：时态 / 视角 / 用户意图三维切分 |

---

## 十二、成本估算（Cloudflare 免费额度内）

| 资源 | 免费额度 | 当前用量 |
|---|---|---|
| Workers 请求数 | 100k/天 | < 1k/天 |
| D1 读行 | 5M/天 | < 100k/天 |
| D1 写行 | 100k/天 | 同步日 ~20k |
| D1 存储 | 5GB | ~13MB |
| Workers AI | 10k neurons/天 | 3-5 次 AI 排训用完 |
| Pages 请求 | 无限 | - |
| Cache API | 无限（受 Colo 存储影响） | - |

**结论**：**每月成本 = 0 元**，只要用户量 < 100 和 AI 排训每人每天不超过 3 次。

---

## 十三、未来可扩展点

- [ ] 打卡热力图（GitHub 贡献图风格，年度全景）
- [ ] NASM 阶段追踪进度条（P1..P5 当前位置 + 达标动作数）
- [ ] 伤病 & 疲劳标记 → AI 排训自动规避
- [ ] PR 时间线折线图（6 个重点动作历史）
- [ ] 训练计划模板市场（用户互相分享，进阶版广场）
- [ ] 动作视频（超猩原始动图）—— 目前只是静态图
- [ ] 数据导出（JSON/CSV）
- [ ] PWA 离线支持
- [ ] Web Push 提醒（超猩课程前 1h、断档 5 天提醒）
- [ ] iOS/Android 原生壳（Capacitor）

---

**Maintained by**: [@aiherman](https://github.com/aiherman) · gym-log v1.5（Command Center）
