import { createAccessToken, hashToken } from "@/lib/ids";

const DAY_MS = 86_400_000;
const keyPattern = /^imcp_[A-Za-z0-9_-]{43}$/;
const keyFields =
  "id,name,prefix,created_at AS createdAt,revoked_at AS revokedAt";

type KeyInfo = {
  id: string;
  name: string;
  prefix: string;
  createdAt: number;
  revokedAt: number | null;
};

const denialMessages = {
  account_banned: "账号已封禁。",
  invalid_key: "MCP 密钥无效。",
  mcp_disabled: "站点未开放 MCP 服务。",
  oauth_premium_required: "需要有效的 Zenshi 高级用户资格。",
  pass_required: "需要有效的 MCP 通行证。",
  session_revoked: "请重新登录 Zenshi。",
} as const;

export class McpAccessError extends Error {
  readonly status: 401 | 403;
  readonly code: keyof typeof denialMessages;

  constructor(code: keyof typeof denialMessages) {
    super(denialMessages[code]);
    this.name = "McpAccessError";
    this.status = code === "invalid_key" ? 401 : 403;
    this.code = code;
  }
}

export async function issueMcpKey(
  db: D1Database,
  userId: string,
  name: string,
  now = Date.now()
) {
  const label = name.trim();
  if (!label || label.length > 80) {
    throw new Error("密钥名称须为 1 至 80 个字符。");
  }
  const secret = `imcp_${createAccessToken()}`;
  const id = crypto.randomUUID();
  const prefix = secret.slice(0, 13);
  const inserted = await db
    .prepare(`INSERT INTO mcp_api_key(id,user_id,name,key_hash,prefix,created_at)
    SELECT ?,id,?,?,?,? FROM user WHERE id=? AND banned=0 RETURNING id`)
    .bind(id, label, await hashToken(secret), prefix, now, userId)
    .first();
  if (!inserted) {
    throw new Error("账号不可用，无法创建密钥。");
  }
  return { createdAt: now, id, name: label, prefix, revokedAt: null, secret };
}

export async function listMcpKeys(db: D1Database, userId: string) {
  const { results } = await db
    .prepare(`SELECT ${keyFields} FROM mcp_api_key
    WHERE user_id=? ORDER BY created_at DESC,id DESC`)
    .bind(userId)
    .all<KeyInfo>();
  return results;
}

export async function revokeMcpKey(
  db: D1Database,
  userId: string,
  keyId: string,
  now = Date.now()
) {
  const row = await db
    .prepare(`UPDATE mcp_api_key SET revoked_at=?
    WHERE user_id=? AND id=? AND revoked_at IS NULL RETURNING id`)
    .bind(now, userId, keyId)
    .first();
  if (!row) {
    throw new Error("密钥不存在或已撤销。");
  }
}

export async function authenticateMcpKey(
  db: D1Database,
  userId: string,
  rawKey: string | null,
  now = Date.now()
) {
  if (!(rawKey && keyPattern.test(rawKey))) {
    throw new McpAccessError("invalid_key");
  }
  const row = await db
    .prepare(`SELECT k.id AS keyId,u.banned,u.user_pool AS userPool,
    u.mcp_access_expires_at AS expiresAt,s.mcp_enabled AS enabled,s.mcp_require_pass AS requirePass
    FROM mcp_api_key k JOIN user u ON u.id=k.user_id LEFT JOIN shop_settings s ON s.id=1
    WHERE k.user_id=? AND k.key_hash=? AND k.revoked_at IS NULL`)
    .bind(userId, await hashToken(rawKey))
    .first<{
      keyId: string;
      banned: number;
      expiresAt: number | null;
      enabled: number | null;
      requirePass: number | null;
      userPool: string;
    }>();
  if (!row) {
    throw new McpAccessError("invalid_key");
  }
  if (row.banned !== 0) {
    throw new McpAccessError("account_banned");
  }
  if (row.enabled !== 1) {
    throw new McpAccessError("mcp_disabled");
  }
  if (
    row.requirePass !== 0 &&
    (row.expiresAt === null || row.expiresAt <= now)
  ) {
    throw new McpAccessError("pass_required");
  }
  return { keyId: row.keyId, userId, userPool: row.userPool };
}

export function mcpDayKey(now = Date.now()) {
  return new Date(now + 8 * 3_600_000).toISOString().slice(0, 10);
}

