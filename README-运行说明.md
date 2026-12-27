# 公司项目借支核销台账 · P2 本地版

## 现在怎么启动

双击：

`start-local.bat`

等几秒，浏览器会自动打开：

`http://127.0.0.1:3000`

然后输入你的访问密码即可。

## 手机使用与上线部署

- 本机运行：`start-local.bat`（同以前）。
- 已支持 PWA：手机浏览器打开后「添加到主屏幕」，即可像 App 一样全屏打开（设置页有操作说明）。
- 部署到云服务器：使用仓库内 `deploy/` 目录（`Dockerfile`、`docker-compose.yml`、`Caddyfile`、`.env.example` 模板）。
- 服务器上设置密码：`LEDGER_PASSWORD='至少10位密码' node scripts/set-password.mjs`（或 `npm run set-password`）。

## 数据放在哪里

数据目录由 `DATA_DIR` 指定，默认是项目下的 `./data`（不要提交到仓库）：

- 数据库：`<DATA_DIR>/ledger.sqlite`
- 附件：`<DATA_DIR>/uploads`
- 备份：`<DATA_DIR>/backups`

数据库里只保存密码哈希，不保存密码明文。

## 当前已完成（P2 核心流程）

- React + Vite + TypeScript 前端
- Node + Fastify + TypeScript 后端
- SQLite 数据库和迁移
- 首次账号密码、登录、退出、会话 Cookie
- 登录限流、密码哈希、Origin 校验
- 默认人员：我（其他人员可在设置里添加/删除）
- 深色 / 亮色主题（设置里切换并记住）
- 项目列表、创建项目、编辑项目、项目详情、项目下借支/支出/报销记录、归档/恢复项目
- 借支、编辑借支（金额/日期/用途/备注；项目和挂账人不可改）、登记到账、可用代管资金、退还/转出、作废借支/到账
- 支出、编辑支出（按引用与报销状态锁定金额类字段）、多人分摊、三种出资方式、发票/凭证上传、作废支出
- 报销新建/草稿编辑、三金额拆分、提交后直达审批中、审批通过/回退到上一步/确认纸质已交、清账/反清账
- 个人垫付与收回
- 凭证库（汇总支出上传的发票和凭证，可按全部 / 凭证 / 发票筛选）、八类待办
- 设置：主题切换、人员添加/删除、修改密码、数据体检、完整 ZIP 备份
- 列表服务端筛选、总数与加载更多；默认日期按本机时区；会话过期自动回登录页

## 验收 / 演示数据（单独目录，不影响正式数据）

```powershell
$env:DATA_DIR='.\accept-data'
$env:PORT='3102'
npm start
```

## 开发命令

```text
npm install
npm run dev        # 前端 Vite + 后端 tsx 同时启动
npm run typecheck
npm test
npm run build
npm start
```
