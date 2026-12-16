import { env } from "cloudflare:workers";
import { InvalidRequestError } from "@/lib/errors";

const encoder = new TextEncoder();
const cardPattern = /^[A-F0-9]{32}$/;

function normalize(value: string) {
  return value.trim().toUpperCase().replaceAll("-", "");
}

async function digest(value: string) {
  const bytes = await crypto.subtle.digest("SHA-256", encoder.encode(value));
  return Buffer.from(bytes).toString("hex");
}

export function importCodeEncryptionKey(
  missingKeyMessage = "兑换码加密密钥尚未配置。"
) {
  const raw = Buffer.from(env.CARD_ENCRYPTION_KEY ?? "", "base64");
  if (raw.length !== 32) {
    throw new Error(missingKeyMessage);
  }
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, [
    "encrypt",
    "decrypt",
  ]);
}

export async function redeemCard(userId: string, text: string) {
  const code = normalize(text);
  if (!cardPattern.test(code)) {
    throw new InvalidRequestError("兑换码无效、已核销或已作废。");
  }
  // One conditional UPDATE owns the redemption. The trigger grants both
  // benefits atomically. Read the expiry after the trigger, not from RETURNING.
  const [claim, account] = await env.DB.batch<
    | { credits: number; mcpPassHours: number }
    | { balance: number; mcpAccessExpiresAt: number | null }
  >([
    env.DB.prepare(`UPDATE redeem_code SET state='redeemed', redeemed_by=?1, redeemed_at=?2
      WHERE digest=?3 AND state='unused' AND EXISTS (SELECT 1 FROM user WHERE id=?1 AND banned=0)
      RETURNING credits, mcp_pass_hours AS mcpPassHours`).bind(
      userId,
      Date.now(),
      await digest(code)
    ),
    env.DB.prepare(`SELECT COALESCE(a.balance,0) AS balance,
      u.mcp_access_expires_at AS mcpAccessExpiresAt
      FROM user u LEFT JOIN credit_account a ON a.user_id=u.id WHERE u.id=?`).bind(
      userId
    ),
  ]);
  const [claimed] = claim.results;
  if (!(claimed && "credits" in claimed)) {
    throw new InvalidRequestError("兑换码无效、已核销或已作废。");
  }
  const [receipt] = account.results;
  if (!(receipt && "balance" in receipt)) {
    throw new Error("Redeemed card account receipt unavailable");
  }
  return {
    balance: receipt.balance,
    credits: claimed.credits,
    mcpAccessExpiresAt: receipt.mcpAccessExpiresAt,
    mcpPassHours: claimed.mcpPassHours,
  };
}

export async function createBatch(packageId: string, count: number) {
  const db = env.DB;
  const pack = await db
    .prepare(
      "SELECT name,credits,mcp_pass_hours FROM credit_package WHERE id=? AND enabled=1"
    )
    .bind(packageId)
    .first<{ name: string; credits: number; mcp_pass_hours: number }>();
  if (!pack) {
    throw new InvalidRequestError("请选择已启用的套餐。");
  }
  const batchId = crypto.randomUUID();
  const key = await importCodeEncryptionKey();
  const aad = encoder.encode(batchId);
  const records = await Promise.all(
    Array.from({ length: count }, async () => {
      const code = crypto.randomUUID().replaceAll("-", "").toUpperCase();
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const ciphertext = await crypto.subtle.encrypt(
        { additionalData: aad, iv, name: "AES-GCM" },
        key,
        encoder.encode(code)
      );
      return db
        .prepare(
          "INSERT INTO redeem_code(id,batch_id,digest,ciphertext,iv,hint,credits,mcp_pass_hours) VALUES(?,?,?,?,?,?,?,?)"
        )
        .bind(
          crypto.randomUUID(),
          batchId,
          await digest(code),
          Buffer.from(ciphertext).toString("base64"),
          Buffer.from(iv).toString("base64"),
          code.slice(-4),
          pack.credits,
          pack.mcp_pass_hours
        );
    })
  );

  await db.batch([
    db
      .prepare(
        "INSERT INTO redeem_batch(id,package_id,package_name,created_at) VALUES(?,?,?,?)"
      )
      .bind(batchId, packageId, pack.name, Date.now()),
    ...records,
  ]);
  return batchId;
}

export async function exportBatch(batchId: string) {
  const batch = await env.DB.prepare("SELECT id FROM redeem_batch WHERE id=?")
    .bind(batchId)
    .first();
  if (!batch) {
    return null;
  }
  const { results } =
    await env.DB.prepare(`SELECT ciphertext,iv,credits,mcp_pass_hours FROM redeem_code
    WHERE batch_id=? AND state='unused' ORDER BY id`)
      .bind(batchId)
      .all<{
        ciphertext: string;
        iv: string;
        credits: number;
        mcp_pass_hours: number;
      }>();
  const key = await importCodeEncryptionKey();
  const aad = encoder.encode(batchId);
  const lines = await Promise.all(
    results.map(async (row) => {
      const bytes = await crypto.subtle.decrypt(
        {
          additionalData: aad,
          iv: Buffer.from(row.iv, "base64"),
          name: "AES-GCM",
        },
        key,
        Buffer.from(row.ciphertext, "base64")
      );
      const code = new TextDecoder().decode(bytes).match(/.{8}/g)?.join("-");
      return `${code},${row.credits},${row.mcp_pass_hours}`;
    })
  );
  return `${["code,credits,mcp_pass_hours", ...lines].join("\r\n")}\r\n`;
}

export async function voidCard(id: string) {
  const result = await env.DB.prepare(
    "UPDATE redeem_code SET state='void' WHERE id=? AND state='unused'"
  )
    .bind(id)
    .run();
  return result.meta.changes === 1;
}