export async function getMcpQuotaSummary(
  db: D1Database,
  userId: string,
  now = Date.now()
) {
  const dayKey = mcpDayKey(now);
  const row = await db
    .prepare(`SELECT s.mcp_enabled AS enabled,s.mcp_require_pass AS requirePass,
    s.mcp_daily_limit AS dailyLimit,u.mcp_access_expires_at AS expiresAt,
    COALESCE(q.used_count,0) AS used,COALESCE(c.balance,0) AS balance
    FROM user u JOIN shop_settings s ON s.id=1
    LEFT JOIN mcp_daily_quota q ON q.user_id=u.id AND q.day_key=?
    LEFT JOIN credit_account c ON c.user_id=u.id WHERE u.id=?`)
    .bind(dayKey, userId)
    .first<{
      enabled: number;
      requirePass: number;
      dailyLimit: number;
      expiresAt: number | null;
      used: number;
      balance: number;
    }>();
  if (!row) {
    throw new Error("账号或站点设置不存在。");
  }
  const passActive = row.expiresAt !== null && row.expiresAt > now;
  return {
    balance: row.balance,
    dailyLimit: row.dailyLimit,
    dailyLimitExempt: passActive,
    dayKey,
    enabled: row.enabled === 1,
    expiresAt: row.expiresAt,
    limit: passActive ? null : row.dailyLimit,
    passActive,
    remaining: passActive ? null : Math.max(0, row.dailyLimit - row.used),
    requirePass: row.requirePass !== 0,
    used: row.used,
  };
}

export type McpSettings = {
  enabled: boolean;
  requirePass: boolean;
  dailyLimit: number;
};

export async function readMcpSettings(db: D1Database): Promise<McpSettings> {
  const row = await db
    .prepare(`SELECT mcp_enabled AS enabled,mcp_require_pass AS requirePass,
    mcp_daily_limit AS dailyLimit FROM shop_settings WHERE id=1`)
    .first<{
      enabled: number;
      requirePass: number;
      dailyLimit: number;
    }>();
  if (!row) {
    throw new Error("站点设置不存在。");
  }
  return {
    dailyLimit: row.dailyLimit,
    enabled: row.enabled === 1,
    requirePass: row.requirePass !== 0,
  };
}

export async function updateMcpSettings(
  db: D1Database,
  actorId: string,
  settings: McpSettings,
  now = Date.now()
) {
  if (!Number.isSafeInteger(settings.dailyLimit) || settings.dailyLimit < 0) {
    throw new Error("每日额度必须是非负整数。");
  }
  const [update] = await db.batch([
    db
      .prepare(
        "UPDATE shop_settings SET mcp_enabled=?,mcp_require_pass=?,mcp_daily_limit=? WHERE id=1 RETURNING id"
      )
      .bind(
        Number(settings.enabled),
        Number(settings.requirePass),
        settings.dailyLimit
      ),
    db
      .prepare(`INSERT INTO admin_audit_log(id,actor_user_id,target_type,target_id,action,detail,created_at)
      SELECT ?,?,'shop_settings','1','mcp.settings_saved',?,? FROM shop_settings WHERE id=1`)
      .bind(crypto.randomUUID(), actorId, JSON.stringify(settings), now),
  ]);
  if (!update.results.length) {
    throw new Error("站点设置不存在。");
  }
}

/** Adds 24 hours atomically. A redemption can batch this with its own guarded write. */
export function extendMcpPassStatement(
  db: D1Database,
  userId: string,
  now = Date.now()
) {
  return db
    .prepare(`UPDATE user SET mcp_access_expires_at=MAX(COALESCE(mcp_access_expires_at,0),?)+?,updated_at=?
    WHERE id=? AND banned=0 RETURNING mcp_access_expires_at AS expiresAt`)
    .bind(now, DAY_MS, now, userId);
}

export async function grantMcpPass(
  db: D1Database,
  userId: string,
  actorId: string,
  now = Date.now()
) {
  const [updated] = await db.batch<{ expiresAt: number }>([
    extendMcpPassStatement(db, userId, now),
    db
      .prepare(`INSERT INTO admin_audit_log(id,actor_user_id,target_type,target_id,action,detail,created_at)
      SELECT ?,?,'user',id,'mcp.pass_granted','+24h; expires_at=' || mcp_access_expires_at,?
      FROM user WHERE id=? AND banned=0`)
      .bind(crypto.randomUUID(), actorId, now, userId),
  ]);
  const expiresAt = updated.results[0]?.expiresAt;
  if (expiresAt === undefined) {
    throw new Error("用户不存在或已封禁。");
  }
  return expiresAt;
}
