# Cloudflare 自部署指南

本文档演示如何从零在 **Cloudflare Free 免费账号** 上部署一整套 `gym-log`（包括 D1 数据库、图片代理 Worker、主 API Worker 与前端 Pages）。

> **不需要自备域名也能部署**：Cloudflare 原生提供 `*.workers.dev` 与 `*.pages.dev` 免费二级域名，开箱即用；如果你已在 Cloudflare 托管了自定义域名，也可以按文末说明一键绑定。

---

## 一、前置准备

1. **Cloudflare 账号**：免费注册即可，无需绑定升级到 Workers Paid。
2. **本地环境**：Node.js 20+、`npm`、`openssl`（macOS / Linux 自带）。
3. **克隆仓库并安装依赖**：
   ```bash
   git clone <你的仓库地址> gym-log
   cd gym-log
   npm install
   npm --prefix web install
   ```
4. **登录 Wrangler CLI**：
   ```bash
   npx wrangler login
   ```
   按终端提示在浏览器中完成授权；若尚未注册过 `workers.dev` 子域名，首次部署 Worker 时可直接在 Cloudflare Dashboard 的 **Workers & Pages** 页面或按 Wrangler 引导免费创建一次。

---

## 二、创建并初始化 D1 数据库

1. 创建名为 `gym-log` 的 D1 数据库：
   ```bash
   npx wrangler d1 create gym-log
   ```
   命令输出中会包含 `database_id`（形如 `xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx`），请记录下来备用。

2. 初始化数据库表结构：
   ```bash
   npx wrangler d1 execute gym-log --remote --file=schema_v2.sql
   ```
   > 说明：`schema_v2.sql` 已包含当前全部最新表与字段；`migrations/001_sync_schema_drift.sql` 仅用于升级历史旧库，**全新部署无需执行**。

---

## 三、部署图片代理 `img-worker`

`img-worker` 会根据访问域名自动使用 `${url.origin}/img/...` 作为 Cache API 键，无需修改源码即可适配任意 `workers.dev` 或自定义域名。

1. 复制配置模板：
   ```bash
   cp img-worker/wrangler.example.toml img-worker/wrangler.toml
   ```
2. 如需绑定自定义域名（可选），取消 `img-worker/wrangler.toml` 中 `[[routes]]` 注释并填入你的域名（如 `img.your-domain.com`）。
3. 部署：
   ```bash
   npx wrangler deploy -c img-worker/wrangler.toml
   ```
   记下部署成功后输出的地址，例如 `https://gym-log-img.<your-subdomain>.workers.dev`（或你的自定义域名 `https://img.your-domain.com`）。

---

## 四、配置并部署主 API `api-worker`

1. 复制配置模板：
   ```bash
   cp api-worker/wrangler.example.toml api-worker/wrangler.toml
   ```

2. 编辑 `api-worker/wrangler.toml`：
   - 将 `database_id = "YOUR_D1_DATABASE_ID"` 替换为第二步获得的真实 `database_id`；
   - 将 `[vars]` 下的 `IMG_PROXY_BASE` 修改为第三步的 `img-worker` 地址，**末尾必须保留 `/img/`**：
     ```toml
     [vars]
     IMG_PROXY_BASE = "https://gym-log-img.<your-subdomain>.workers.dev/img/"
     ```
     > 如果暂时不部署 `img-worker`，可将 `IMG_PROXY_BASE` 设为空字符串 `""`，系统会自动回退使用原图链接。
   - （可选）如使用自定义域名（例如 `api.your-domain.com`），取消 `[[routes]]` 注释并填写域名。

3. **写入必需的运行期 Secrets**（密钥加密存在 Cloudflare 服务端，绝不写入配置文件）：
   - **管理员邮箱 `ADMIN_EMAIL`**：注册时与该邮箱一致的账号将自动成为管理员（`role = 'admin'`），**首次注册免邀请码**并默认获得 5 个邀请名额：
     ```bash
     npx wrangler secret put ADMIN_EMAIL -c api-worker/wrangler.toml
     ```
   - **超猩 Token 加密密钥 `SMC_TOKEN_KEY`**：必须是 **32 字节（256-bit）的 Base64 字符串**，用于 AES-GCM 加密存储用户的超猩 CLI Token。使用以下命令生成后粘贴填入：
     ```bash
     openssl rand -base64 32
     npx wrangler secret put SMC_TOKEN_KEY -c api-worker/wrangler.toml
     ```
     > 注意：`SMC_TOKEN_KEY` 一旦开始使用请妥善备份且不要随意更换，否则已保存的超猩 Token 需要用户重新绑定。

4. 部署 `api-worker`：
   ```bash
   npx wrangler deploy -c api-worker/wrangler.toml
   ```

5. 验证健康检查接口：
   ```bash
   curl https://gym-log-api.<your-subdomain>.workers.dev/healthz
   ```
   预期返回：`{"ok":true,"name":"gym-log-api"}`。

---

## 五、（可选）部署动作打标工具 `labeler-worker`

