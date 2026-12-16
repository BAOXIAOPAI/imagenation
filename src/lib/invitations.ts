import { env } from "cloudflare:workers";
import { AsyncLocalStorage } from "node:async_hooks";
import { APIError } from "better-auth/api";

import { importCodeEncryptionKey } from "@/lib/cards";
import { hashToken } from "@/lib/ids";
import {
  INVITATION_SPEND_THRESHOLD,
  invitationDay,
  invitationDayStart,
} from "@/lib/invitation-policy";

const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const CODE_LENGTH = 16;
const CODE_PATTERN = /^[A-Z2-9]{12,32}$/;
const RESERVATION_TTL_MS = 10 * 60 * 1000;
const INVITATION_IV_BYTES = 12;
const BATCH_PAGE_SIZE = 50;
const signupInvitation = new AsyncLocalStorage<InvitationReservation>();

export type InvitationBatchRow = {
  createdAt: number;
  createdBy: string | null;
  id: string;
  memberDay: number | null;
  note: string;
  recoverable: boolean;
  reserved: number;
  totalCount: number;
  unused: number;
  used: number;
  voided: number;
};

export type InvitationReservation = {
  codeId: string;
  reservationId: string;
};

export function withSignupInvitation<T>(
  reservation: InvitationReservation,
  operation: () => Promise<T>
) {
  return signupInvitation.run(reservation, operation);
}

export async function currentSignupInvitationId() {
  const reservation = signupInvitation.getStore();
  if (!reservation) {
    return null;
  }
  const code = await env.DB.prepare(
    "SELECT id FROM invitation_code WHERE id=? AND reservation_id=? AND state='reserved' AND reserved_until>=?"
  )
    .bind(reservation.codeId, reservation.reservationId, Date.now())
    .first<{ id: string }>();
  // An explicitly supplied code must never degrade to an uninvited signup,
  // even if its reservation expires while Turnstile/password checks run.
  if (!code) {
    throw new APIError("FORBIDDEN", {
      code: "INVITATION_INVALID",
      message: "邀请码无效、已过期或已使用。",
    });
  }
  return code.id;
}

export async function requireSignupInvitation() {
  const settings = await env.DB.prepare(
    "SELECT require_invitation FROM shop_settings WHERE id=1"
  ).first<{ require_invitation: number }>();
  if (!settings) {
    throw new Error("注册设置尚未初始化。");
  }
  return settings.require_invitation === 1;
}

function randomCharacters(length: number) {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  return Array.from(
    bytes,
    (byte) => CODE_ALPHABET[byte % CODE_ALPHABET.length]
  ).join("");
}

function formatCode(raw: string) {
  return raw.match(/.{1,4}/g)?.join("-") ?? raw;
}

function invitationKey() {
  return importCodeEncryptionKey("邀请码加密密钥尚未配置。");
}

function invitationCipher(batchId: string, iv: Uint8Array<ArrayBuffer>) {
  return {
    additionalData: new TextEncoder().encode(`invitation_batch:${batchId}`),
    iv,
    name: "AES-GCM",
  };
}

function invitationBatchResult(batchId: string, codes: string[]) {
  return {
    batchId,
    codes,
    csv: `邀请码\n${codes.join("\n")}\n`,
  };
}

export function normalizeInvitationCode(input: string) {
  const normalized = input.trim().toUpperCase().replaceAll(/[-\s]/g, "");
  return CODE_PATTERN.test(normalized) ? normalized : null;
}

export async function createInvitationBatch(input: {
  createdBy: string;
  memberDay?: number;
  note: string;
  totalCount: number;
}) {
  if (
    !Number.isInteger(input.totalCount) ||
    input.totalCount < 1 ||
    input.totalCount > 500
  ) {
    throw new Error("每批可生成 1–500 个邀请码。");
  }
  const batchId = crypto.randomUUID();
  const codes: string[] = [];
  const seen = new Set<string>();
  while (codes.length < input.totalCount) {
    const code = formatCode(randomCharacters(CODE_LENGTH));
    if (seen.has(code)) {
      continue;
    }
    seen.add(code);
    codes.push(code);
  }

  const key = await invitationKey();
  const iv = crypto.getRandomValues(new Uint8Array(INVITATION_IV_BYTES));
  const ciphertext = await crypto.subtle.encrypt(
    invitationCipher(batchId, iv),
    key,
    new TextEncoder().encode(codes.join("\n"))
  );
  const encryptedCodes = Buffer.concat([iv, Buffer.from(ciphertext)]).toString(
    "base64"
  );
  const now = Date.now();
  const statements = [
    env.DB.prepare(
      "INSERT INTO invitation_batch (id, created_at, created_by, note, total_count, encrypted_codes, member_day) VALUES (?, ?, ?, ?, ?, ?, ?)"
    ).bind(
      batchId,
      now,
      input.createdBy,
      input.note,
      input.totalCount,
      encryptedCodes,
      input.memberDay ?? null
    ),
  ];
  const codeRows = await Promise.all(
    codes.map(async (code) => ({
      codeHash: await hashToken(normalizeInvitationCode(code) ?? code),
      hint: code.slice(-4),
      id: crypto.randomUUID(),
    }))
  );
  for (let start = 0; start < codeRows.length; start += 16) {
    const rows = codeRows.slice(start, start + 16);
    const placeholders = rows.map(() => "(?, ?, ?, ?, ?, 'unused')").join(", ");
    const values = rows.flatMap(({ codeHash, hint, id }) => [
      id,
      batchId,
      codeHash,
      now,
      hint,
    ]);
    statements.push(
      env.DB.prepare(
        `INSERT INTO invitation_code (id, batch_id, code_hash, created_at, hint, state) VALUES ${placeholders}`
      ).bind(...values)
    );
  }
  await env.DB.batch(statements);

  return invitationBatchResult(batchId, codes);
}

