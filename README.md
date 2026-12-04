# Gym Log · 训练日志与 AI 排训工作台

基于 **Cloudflare 全栈免费层**（Workers + D1 + Workers AI + Pages + Cron Triggers）构建的个人健身训练记录、超猩私教课同步与 AI 智能排训平台。

> 想要快速部署属于自己的一套服务？请直接查看 **[Cloudflare 完整自部署指南 (DEPLOY.md)](./DEPLOY.md)**。

---

## 核心功能

- **超猩训练记录同步**：绑定个人超猩 CLI Token（AES-GCM 加密存储于 D1），分批增量拉取私教课与团课历史，支持每日定时自动同步（北京时间 03:00）。
- **战况室 (Command Center)**：近况总览、双通道部位训练负荷判定（历史负荷 + 动作肌群兜底）、连续训练与恢复节奏追踪。
- **AI 智能排训**：结合历史训练记录与可用动作库，调用 Cloudflare Workers AI（Llama 3.3 70B）生成结构化训练计划，优先复用或匹配历史教练课方案，支持计划收藏、编辑与跟练执行（Plan Runner）。
- **动作库与自主训练**：内置动作肌肉群、器械、动作模式、难度与单双侧标签；支持自主训练打卡与历史 Session 明细回看。
- **图片边缘缓存代理 (`img-worker`)**：基于 Cloudflare Cache API 将动作示意图缓存在边缘节点（30 天 TTL），提升加载速度与稳定性。
- **邀请制多用户与分享广场**：管理员免邀请码注册，可生成邀请码邀请好友；支持训练计划/课程在社区广场内分享与复用。

---

## 技术栈与架构

| 模块 | 目录 | 技术栈 | 部署目标 |
|---|---|---|---|
| 前端 Web / PWA | `web/` | React 18 + TypeScript + Vite | Cloudflare Pages |
| 主 API | `api-worker/` | Cloudflare Workers + TypeScript | Cloudflare Workers |
| 图片边缘代理 | `img-worker/` | Cloudflare Workers + Cache API | Cloudflare Workers |
| 动作打标工具（可选） | `labeler-worker/` | Cloudflare Workers + Workers AI | Cloudflare Workers |
| 数据库 | `schema_v2.sql` | Cloudflare D1 (SQLite) | Cloudflare D1 |
| AI 推理 | — | Cloudflare Workers AI | 内置绑定 `AI` |

更多系统设计、数据库表结构与接口细节见 [ARCHITECTURE.md](./ARCHITECTURE.md)。

---

## 零成本运行（Cloudflare Free Tier）

整套服务仅依赖 Cloudflare 免费层级即可满足个人及小圈子（10 人以内）日常使用：

- **Workers Free**：100,000 次请求 / 天
- **D1 Free**：500 万行读取 / 天、10 万行写入 / 天、5 GB 存储
- **Workers AI Free**：10,000 Neurons / 天
- **Cloudflare Pages Free**：无限带宽、500 次构建 / 月
- **Cron Triggers**：默认配置每日 1 次定时同步（`0 19 * * *`）

---

## 目录结构

```text
gym-log/
├── api-worker/             # 主业务 API Worker（含单元测试 api-worker/tests/）
│   └── wrangler.example.toml
├── img-worker/             # 动作图片边缘缓存代理 Worker
│   └── wrangler.example.toml
├── labeler-worker/         # 可选：AI 批量动作打标工具 Worker
│   └── wrangler.example.toml
├── web/                    # React + Vite 前端应用
│   └── .env.example
├── migrations/             # 旧库增量迁移脚本（全新安装无需执行）
├── schema_v2.sql           # 完整 D1 初始化表结构
├── DEPLOY.md               # Cloudflare 从零自部署教程
└── ARCHITECTURE.md         # 架构与设计文档
```

---

## 本地快速校验

```bash
# 安装根目录依赖（wrangler）与前端依赖
npm install
npm --prefix web install

# 类型检查与单元测试
npm run typecheck
npm test

# 构建前端
npm --prefix web run build
```

部署步骤与密钥配置详见 **[DEPLOY.md](./DEPLOY.md)**。
