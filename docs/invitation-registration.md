# 邀请制内测注册

应用沿用现有 Cloudflare Workers、D1、Better Auth 和管理员 MFA。

## 管理员操作

1. 登录并完成 MFA，在管理后台进入「内测邀请码」(`/admin/invitations`)。
2. 输入 1–500 的生成数量和可选备注，点击「批量生成」。
3. 复制或下载 CSV，再向内测用户分发。启用批次加密后生成的码可以从「邀请码批次」中的「查看邀请码」重新打开，查看操作会写入管理审计。
4. 批次列表分页展示未使用、处理中、已使用和已作废数量。每个邀请码只能创建一个普通账号。已有账号登录无需邀请码。

邀请码用于注册普通账号，注册时仍须完成 Turnstile 验证。早期批次只有核验哈希，原码无法恢复。手里仍有旧码的用户可以继续注册。

## 迁移与发布

新增迁移按顺序为：

- `0008_odd_sasquatch.sql`：邀请码批次、哈希、预留和使用状态。
- `0009_invitation_signup_atomic.sql`：用户可空关联、唯一索引及用户写入时原子核销触发器。
- `0011_invitation_batch_encryption.sql`：为新批次增加可空的加密字段，继续用原有哈希核验注册。新批次复用 Worker Secret `CARD_ENCRYPTION_KEY`，AES-GCM 加密绑定批次 ID。迁移后旧批次的加密字段为空。

旧用户关联字段保持 `NULL`，无需补领邀请码；账号、密码、会话、MFA、积分和任务不重置。新字段会被认证查询使用，因此须先迁移，再部署应用。此前域名迁移文档中的“不执行迁移”只针对当时的域名变更，不适用于本功能。

在确认现有 `.wrangler/staging.json` 指向 `imagenation-mcp-test` 及原 D1 后，先完成 D1 导出并保存恢复点，检查待执行列表仅包含预期增量：

```sh
npx wrangler d1 migrations list DB --config .wrangler/staging.json --remote
npx wrangler d1 export DB --config .wrangler/staging.json --remote --output .wrangler/before-invitations.sql
npx wrangler d1 time-travel info DB --config .wrangler/staging.json
```

核对备份成功和增量 SQL 后才执行：

```sh
npx wrangler d1 migrations apply DB --config .wrangler/staging.json --remote
npm run build:staging
npx wrangler deploy --config dist-staging/server/wrangler.json --no-autoconfig
```

本次工作未执行以上远程操作。发布后需现场核验：管理员可打开邀请码页并生成；无邀请码注册返回 403；有效码注册成功后不能重用；已有用户能登录；Turnstile、MFA、通道及资源绑定保持有效。

## 一致性与验证

注册接口先通过条件更新预留邀请码，认证创建钩子只读取请求内部上下文；客户端不能提交用户邀请码关联字段。数据库在同一条用户 INSERT 的事务中核销，唯一索引进一步保证一码一用户。普通校验失败释放预留；进程中断但尚未写入账号的预留 10 分钟后可重试。账号已写入而后续步骤出错时，邀请码保持已使用，避免重复创建账号。

```sh
npm run check
npm run typecheck
npm test
npm run build
npm run test:http
```

HTTP 测试使用隔离 Miniflare、真实 Better Auth/D1、合成凭证及本地 Turnstile 响应，不访问生产站或真实验证码服务。覆盖无邀请码、伪造字段、无效码、同码并发、密码及重复邮箱失败重试、写入后异常、现有用户登录，以及匿名/普通用户/未完成 MFA/注销会话的后台权限。

## 2026-11-21 本地验收记录

- `npm run check`、`npm run typecheck`、`git diff --check` 和应用构建通过。
- 单元及 D1 集成测试：27 个文件、150 项通过。
- 构建后的 HTTP 回归：52 项通过；部署配置回归：5 项通过。
- 隔离浏览器：后台生成 3 个邀请码、剪贴板内容和 CSV 下载正确；空邀请码被表单阻止，无效码显示持续可见的中文错误；小写邀请码注册成功，已用码拒绝再次注册；切换登录后无需邀请码即可登录，控制台无新增错误。
- 浏览器使用合成账号、本地验证码响应和临时管理员会话，未完成线上真实 Turnstile 或生产管理员操作验收。
- 本机原 D1 已先导出 `.wrangler/before-invitations-local.sql`，再补齐本地待执行的 `0005`–`0009` 迁移。按备份原字段逐行比较了 11 张既有业务表，数据一致；详情在忽略目录 `.wrangler/invitation-local-data-check.json`。
- 未执行远程数据库迁移、线上部署或线上账号创建。