export async function readInvitationBatchCodes(batchId: string) {
  const batch = await env.DB.prepare(
    "SELECT encrypted_codes FROM invitation_batch WHERE id=?"
  )
    .bind(batchId)
    .first<{ encrypted_codes: string | null }>();
  if (!batch) {
    throw new Error("邀请码批次不存在。");
  }
  if (!batch.encrypted_codes) {
    throw new Error("该批次只保存了哈希，无法找回邀请码原文。");
  }

  const encrypted = Buffer.from(batch.encrypted_codes, "base64");
  try {
    const plaintext = await crypto.subtle.decrypt(
      invitationCipher(batchId, encrypted.subarray(0, INVITATION_IV_BYTES)),
      await invitationKey(),
      encrypted.subarray(INVITATION_IV_BYTES)
    );
    return invitationBatchResult(
      batchId,
      new TextDecoder().decode(plaintext).split("\n")
    );
  } catch (cause) {
    throw new Error("无法解密此批次的邀请码，请检查站点配置的加密密钥。", {
      cause,
    });
  }
}

export async function listInvitationBatches(page = 1) {
  const now = Date.now();
  const result = await env.DB.prepare(
    `WITH recent_batches AS (
        SELECT id, created_at, created_by, note, total_count, member_day,
               encrypted_codes IS NOT NULL AS recoverable
          FROM invitation_batch
          ORDER BY created_at DESC, id DESC
          LIMIT ? OFFSET ?
      )
      SELECT b.id, b.created_at, b.created_by, b.note, b.total_count, b.recoverable, b.member_day,
        COALESCE(SUM(c.state = 'unused' OR (c.state = 'reserved' AND c.reserved_until < ?)), 0) AS unused,
        COALESCE(SUM(c.state = 'reserved' AND c.reserved_until >= ?), 0) AS reserved,
        COALESCE(SUM(c.state = 'used'), 0) AS used,
        COALESCE(SUM(c.state = 'void'), 0) AS voided
       FROM recent_batches b
       LEFT JOIN invitation_code c ON c.batch_id = b.id
       GROUP BY b.id
       ORDER BY b.created_at DESC, b.id DESC`
  )
    .bind(BATCH_PAGE_SIZE + 1, (page - 1) * BATCH_PAGE_SIZE, now, now)
    .all<{
      created_at: number;
      created_by: string | null;
      id: string;
      member_day: number | null;
      note: string;
      recoverable: number;
      reserved: number;
      total_count: number;
      unused: number;
      used: number;
      voided: number;
    }>();
  const rows = result.results.slice(0, BATCH_PAGE_SIZE).map(
    (row): InvitationBatchRow => ({
      createdAt: row.created_at,
      createdBy: row.created_by,
      id: row.id,
      memberDay: row.member_day,
      note: row.note,
      recoverable: row.recoverable === 1,
      reserved: row.reserved,
      totalCount: row.total_count,
      unused: row.unused,
      used: row.used,
      voided: row.voided,
    })
  );
  return { hasMore: result.results.length > BATCH_PAGE_SIZE, rows };
}

export async function reserveInvitationCode(input: string) {
  const normalized = normalizeInvitationCode(input);
  if (!normalized) {
    return null;
  }
  const reservationId = crypto.randomUUID();
  const now = Date.now();
  const day = invitationDay(now);
  const result = await env.DB.prepare(
    `UPDATE invitation_code
       SET state='reserved', reservation_id=?, reserved_until=?
       WHERE code_hash=?
         AND (state='unused' OR (state='reserved' AND reserved_until < ?))
         AND EXISTS (
           SELECT 1 FROM invitation_batch b LEFT JOIN user u ON u.id=b.created_by
           WHERE b.id=invitation_code.batch_id
             AND (b.member_day IS NULL OR (b.member_day=? AND u.banned=0
               AND EXISTS (SELECT 1 FROM member_invitation_spend s WHERE s.user_id=u.id AND s.spent>=?)))
         )
       RETURNING id`
  )
    .bind(
      reservationId,
      now + RESERVATION_TTL_MS,
      await hashToken(normalized),
      now,
      day,
      INVITATION_SPEND_THRESHOLD
    )
    .first<{ id: string }>();
  return result ? { codeId: result.id, reservationId } : null;
}

export async function countDailyInvitationSignups(day = invitationDay()) {
  const count = await env.DB.prepare(
    "SELECT count(*) AS count FROM invitation_code WHERE used_at>=? AND used_at<?"
  )
    .bind(invitationDayStart(day), invitationDayStart(day + 1))
    .first<number>("count");
  return count ?? 0;
}

export async function completeInvitationReservation(
  reservation: InvitationReservation,
  userId: string | null
) {
  // The user INSERT trigger consumes the code in the same SQLite transaction.
  // A failed account/session response must never make an existing user’s code reusable.
  const result = await env.DB.prepare(
    "SELECT id FROM invitation_code WHERE id=? AND state='used' AND used_by=?"
  )
    .bind(reservation.codeId, userId)
    .first<{ id: string }>();
  return result !== null;
}

export async function releaseInvitationReservation(
  reservation: InvitationReservation
) {
  await env.DB.prepare(
    "UPDATE invitation_code SET state='unused', reservation_id=NULL, reserved_until=NULL WHERE id=? AND reservation_id=? AND state='reserved'"
  )
    .bind(reservation.codeId, reservation.reservationId)
    .run();
}