仅当你需要手动批量调用 `/label` 接口为动作生成肌群/器械标签时才需要部署（日常同步和 AI 排训均已内置在 `api-worker` 中）：

```bash
cp labeler-worker/wrangler.example.toml labeler-worker/wrangler.toml
openssl rand -hex 32   # 生成随机访问令牌，在下一步粘贴
npx wrangler secret put ADMIN_TOKEN -c labeler-worker/wrangler.toml
npx wrangler deploy -c labeler-worker/wrangler.toml
```

---

## 六、构建并部署前端到 Cloudflare Pages

### 方式 A：本地构建 + Wrangler 一键推送（推荐，最简单）

1. 配置生产环境 API 地址：
   ```bash
   cp web/.env.example web/.env.production
   ```
   编辑 `web/.env.production`，将 `VITE_API_BASE` 改为第四步的 `api-worker` 地址（**末尾不要带斜杠**，例如 `https://gym-log-api.<your-subdomain>.workers.dev` 或 `https://api.your-domain.com`）。

2. 构建前端静态资源：
   ```bash
   npm --prefix web run build
   ```

3. 首次创建 Pages 项目并部署 `web/dist`：
   ```bash
   npx wrangler pages project create gym-log-web --production-branch main
   npx wrangler pages deploy web/dist --project-name gym-log-web
   ```
   部署完成后会获得 `https://gym-log-web.pages.dev` 访问地址。后续更新只需重新执行 `npm --prefix web run build` 和 `npx wrangler pages deploy web/dist --project-name gym-log-web`。

### 方式 B：关联 GitHub 自动构建（Cloudflare Dashboard）

1. 在 Cloudflare Dashboard 进入 **Workers & Pages → Create → Pages → Connect to Git**，选择你的仓库。
2. 构建配置：
   - **Root directory**：`web`
   - **Build command**：`npm run build`
   - **Build output directory**：`dist`
3. 在 **Environment variables (Production)** 中添加：
   - `VITE_API_BASE` = `https://gym-log-api.<your-subdomain>.workers.dev`（或你的自定义 API 域名）
4. 保存并触发部署。

> **关于自定义域名**：`api-worker` 已配置 `Access-Control-Allow-Origin: *`，因此 `*.pages.dev` 与任意自定义域名均可直接跨域调用 API。若需给 Pages 绑定自定义域名（如 `app.your-domain.com`），可在 Dashboard 的 **Pages 项目 → Custom domains** 中添加。

---

## 七、首次登录与初始化使用

1. 打开部署好的前端地址，点击注册：
   - **管理员首次注册**：使用你在 `ADMIN_EMAIL` 中填写的邮箱注册，**邀请码留空即可**，系统会自动授予管理员权限与 5 个邀请名额。
2. 登录后前往「绑定超猩账号」页面，填入你自己的超猩 CLI Token（`sm_cli_...`），保存后触发一次全量同步。
3. 如需邀请朋友使用：在邀请管理页面生成邀请码发给朋友，朋友凭邀请码注册并绑定各自的超猩 Token 即可隔离使用。
4. **自动定时同步**：`api-worker` 默认配置了 `crons = ["0 19 * * *"]`（每天 UTC 19:00，即北京时间次日 03:00），在账号设置中开启「自动同步」的用户会被自动增量同步。

---

## 八、本地开发联调

```bash
# 1. 创建本地 Worker 密钥文件（已被 .gitignore 忽略）
cat <<'EOF' > api-worker/.dev.vars
ADMIN_EMAIL=you@example.com
SMC_TOKEN_KEY=<用 openssl rand -base64 32 生成的值>
EOF

# 2. 启动本地 api-worker（默认端口 8787）
npx wrangler dev -c api-worker/wrangler.toml

# 3. 另开终端启动前端（未设置 VITE_API_BASE 时默认请求 http://127.0.0.1:8787）
npm --prefix web run dev
```

---

## 九、免费额度与安全检查清单

### 免费额度参考
只要你的 Cloudflare 账号处于 **Free 计划**，Workers / D1 / Workers AI 超出每日免费配额时会被限流报错（例如 AI 额度耗尽时页面会提示友好错误），**不会在未升级付费计划或未设置超额计费的前提下产生额外扣费**。日常建议保持：
- 仅面向自己或少数好友使用；
- 关闭不需要的 `observability` 采样或保持默认低频使用；
- 定期在 Cloudflare Dashboard 的 **Billing** 页面确认账户计划状态。

### 推送代码前安全自检
请确保**永远不要**将以下内容提交到公开 Git 仓库：
- `api-worker/wrangler.toml`、`img-worker/wrangler.toml`、`labeler-worker/wrangler.toml`（含个人 D1 ID 与域名）
- `web/.env.production`、`api-worker/.dev.vars`、`.env`
- 任何真实超猩 `sm_cli_...` Token、Cloudflare API Token、或个人 D1 数据库导出文件（`*.db` / `*.sql`）

仓库内置的 `.gitignore` 已默认屏蔽上述文件；公开仓库仅保留 `*.example.toml` 与 `web/.env.example` 模板。
