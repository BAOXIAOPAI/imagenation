export type ManagedUser = {
  id: string;
  email: string;
  externalEmail: string | null;
  externalUsername: string | null;
  name: string;
  role: string;
  userPool: string;
  banned: number;
  bannedAt: number | null;
  banReason: string | null;
  createdAt: number;
  mcpExpiresAt: number | null;
  balance: number;
  sessions: number;
};

export function readManagedUser(db: D1Database, id: string) {
  return db
    .prepare(`SELECT u.id,u.email,u.external_email AS externalEmail,
    u.external_username AS externalUsername,u.name,u.role,u.user_pool AS userPool,u.banned,
    u.banned_at AS bannedAt,u.ban_reason AS banReason,u.created_at AS createdAt,
    u.mcp_access_expires_at AS mcpExpiresAt,
    COALESCE(c.balance,0) AS balance,
    (SELECT COUNT(*) FROM session s WHERE s.user_id=u.id AND s.expires_at>?) AS sessions
    FROM user u LEFT JOIN credit_account c ON c.user_id=u.id WHERE u.id=?`)
    .bind(Date.now(), id)
    .first<ManagedUser>();
}

async function customer(db: D1Database, id: string, actorId: string) {
  const user = await readManagedUser(db, id);
  if (!user) {
    throw new Error("用户不存在。");
  }
  if (id === actorId || user.role !== "customer") {
    throw new Error("管理员账号受保护，不能执行此操作。");
  }
  return user;
}

export function userAuditStatement(
  db: D1Database,
  actorId: string,
  targetId: string,
  action: string,
  detail: string,
  now = Date.now()
) {
  return db
    .prepare(`INSERT INTO admin_audit_log
    (id,actor_user_id,target_type,target_id,action,detail,created_at)
    VALUES(?,?,'user',?,?,?,?)`)
    .bind(crypto.randomUUID(), actorId, targetId, action, detail, now);
}

export async function setManagedUserBan(
  db: D1Database,
  actorId: string,
  input: { userId: string; banned: boolean; reason: string },
  now = Date.now()
) {
  await customer(db, input.userId, actorId);
  const statements = [
    db
      .prepare(`UPDATE user SET banned=?,banned_at=?,ban_reason=?,updated_at=?
      WHERE id=? AND role='customer'`)
      .bind(
        input.banned ? 1 : 0,
        input.banned ? now : null,
        input.banned ? input.reason : null,
        now,
        input.userId
      ),
    db
      .prepare(
        "DELETE FROM session WHERE user_id=? AND EXISTS (SELECT 1 FROM user WHERE id=session.user_id AND role='customer')"
      )
      .bind(input.userId),
  ];
  if (input.banned) {
    statements.push(
      db
        .prepare(`UPDATE generation SET status='failed',completed_at=?1,
      refunded_at=CASE WHEN credit_cost>0 THEN ?1 ELSE NULL END,updated_at=?1,
      error_code='admin_cancelled',error_message='账号已封禁，排队任务已取消并退还预留积分。'
      WHERE user_id=?2 AND status='pending' AND mcp_phase='queued' AND mcp_key IS NULL
      AND EXISTS (SELECT 1 FROM user WHERE id=generation.user_id AND role='customer' AND banned=1)`)
        .bind(now, input.userId)
    );
  }
  statements.push(
    userAuditStatement(
      db,
      actorId,
      input.userId,
      input.banned ? "user.banned" : "user.unbanned",
      input.reason,
      now
    )
  );
  await db.batch(statements);
}

export async function revokeManagedUserSessions(
  db: D1Database,
  actorId: string,
  userId: string
) {
  await customer(db, userId, actorId);
  await db.batch([
    db
      .prepare(
        "DELETE FROM session WHERE user_id=? AND EXISTS (SELECT 1 FROM user WHERE id=session.user_id AND role='customer')"
      )
      .bind(userId),
    userAuditStatement(
      db,
      actorId,
      userId,
      "user.sessions_revoked",
      "管理员退出用户全部登录会话"
    ),
  ]);
}

export async function deleteManagedUser(
  db: D1Database,
  actorId: string,
  input: { userId: string; email: string }
) {
  const user = await customer(db, input.userId, actorId);
  if (input.email.trim().toLowerCase() !== user.email.toLowerCase()) {
    throw new Error("请准确输入该用户邮箱确认删除。");
  }
  const condition = `id=? AND role='customer' AND NOT EXISTS
    (SELECT 1 FROM generation WHERE user_id=user.id AND status='pending')`;
  const results = await db.batch([
    db
      .prepare(`INSERT INTO admin_audit_log
      (id,actor_user_id,target_type,target_id,action,detail,created_at)
      SELECT ?,?,'user',id,'user.deleted','管理员确认删除用户',? FROM user WHERE ${condition}`)
      .bind(crypto.randomUUID(), actorId, Date.now(), input.userId),
    db
      .prepare(`DELETE FROM user WHERE ${condition} RETURNING id`)
      .bind(input.userId),
  ]);
  if (!results[1].results.length) {
    throw new Error("用户仍有进行中的任务，请先封禁并等待任务结算后再删除。");
  }
}
