# Imagenation 中文生图 SaaS

项目基于 [Imagenation 上游源码](https://github.com/mayarid/imagenation-saas) 的 `e77e037`。保留 TanStack Start 工作台、响应式导航、Better Auth 邮箱注册与登录、D1 累计积分流水及管理侧栏。用户可通过签到、邀请和卡密兑换获得积分，生图由 Cloudflare Workers、D1、SQLite Durable Object 和私有 R2 协作完成。

正式公开测试入口为 [imagenation.us.ci](https://imagenation.us.ci)。原 [workers.dev 地址](https://imagenation-mcp-test.baoxiaopai.workers.dev) 暂留作迁移备用入口，待新域完整业务验收后再退役。本轮绑定、部署与未完成验收项以 [自定义域名迁移报告](custom-domain-migration-report.md) 为准。

Prompt Studio 已同步到主站。登录后，在提示词栏旁打开「提示词助手 · 内测」。新账号和零积分账号也可以使用。API Key 仅保存在当前页面内存，浏览器直连用户填写的 HTTPS API。目标服务需支持 CORS，费用由对应服务商收取。平台内置模型当前未开放。

## 本地启动

在项目目录使用 Node.js 24+ 和 Bun：

```bash
bun install --frozen-lockfile
npm run setup
npm run db:migrate
npm run dev -- --host 127.0.0.1 --strictPort
```

打开 [本地工作台](http://127.0.0.1:3000/) 。新数据库会跳转到 `/setup`。从本地 `.dev.vars` 读取 `ADMIN_SETUP_TOKEN`，创建任意本地演示管理员。以后直接登录即可。本地状态保存在 `.wrangler/state`。

1. 邮箱默认开放注册；管理员可在「站点设置」开启「邀请制注册」，邀请码仍可在「内测邀请码」管理。
2. 用另一个邮箱注册普通账号（默认无需邀请码），进入「获取积分」签到。使用有效的用户邀请码注册，双方各得 100 积分。
3. 在工作台选择任意模型和尺寸，填写提示词并提交。后台 Alarm 推进任务，离开工作台后可在「历史」继续查看。
4. 以 `[url]` 结尾的 Mock 提示词演示通过签名域名白名单取图。加 `[fail]` 可模拟生图失败和退款。正常 Mock 返回合成测试 PNG，实际风格与模型画质以真实服务为准。

后台支持用户积分调整、模型定价与启停、任务列表、通道开关和统计。每个用户可同时进行一个生图任务。登录后可在「获取积分」输入未使用的卡密；兑换成功后，余额和积分明细会自动刷新。

## 生成风格预览

在 Imagenation 仓库中安装依赖和 WebP 编码工具 `cwebp`（macOS 可运行 `brew install webp`）。在本地忽略的 `.dev.vars` 或终端环境中设置真实通道的 `MCP_ENDPOINT_1`、`MCP_TOKEN_1`。若通道通过签名链接返回图片，还要把结果域名以 JSON 数组的形式填入 `MCP_HOSTS_1`。脚本可直接运行，无需启动 Web 工作台。

```bash
npm run generate:style-previews
npm run generate:style-previews -- recipe_a
```

脚本调用工作台现有的 MCP 客户端，用同一句示例词请求方图，优先选择 `832x832`，配方 C 在该尺寸不可用时请求 `1024x1024`。实际结果压缩为 `512x512`，保存到 `src/assets/style-previews/<模型 ID>.webp`。它不创建 Imagenation 用户历史、不扣本站积分。前端构建会打包目录中已有的预览，因此添图后需重新构建。若文生图目录缺少某个模型或指定尺寸，脚本会列出该项并跳过，批处理以非零状态退出。若实际推理调用在重试读取后仍失败，批次会停止，已生成的预览会保留。提交只执行一次。如果已经输出任务 ID，使用同一个通道执行 `npm run generate:style-previews -- --resume recipe_a <任务ID>` 可继续取回。

## 管理员用户管理

完成 MFA 的既有 `admin` 账号进入 `/admin/accounts`，点击用户的「管理 / 详情」，可以查看用户资料、余额、有效会话数、最近管理记录，以及该用户最近三天的任务、提示词和图片。详情页默认显示最近 20 条任务，可跳转到按用户 ID 精确筛选的任务列表与积分流水。图片按需预览或下载，使用独立管理员图片接口，访问会写入审计日志，响应不缓存；普通用户的图片接口仍校验归属。

- 封禁／解封须填写原因。封禁立即撤销该用户全部会话，禁止重新登录和新建任务；数据库触发器同时阻止并发登录或生图绕过封禁。未被渠道领取的排队任务会取消并只退款一次，已经开始的任务继续结算。解封后需要重新登录，已取消任务不会恢复。
- 「撤销全部登录」只撤销该用户当前的全部登录会话，用户可以重新登录。
- 「删除用户」须输入完整邮箱确认，账号、积分、登录与任务数据会级联删除；有进行中任务时拒绝删除，应先封禁并等待结算。图片对应的孤立存储预留由五分钟清理任务分批处理，已用邀请码／兑换码不会重新开放。
- 这些操作仅向既有管理员角色开放，沿用会话级 MFA、限流和管理审计；管理员账号及自身不能被封禁、删除或通过该入口撤销会话。不会自动增加管理员账号。

该功能需要增量迁移 `0010_admin_user_controls.sql`（封禁字段、审计说明、登录与任务封禁触发器），上线前先备份目标 D1。无需新增 Secret 或修改现有管理员密码／MFA。

## 公开注册与邀请制开关

邮箱默认开放注册，邀请码选填；未填写时创建普通本地账号，不绑定邀请码或发放邀请奖励。主动填写无效、已用或已过期的邀请码会明确拒绝，不会静默忽略。完成 MFA 的管理员可在 `/admin/settings` 开启「邀请制注册」，此时邮箱注册必须提供有效邀请码，否则返回 `INVITATION_REQUIRED`。开关实时读取，无需重新部署。

公开配置只返回注册所需的 `requireInvitation`、Turnstile site key 与 OAuth 是否启用，不公开后台设置。所有邮箱注册仍需 Turnstile 人机验证及注册限流；已有账号登录、封禁拦截、Zenshi OAuth、管理员 MFA 和审计保持生效。首次管理员初始化仍使用初始化令牌。邀请码不授予管理员权限。

注册策略需要增量迁移 `0018_open_registration_toggle.sql`，默认 `require_invitation=0`，不改变 `signup_credits`。后台更新设置与审计原子提交；保存注册开关不重置注册赠送积分。2026 年 12 月 5 日已发布，备份、验证和回退边界见 [公开注册发布记录](docs/open-registration-2026-12-05.md)。

完成 MFA 的管理员可在 `/admin/invitations` 生成种子邀请码、查看用户邀请和今日全站注册计数。每码限注册一个账号，核销使用 SHA-256 哈希。新生成的批次可在管理员权限下重新导出。沿用既有奖励规则：用户邀请码发放双方奖励，管理员种子批次不发放邀请奖励。

普通用户在「获取积分」或「我的账号」查看发码资格及今日余量。累计成功生图消耗满 10 积分后，每个北京时间自然日可生成 1 个当日有效的邀请码。迁移 `0015` 已取消全站每日邀请注册数量上限，注册接口限流仍生效。通过用户邀请码注册并写入密码凭据时，双方各收到 100 积分。

并发注册先预留邀请码；验证码、密码或重复邮箱校验失败且未创建账号时释放预留，中断请求的预留 10 分钟后可重试。数据库触发器在创建用户的同一次写入中核销邀请码，用户上的唯一关联防止重复使用。账号已写入但后续认证步骤失败时不会重新开放该码，需由管理员排查该账号。

用户邀请与站点公告需要迁移 `0012_member_invites_and_announcements.sql`，自助删除历史和当前邀请资格需要 `0013_history_self_delete_and_earned_invites.sql`。应用线上增量迁移前记录 D1 恢复点，核对目标绑定后再发布 Worker。历史邀请制迁移见 [邀请码发布说明](docs/invitation-registration.md)。

## 站点公告与生图通道检测

完成 MFA 的管理员可在「站点公告」编辑草稿、发布或下线。每个发布版本首次进入首页时弹窗提醒，关掉后可从首页公告卡再次打开。草稿只在后台可见。

首页「检测生图通道」读取站内调度状态和最近成功出图时间。检测无需登录或消耗积分。点击「填入测试提示词」后，可以走普通生图流程手动提交一张图，按所选模型所示积分结算。

## 账户 MCP 接入

MCP 默认向普通用户开放，无需通行证。登录后可在首页「MCP 接入」复制专属 `/mcp/<userId>` URL、创建或撤销多个命名密钥，并查看额度、日卡到期时间和连接示例。连接使用 Streamable HTTP，密钥放在 `Authorization: Bearer <API_KEY>`，不要拼到 URL 中。完整密钥只在创建时显示一次。

- `list_models` 查看可用模型、尺寸和积分价格，`get_quota` 查看余额、每日额度和日卡。普通用户每账户每天最多 50 张，按北京时间零点重置，所有密钥共享。有效 MCP 日卡解除每日数量限制，生图仍正常扣积分，并保留单用户并发和请求限流。日卡有效时 `daily_limit_exempt=true`，`limit` / `remaining` 为 `null`（不限数量，不表示免费），`daily_limit` 是普通权限基准，`used` 仍记录当日用量。
- 后台「套餐与兑换码」支持积分包、纯日卡（0 积分、24 小时）及混合套餐；日卡小时数范围 0–8760，积分或时长至少一个大于零。生成卡密时保存权益快照，修改套餐不会改变已生成卡密。核销从当前到期时间与核销时间中的较晚者起顺延；纯日卡不新增积分流水。
- `generate_image` 提交单张，`batch_generate_images` 提交 1–5 张。批量所需积分和额度在同一个 D1 事务中校验，不足则整批拒绝。每账户一次只能执行一张，批次按输入顺序运行。重试提交时复用相同的 `idempotency_key` 和生图参数。技术失败退回积分及提交当天的额度，内容审核拒绝不退。
- 用 `get_task` 查询进度。完成后，`get_result` 可在 15 分钟内领取一次内嵌图片，请立即保存。图片不会出现在网页历史中。领取后立即删除，未领取的过期图片由定时任务清理。领取响应在传输中丢失也不能重新领取。

**升级与回退边界：**新规则由增量迁移 `drizzle/0019_mcp_pass_cards_and_50_limit.sql` 启用。应用前必须导出目标 D1 并记录 Time Travel 书签，在本机演练已有套餐、卡密和余额保留，再更新沿用原 D1、私有 R2 和 Scheduler 的 Worker。保留 `MCP_LIMITER`、图片清理 Cron 和全部上游配置，无新增 Secret 或 Durable Object 迁移。若需停用，先在后台关闭 MCP；不要直接回退到不支持日卡的客户端版本或删除 schema。回退前须等待已提交任务结算并核对积分、卡密与临时图片，Time Travel 恢复会覆盖备份之后的业务写入，必须另行确认。

2026 年 12 月 9 日已完成备份、迁移 `0019` 和正式站发布。普通用户无需通行证即可使用 MCP，每日上限 50 张；有效日卡仅解除数量限制，仍按模型价格扣积分。版本、测试及线上只读验收见 [MCP 普通权限与日卡发布记录](docs/mcp-pass-50limit-2026-12-09.md)。

## 验证

```bash
npm run typecheck
npm test
npm run build
```

运行 `npm run build` 后，用 `npm run test:local` 验证认证、邀请、积分和自助删除。隔离 HTTP 回归使用 Better Auth、D1、Alarm、Mock 通道和 R2，直接用 `npm run test:http` 可运行全部相关用例。

## 运行机制

- 浏览器提交后立即获得 `202` 和任务 ID。D1 写入任务时原子预留可用积分，同一个用户和幂等键只生效一次。成功后这笔预留成为实际消耗。失败状态变更和原路退还在同一次 D1 写入中提交。
- Durable Object 保存共享组、通道限流、模型缓存及冷却状态，并按模型与尺寸选通道。正在运行的任务使用提交时的 Key 查询。对于可能已送达但未获上游确认的请求，系统结束本站任务并退款，避免自动重发。Cron 每 5 分钟补唤醒调度器。
- 图片从 MCP 取回并写入私有 R2。图片路由校验账号和有效期。生图历史及图片自任务结束起保留 3 天，历史列表和图片读取即时执行有效期检查，Cron 每 5 分钟分批清理已结束任务、图片、幂等请求及存储预留；进行中任务继续交由调度器结算，积分流水保留。正式桶为 `generations/` 配置 3 天生命周期作为兜底。写入前在 D1 原子预留空间，测试环境的总图片预算为 512 MiB。后台任务统计仅包含当前留存记录。
- 卡密用 SHA-256 查找，供管理员重新导出的明文用 AES-256-GCM 加密。D1 在核销时将状态、积分余额和流水一起提交。旧部署的积分流水和历史结构通过增量迁移继续保存。

## Cloudflare 部署配置

独立云端测试环境的资源、复验记录与发布命令见 [测试站运维说明](docs/staging-cloudflare.md)。

1. 核对 Cloudflare 目标账号授权与既有 Worker 绑定，保留现有 D1、私有 R2 和 Durable Object；当前测试站使用生成的 `.wrangler/staging.json` 指向原资源。本次域名迁移不新建资源，也不应用 `drizzle/` 迁移。独立 schema 升级须另行审批并先备份。
2. 每个通道通过 Worker Secrets 提供 `MCP_ENDPOINT_n`、`MCP_TOKEN_n`、`MCP_HOSTS_n`（结果下载的 HTTPS 域名 JSON 数组），最多 5 个。使用 `KEY_CONFIG` 配置通道别名、Secret 引用、独立并发和调用间隔，以 `GROUP_CONFIG` 配置共享额度。默认生产只定义一把 Key，且 `RUN_MODE=live`。共用上游额度时应配置到同一组。先停用旧 Key，等在途任务结束再移除其 Secret。轮换 Key 时使用新 ID 和新的 Secret 引用。
3. 配置 `ADMIN_SETUP_TOKEN`（随机初始化令牌）、`CARD_ENCRYPTION_KEY`（持久保存的 32 字节随机值，以 Base64 编码）、`BETTER_AUTH_URL`（现有 Worker Secret，正式值为 `https://imagenation.us.ci`），以及可选 `BETTER_AUTH_SECRET`（启用后保持固定）。Secrets 可在 Cloudflare 控制台或通过 `wrangler secret put` 交互设置，不写入普通 `vars` 或版本库。本地模板中的值只用于 Mock。
4. 更新现有 `imagenation-mcp-test` 时按 [测试站运维说明](docs/staging-cloudflare.md) 执行 `npm run build:staging` 与指定配置的 `wrangler deploy`，保留现有管理员、MFA 和业务资源。默认 `npm run deploy` 现已固定部署到该 Worker，且不自动执行 D1 migrations；本轮实际使用显式等效命令，不执行远程 D1 migrations。历史 schema 升级需单独审批和备份。CSV 的列为 `code,credits,mcp_pass_hours`，实际导入字段按店铺后台要求映射；已有外部 CSV 导入流程需确认兼容新增时长列。
5. 先用真实通道执行模型发现和少量测试订单，核对真实模型 ID、返回格式、额度、下载域名和 Workers Free 运行数据。独立测试环境已通过单 Key 真实推理与私有图片下载验证。实际店铺导入和正式上线仍需联调。上游仓库当前提交未包含明确的许可证文件，商业发布前需确认使用授权及正式服务条款。

应用使用 Free Plan 可用的 SQLite Durable Objects。Workers Free 的 CPU、请求数、D1、DO 和 R2 约束分别计量，生产预算以实际 Cloudflare 用量和账户配置为准。

2026 年 11 月 20 日已通过 Cloudflare API 为现有 Turnstile Widget 追加 `imagenation.us.ci`，保留 managed 模式和 `signup` action；服务端仍只接受 `BETTER_AUTH_URL` 派生的单一 hostname。旧域的 host-only Cookie 不迁移，进入新域需重新登录，管理员需完成 MFA。旧 `workers.dev` 入口不继承正式域名的 Zone WAF；应用认证与共享限流继续保留。

参考 [Workers 限额](https://developers.cloudflare.com/workers/platform/limits/)、[Durable Objects 计费](https://developers.cloudflare.com/durable-objects/platform/pricing/)。
