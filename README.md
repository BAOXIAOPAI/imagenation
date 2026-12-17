<div align="center">

# Imagenation

**把灵感变成图像：一个运行在 Cloudflare 边缘网络上的中文 AI 生图与 MCP 服务。**

面向创作者与课程评审的在线体验项目，集成多风格工作台、参考图编辑、积分账户、账户级 MCP 和轻量管理后台。

[在线体验](https://imagenation.us.ci) · [BS 课程体验说明](https://imagenation.us.ci/auth) · [部署与运维文档](docs/staging-cloudflare.md)

[![Cloudflare Workers](https://img.shields.io/badge/Cloudflare-Workers-F38020?logo=cloudflare&logoColor=white)](https://developers.cloudflare.com/workers/)
[![D1](https://img.shields.io/badge/Cloudflare-D1-F38020?logo=cloudflare&logoColor=white)](https://developers.cloudflare.com/d1/)
[![R2](https://img.shields.io/badge/Cloudflare-R2-F38020?logo=cloudflare&logoColor=white)](https://developers.cloudflare.com/r2/)
[![Durable Objects](https://img.shields.io/badge/Cloudflare-Durable%20Objects-F38020?logo=cloudflare&logoColor=white)](https://developers.cloudflare.com/durable-objects/)
[![TanStack Start](https://img.shields.io/badge/TanStack-Start-FF4154?logo=tanstack)](https://tanstack.com/start)
[![Better Auth](https://img.shields.io/badge/Auth-Better%20Auth-111111)](https://www.better-auth.com/)
[![MCP](https://img.shields.io/badge/MCP-Streamable%20HTTP-6C5CE7)](https://modelcontextprotocol.io/)
[![Live Demo](https://img.shields.io/badge/Live%20Demo-imagenation.us.ci-2EA44F?logo=cloudflare&logoColor=white)](https://imagenation.us.ci)

</div>

> **项目定位**：面向课程展示和实际体验的全栈 AI 图像生成 SaaS。前端工作台通过 Cloudflare Workers 提供服务，D1 管理账户、任务与积分，SQLite Durable Objects 协调调度，R2 保存私有生成结果；推理由配置的上游通道完成。

## 目录

- [在线体验与 BS 课程快速体验](#在线体验与-bs-课程快速体验)
- [首页工作台](#首页工作台)
- [核心功能亮点](#核心功能亮点)
- [系统架构](#系统架构)
- [本地开发与验证](#本地开发与验证)
- [Cloudflare 部署与运维](#cloudflare-部署与运维)
- [项目文档](#项目文档)

## 在线体验与 BS 课程快速体验

**线上地址：** [https://imagenation.us.ci](https://imagenation.us.ci)

1. 打开 [登录 / 注册页](https://imagenation.us.ci/auth)。
2. 点击「**BS 课程可使用指定账号体验**」，页面会自动填入课程体验账号，无需手动复制凭据。
3. 点击登录即可进入工作台。体验账号固定 **50 次/日**生图上限，并支持多地并发登录；MCP 与网页端共享账号额度及积分。
4. 请勿在公开截图、录屏或讨论中展示任何 MCP Bearer Key。首次进入 MCP 面板时可查看接入说明，但不需要为了阅读本 README 创建或公开密钥。

> 课程账号凭据由体验入口按需填入，不在此处重复列明；请勿将账号信息写入代码、日志或公开 issue。该账号适用于课程评审体验，不承诺个人数据隔离。

<p align="center">
  <img src="docs/screenshots/auth-bs-demo.png" alt="线上公开注册与 BS 课程体验入口" width="720">
</p>

## 首页工作台

桌面端工作台将提示词、风格、尺寸、生成模式与速度选项放在左侧，右侧展示宽敞的多场景风格预览。以下截图取自线上页面（1440 × 900）。

<p align="center">
  <img src="docs/screenshots/home-workbench.png" alt="Imagenation 首页生图工作台及多风格预览画廊" width="100%">
</p>

## 核心功能亮点

### 1. 七种文生图风格与多场景预览

提供七种风格选择：**通用全能、自然写实、半写实厚涂、经典日漫、氛围插画、清透动漫、现代动漫**。风格卡片包含多场景轮播预览，支持触控板或鼠标左右滑动切换；部分动漫风格会提示英文提示词更容易获得预期效果。

另有「智能改图」专用编辑风格，最多可添加 **16 张参考图**，并可在提示词中使用 `<image1>` 等标记关联图片。改图模式下可使用支持编辑的风格（例如通用全能）。

### 2. 改图、极速档与可复现种子

- **改图 / 参考（`mode=edit`）**：上传参考图后按编辑任务处理；单张支持 ≤ 8 MB（PNG / JPG / WebP），由 Worker 接收校验后直接中转至上游参考图接口，**不写入本站 R2、不占用 512 MiB 图片存储预算**（24 小时自动过期）。
- **Turbo 极速模式**：在工作台选择速度档，具体可用能力由当前风格与通道配置决定。
- **固定随机种子**：高级选项可指定 `seed`，用于在支持的通道中提升结果复现性；留空则自动随机。

<p align="center">
  <img src="docs/screenshots/edit-mode.png" alt="改图模式、参考图上传、速度档和随机种子选项" width="100%">
</p>

### 3. 账户级 MCP 生图服务

登录后从首页打开「MCP 接入」，为自己的账户创建专用 API Key，并在支持 MCP 的 AI 客户端中使用。服务采用 **Streamable HTTP**，每个账户对应 `/mcp/<userId>` 入口，密钥通过 `Authorization: Bearer <API_KEY>` 传递，**不要拼入 URL**。

- 普通额度为 **50 张/日**；有效 **24 小时 MCP 日卡**可解除日张数限制，生成仍按模型定价扣积分。
- 每次批量请求支持 **1–5 张**，统一校验额度与积分并原子扣费，避免部分扣费后只创建部分任务。
- 生成结果完成后需在 **15 分钟**内领取一次；领取即删除，建议客户端及时保存。
- 面板提供密钥管理、账户额度概况和「复制给 AI」提示词，便于快速描述接入需求。
- 密钥创建后完整值仅显示一次；如怀疑泄露，请立即撤销并重新创建。

<p align="center">
  <img src="docs/screenshots/mcp-guide.png" alt="登录后首页账户专属 MCP 接入面板；截图不包含任何明文密钥" width="720">
</p>

### 4. 积分、兑换与套餐

积分账户支持每日签到、邀请奖励、卡密兑换和套餐商城。卡密通过 **SHA-256** 哈希校验；为支持管理员受控导出，卡密密文采用 **AES-256-GCM** 保护。站点支持公开注册，也可由管理员切换为邀请制。

<p align="center">
  <img src="docs/screenshots/credits-shop.png" alt="积分余额、每日签到、积分商城入口和卡密兑换" width="720">
</p>

### 5. Prompt Studio、公告与后台管理

- **提示词助手（Prompt Studio BYOK）**：由用户自行配置兼容服务的 API Key；Key 保存在当前页面内存中，浏览器端请求还取决于服务商 CORS 策略，费用由相应服务商收取。
- **站点公告与通道健康检测**：首页展示公告，可查看生图通道状态与近期成功情况；检测入口不生成图、不扣积分。
- **管理后台**：包含 MFA 保护、用户封禁与审计、模型定价、通道调度及站点配置等运营能力。

## 系统架构

```mermaid
flowchart LR
    subgraph Client["客户端层"]
        direction TB
        U["浏览器 Web 工作台"]
        C["AI / MCP 客户端"]
    end

    subgraph Edge["Cloudflare 边缘层"]
        direction TB
        W["Cloudflare Workers<br/>TanStack Start · Better Auth · MCP"]
        DO[("SQLite Durable Object<br/>任务调度 · 限流 · 通道冷却")]
    end

    subgraph Infra["存储与推理层"]
        direction TB
        D[("Cloudflare D1<br/>用户 · 积分 · 任务 · 审计")]
        R2[("Cloudflare R2<br/>私有图片存储")]
        P["上游推理通道<br/>文生图 · 改图 · 参考图直传"]
    end

    U <-->|"HTTPS 页面与接口"| W
    C <-->|"Streamable HTTP /mcp/:userId"| W
    W <-->|"任务派发与限流状态"| DO
    W <-->|"账户与积分事务读写"| D
    W <-->|"授权读写与限时清理"| R2
    W <-->|"受控推理与结果拉取"| P
```

浏览器提交任务后先由 D1 原子预留积分并返回任务 ID，调度对象负责协调并发与通道状态；成功图片保存在私有 R2，读取时校验身份、所有权和有效期。MCP 临时结果采用一次性领取窗口，不能将长期存储的公网图片地址当作访问凭据。

## 本地开发与验证

### 环境要求

- **Node.js 24+**、**Bun** 与可用的 Cloudflare Wrangler 本地运行环境。
- 项目使用 Vite、TanStack Start、Cloudflare Workers Vite 插件和 D1 本地状态。

### 快速启动

```bash
bun install --frozen-lockfile
npm run setup
npm run db:migrate
npm run dev -- --host 127.0.0.1 --strictPort
```

打开 [http://127.0.0.1:3000](http://127.0.0.1:3000)。全新本地数据库会进入 `/setup`，使用本地 `.dev.vars` 中的初始化配置建立演示管理员。所有本地状态留在 `.wrangler/state`，不要提交本机变量文件。

### Mock 调试

- 在提示词末尾添加 **`[url]`**：测试通过签名域名白名单处理图片 URL 的路径。
- 在提示词末尾添加 **`[fail]`**：模拟生图失败与退款流程。
- Mock 会返回测试图，不代表真实推理质量或生产通道状态。开发时不要复制线上密钥或上游配置到公开仓库。

### 验证命令

```bash
npm run check       # 格式与静态规则检查
npm run typecheck   # TypeScript 类型检查
npm run test        # Vitest 测试
npm run build       # 生产构建
```

更多本地 HTTP 与集成验证见 [`docs/validation-runbook.md`](docs/validation-runbook.md)；独立部署环境的验证记录见 [`docs/acceptance-2026-11-19.md`](docs/acceptance-2026-11-19.md)。

## Cloudflare 部署与运维

> 部署前确认目标 Cloudflare 账号、Worker、D1、Durable Object、R2 和域名绑定均指向预期环境。先备份 D1、复核迁移，再发布 Worker；不要把线上配置或资源标识误用于本地 Mock。

### 仅需配置 Secret 名称

真实值通过 Cloudflare Worker Secrets 或受控环境管理工具写入，不要写进 README、普通 `vars`、提交记录或日志。根据所启用的功能，核对以下变量名称：

- 推理通道：`MCP_ENDPOINT_n`、`MCP_TOKEN_n`、`MCP_HOSTS_n`；通道调度配置：`KEY_CONFIG`、`GROUP_CONFIG`。
- 初始化与加密：`ADMIN_SETUP_TOKEN`、`CARD_ENCRYPTION_KEY`。
- 认证：`BETTER_AUTH_URL`、可选 `BETTER_AUTH_SECRET`。
- 其他 Cloudflare 绑定与环境配置请以当前 Worker 配置和对应运维文档为准，不在此处复制任何真实值。

### 发布与变更原则

1. 先检查环境、现有绑定与最近一次备份，保留现有 D1、私有 R2、Durable Object 与 Cron/Scheduler。
2. schema 变更应先备份并单独评审迁移；不要将 Worker 发布和数据库迁移视为同一项自动操作。
3. 确认构建、静态检查和目标环境验证通过后，按运维手册发布；发布后检查登录、积分、任务调度、图片读取和 MCP 关键流程。
4. 轮换 Secret 时先新增配置并验证，再停用旧配置；不要在日志、截图或 issue 中粘贴密钥。
5. 回滚前评估在途任务、已写入积分、兑换权益及图片生命周期，避免直接回退 schema 造成数据不一致。

### 运维与发布文档

- [测试环境 Cloudflare 运维说明](docs/staging-cloudflare.md)
- [安全运维手册](docs/security-operations-runbook.md)
- [安全验收记录](docs/security-acceptance-2026-11-19.md)
- [D1 恢复演练](docs/recovery-drill-2026-11-19.md)
- [公开注册发布记录](docs/open-registration-2026-12-05.md)
- [MCP 普通额度与日卡发布记录](docs/mcp-pass-50limit-2026-12-09.md)
- [邀请注册说明](docs/invitation-registration.md)
- [验证运行手册](docs/validation-runbook.md)

## 项目文档

- [仓库审计](docs/repository-audit.md)
- [验收记录](docs/acceptance-2026-11-19.md)
- [自定义域迁移记录](docs/custom-domain-migration-2026-11-20.json)

---

<div align="center">

**Imagenation · 用清晰的工具链，把图像创作带到边缘网络。**

</div>
