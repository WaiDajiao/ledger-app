# 公司项目借支核销台账

个人自用的公司项目借支核销台账：记录项目、借支、可用代管资金、支出、报销、清账与凭证，支持在手机上安装为 PWA（添加到主屏幕）随时记账。

> 单账号、个人自用；仓库只包含代码与部署模板，**不包含任何账本数据**。

## 功能

- 项目：新建 / 编辑 / 归档，项目下借支、支出、报销汇总
- 借支：编辑金额、日期、用途、备注；登记到账；可用代管资金；退还 / 转出；作废
- 支出：多人分摊、出资方式、发票 / 凭证上传、金额锁定、编辑与作废
- 报销：草稿编辑 → 审批中 → 已批准 → 已交纸质 → 已清账，各阶段可回退；长按 / 左滑删除草稿或驳回单
- 个人垫付与收回、凭证库、待办、数据体检、完整 ZIP 备份
- 深色 / 亮色主题、PWA（Service Worker + manifest）、手机端响应式界面

## 技术栈

- 前端：React + Vite + TypeScript + React Query
- 后端：Node + Fastify + TypeScript
- 数据库：SQLite（Node 内置 `node:sqlite`）
- 认证：Argon2id 密码哈希、HttpOnly 会话 Cookie、登录限流与账号锁定、Origin 校验

## 本地运行

要求 Node.js ≥ 22.13（推荐 24 LTS，`node:sqlite` 默认可用）。

```bash
npm install
npm run build
LEDGER_PASSWORD='至少10位的密码' npm run set-password
npm start          # http://127.0.0.1:3000
```

Windows 下也可以直接双击 `start-local.bat`（首次会自动安装依赖并构建）。

开发模式：`npm run dev`；检查：`npm run typecheck`、`npm test`。

## 数据与隐私

- 数据保存在 `DATA_DIR`（默认 `./data`）：`ledger.sqlite`、`uploads/`、`backups/`。
- 数据目录、`.env`、`dist/`、`node_modules/` 等均已写入 `.gitignore`，不会进入仓库。
- 数据库只保存密码哈希（Argon2id），不保存密码明文。

## 部署

仓库提供 `Dockerfile`、`deploy/docker-compose.yml`、`deploy/Caddyfile` 与 `deploy/.env.example` 作为容器化 + HTTPS 反向代理模板；也可部署到任何能运行 Node 24 的环境，并通过 HTTPS 反向代理（如 Cloudflare Tunnel）暴露，供手机 PWA 使用。

更详细的本机使用说明见 [README-运行说明.md](./README-运行说明.md)。
