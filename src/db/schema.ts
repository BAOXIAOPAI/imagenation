import { sql } from "drizzle-orm";
import {
  type AnySQLiteColumn,
  check,
  index,
  integer,
  primaryKey,
  real,
  sqliteTable,
  text,
  unique,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";

export type JsonValue =
  | boolean
  | JsonObject
  | JsonValue[]
  | null
  | number
  | string;
export type JsonObject = { [key: string]: JsonValue };

const timestamps = {
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .$defaultFn(() => new Date())
    .notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .$defaultFn(() => new Date())
    .notNull(),
};

// SQLite has no enum type. These lists give Drizzle a typed union on the column.
// They are not checked at runtime, so every write must go through typed code.

/** Why a credit entry exists. One term per idea; see CONTEXT.md. */
export const CREDIT_REASON = [
  "grant",
  "purchase",
  "spend",
  "refund",
  "adjustment",
] as const;

export const GENERATION_STATUS = ["pending", "succeeded", "failed"] as const;

/**
 * Why a generation failed. `moderation` is deliberately separate from the
 * rest: it is the only failure that keeps the credits, so refund logic reads
 * this column rather than re-deriving intent from an error message.
 */
export const GENERATION_ERROR = [
  "admin_cancelled",
  "moderation",
  "rate_limited",
  "upstream",
  "timeout",
  "invalid",
] as const;

export const PURCHASE_STATUS = [
  "pending",
  "paid",
  "expired",
  "failed",
] as const;

export const WEBHOOK_EVENT_STATUS = [
  "completed",
  "received",
  "processing",
  "processed",
  "ignored",
  "failed",
] as const;

export const USER_POOL = ["local", "zenshi"] as const;
export type UserPool = (typeof USER_POOL)[number];

export const users = sqliteTable(
  "user",
  {
    banned: integer("banned", { mode: "boolean" }).default(false).notNull(),
    bannedAt: integer("banned_at", { mode: "timestamp_ms" }),
    banReason: text("ban_reason"),
    dailyGenerationLimit: integer("daily_generation_limit"),
    email: text("email").notNull(),
    emailVerified: integer("email_verified", { mode: "boolean" })
      .default(false)
      .notNull(),
    externalEmail: text("external_email"),
    externalUsername: text("external_username"),
    id: text("id").primaryKey(),
    image: text("image"),
    mcpAccessExpiresAt: integer("mcp_access_expires_at", {
      mode: "timestamp_ms",
    }),
    // Historical column kept for existing databases.
    mobile: text("mobile"),
    name: text("name").notNull(),
    role: text("role").default("customer").notNull(),
    signupInvitationId: text("signup_invitation_id").references(
      (): AnySQLiteColumn => invitationCodes.id
    ),
    // Historical column kept so removing the feature does not rewrite accounts.
    sponsorConfirmed: integer("sponsor_confirmed", { mode: "boolean" })
      .default(false)
      .notNull(),
    twoFactorEnabled: integer("two_factor_enabled", { mode: "boolean" })
      .default(false)
      .notNull(),
    userPool: text("user_pool", { enum: USER_POOL }).default("local").notNull(),
    zenshiCheckedAt: integer("zenshi_checked_at", { mode: "timestamp_ms" }),
    ...timestamps,
  },
  (table) => [
    uniqueIndex("user_email_unique").on(table.email),
    uniqueIndex("user_signup_invitation_unique").on(table.signupInvitationId),
    index("user_created_idx").on(table.createdAt),
    index("user_pool_created_idx").on(table.userPool, table.createdAt),
  ]
);

export const sessions = sqliteTable(
  "session",
  {
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
    id: text("id").primaryKey(),
    ipAddress: text("ip_address"),
    mfaVerified: integer("mfa_verified", { mode: "boolean" })
      .default(false)
      .notNull(),
    token: text("token").notNull(),
    userAgent: text("user_agent"),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    ...timestamps,
  },
  (table) => [
    uniqueIndex("session_token_unique").on(table.token),
    index("session_user_id_idx").on(table.userId),
  ]
);

/** Better Auth's native TOTP state. Secrets are encrypted by Better Auth. */
export const twoFactor = sqliteTable(
  "two_factor",
  {
    backupCodes: text("backup_codes").notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .$defaultFn(() => new Date())
      .notNull(),
    failedVerificationCount: integer("failed_verification_count")
      .default(0)
      .notNull(),
    id: text("id").primaryKey(),
    lockedUntil: integer("locked_until", { mode: "timestamp_ms" }),
    secret: text("secret").notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .$defaultFn(() => new Date())
      .notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    verified: integer("verified", { mode: "boolean" }).default(true).notNull(),
  },
  (table) => [
    uniqueIndex("two_factor_user_id_unique").on(table.userId),
    index("two_factor_locked_until_idx").on(table.lockedUntil),
  ]
);

export const accounts = sqliteTable(
  "account",
  {
    accessToken: text("access_token"),
    accessTokenExpiresAt: integer("access_token_expires_at", {
      mode: "timestamp_ms",
    }),
    accountId: text("account_id").notNull(),
    id: text("id").primaryKey(),
    idToken: text("id_token"),
    password: text("password"),
    providerId: text("provider_id").notNull(),
    refreshToken: text("refresh_token"),
    refreshTokenExpiresAt: integer("refresh_token_expires_at", {
      mode: "timestamp_ms",
    }),
    scope: text("scope"),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    ...timestamps,
  },
  (table) => [
    index("account_user_id_idx").on(table.userId),
    uniqueIndex("account_provider_account_unique")
      .on(table.providerId, table.accountId)
      .where(sql`provider_id <> 'credential'`),
  ]
);

export const verifications = sqliteTable(
  "verification",
  {
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
    id: text("id").primaryKey(),
    identifier: text("identifier").notNull(),
    value: text("value").notNull(),
    ...timestamps,
  },
  (table) => [index("verification_identifier_idx").on(table.identifier)]
);

/**
 * The spendable balance, one row per user.
 *
 * This is a cache of the sum of `credit_entry`, not a second truth. Every
 * write updates both in one D1 batch. The CHECK is the overspend guard: a
 * spend that would take the balance below zero aborts the batch, exactly as
 * the parent template guarded stock. See ADR-0016.
 */
export const creditAccounts = sqliteTable(
  "credit_account",
  {
    balance: integer("balance").default(0).notNull(),
    userId: text("user_id")
      .primaryKey()
      .references(() => users.id, { onDelete: "cascade" }),
    ...timestamps,
  },
  (table) => [
    check("credit_account_balance_not_negative", sql`${table.balance} >= 0`),
  ]
);

/**
 * Append-only. A row is never updated or deleted, so the balance can always be
 * rebuilt by summing `delta`.
 *
 * `idrValue` is recorded on purchases and grants only. A spend is denominated
 * in credits, and a later price change must not rewrite what an old spend
 * cost. See CONTEXT.md.
 */
export const creditEntries = sqliteTable(
  "credit_entry",
  {
    delta: integer("delta").notNull(),
    id: text("id").primaryKey(),
    idrValue: integer("idr_value"),
    note: text("note"),
    reason: text("reason", { enum: CREDIT_REASON }).notNull(),
    refId: text("ref_id").notNull(),
    refType: text("ref_type").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    ...timestamps,
  },
  (table) => [
    index("credit_entry_user_created_idx").on(table.userId, table.createdAt),
    index("credit_entry_created_idx").on(table.createdAt),
    // The double-credit guard. A repeated Mayar webhook and a repeated refund
    // both violate this, which aborts the batch instead of paying twice.
    unique("credit_entry_ref_unique").on(
      table.refType,
      table.refId,
      table.reason
    ),
  ]
);

/**
 * One attempt to turn a prompt into an image. The row is written before the
 * model is called, so a closed tab, a crash, or a refund all have something to
 * point at. See ADR-0017.
 */
export const referenceUploads = sqliteTable(
  "mcp_reference_upload",
  {
    channelId: text("channel_id").notNull(),
    createdAt: integer("created_at").notNull(),
    expiresAt: integer("expires_at").notNull(),
    id: text("id").primaryKey(),
    upstreamRef: text("upstream_ref").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
  },
  (table) => [index("mcp_reference_expiry").on(table.expiresAt)]
);
export const generations = sqliteTable(
  "generation",
  {
    aspectRatio: text("aspect_ratio").notNull(),
    completedAt: integer("completed_at", { mode: "timestamp_ms" }),
    creditCost: integer("credit_cost").notNull(),
    errorCode: text("error_code", { enum: GENERATION_ERROR }),
    errorMessage: text("error_message"),
    historyDeletedAt: integer("history_deleted_at", { mode: "timestamp_ms" }),
    id: text("id").primaryKey(),
    mcpAttempts: integer("mcp_attempts").default(0).notNull(),
    mcpBatchId: text("mcp_batch_id"),
    mcpBatchIndex: integer("mcp_batch_index"),
    mcpClientKeyId: text("mcp_client_key_id"),
    mcpDue: integer("mcp_due").default(0).notNull(),
    mcpKey: text("mcp_key"),
    mcpPhase: text("mcp_phase", {
      enum: ["queued", "submitting", "running", "storing"],
    }),
    mcpTask: text("mcp_task"),
    mediaType: text("media_type"),
    mode: text("mode", { enum: ["t2i", "edit"] })
      .notNull()
      .default("t2i"),
    model: text("model").notNull(),
    // R2 object key, not an address. See ADR-0013.
    objectKey: text("object_key"),
    prompt: text("prompt").notNull(),
    referenceChannel: text("reference_channel"),
    referenceIds: text("reference_ids").notNull().default("[]"),
    // R2 keys of the reference images this generation was given, in order.
    referenceKeys: text("reference_keys", { mode: "json" })
      .$type<string[]>()
      .default([])
      .notNull(),
    refundedAt: integer("refunded_at", { mode: "timestamp_ms" }),
    resolution: text("resolution").notNull(),
    resultConsumedAt: integer("result_consumed_at", { mode: "timestamp_ms" }),
    resultExpiresAt: integer("result_expires_at", { mode: "timestamp_ms" }),
    seed: integer("seed"),
    sharePromptVisible: integer("share_prompt_visible", { mode: "boolean" })
      .default(true)
      .notNull(),
    // Historical sharing metadata; it does not extend the retention period.
    shareToken: text("share_token"),
    source: text("source", { enum: ["web", "mcp"] })
      .default("web")
      .notNull(),
    status: text("status", { enum: GENERATION_STATUS })
      .default("pending")
      .notNull(),
    // What the call actually cost upstream, in USD. Never shown to a user, and
    // impossible to recover later, so it is stored on every row.
    upstreamCostUsd: real("upstream_cost_usd"),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    variant: text("variant"),
    ...timestamps,
  },
  (table) => [
    index("generation_user_created_idx").on(table.userId, table.createdAt),
    index("generation_created_idx").on(table.createdAt),
    index("generation_completed_idx").on(table.completedAt),
    // The cron scans by status and age to refund whatever got stuck.
    index("generation_status_created_idx").on(table.status, table.createdAt),
    index("generation_mcp_due_idx").on(
      table.status,
      table.mcpPhase,
      table.mcpDue
    ),
    index("generation_mcp_key_idx").on(table.mcpKey, table.status),
    uniqueIndex("generation_share_token_unique").on(table.shareToken),
    index("generation_pending_user_idx")
      .on(table.userId)
      .where(sql`status = 'pending'`),
    uniqueIndex("generation_one_active_per_user")
      .on(table.userId)
      .where(sql`status='pending' AND mcp_phase IS NOT 'queued'`),
    uniqueIndex("generation_batch_index_unique").on(
      table.mcpBatchId,
      table.mcpBatchIndex
    ),
    check("generation_source_check", sql`${table.source} IN ('web','mcp')`),
    check(
      "generation_batch_index_check",
      sql`${table.mcpBatchIndex} BETWEEN 0 AND 4`
    ),
  ]
);

/**
 * The idempotency key the browser sends with a generate request. A repeat
 * violates this primary key, which aborts the batch and prevents a second
 * charge. See ADR-0002 and ADR-0003.
 */
export const generationRequests = sqliteTable(
  "generation_request",
  {
    fingerprint: text("fingerprint").notNull(),
    generationId: text("generation_id")
      .notNull()
      .references(() => generations.id, { onDelete: "cascade" }),
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    ...timestamps,
  },
  (table) => [
    index("generation_request_generation_id_idx").on(table.generationId),
  ]
);

/** One attempt to buy a credit pack through a Mayar invoice. */
export const creditPurchases = sqliteTable(
  "credit_purchase",
  {
    amount: integer("amount").notNull(),
    // Set when the credits reach the ledger, so a replayed webhook and the
    // reconciliation job cannot both grant.
    creditedAt: integer("credited_at", { mode: "timestamp_ms" }),
    credits: integer("credits").notNull(),
    currency: text("currency").default("IDR").notNull(),
    // When the payment stops being payable. Mayar's channel expiry is written
    // here when it gives one, so there is one expiry and not two.
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }),
    id: text("id").primaryKey(),
    // The last time this purchase was read back from Mayar. Claimed before the
    // call, so a burst of polls produces one request. See ADR-0021.
    lastCheckedAt: integer("last_checked_at", { mode: "timestamp_ms" }),
    mayarInvoiceId: text("mayar_invoice_id"),
    mayarTransactionId: text("mayar_transaction_id"),
    packId: text("pack_id").notNull(),
    paidAt: integer("paid_at", { mode: "timestamp_ms" }),
    // What the buyer needs on screen to pay: the QR string, the virtual account
    // number, or the e-wallet links. Normalized before it is written, never the
    // raw provider object, and never evidence of payment.
    paymentDetail: text("payment_detail", { mode: "json" }).$type<JsonObject>(),
    paymentMethod: text("payment_method"),
    paymentUrl: text("payment_url"),
    reference: text("reference").notNull(),
    status: text("status", { enum: PURCHASE_STATUS })
      .default("pending")
      .notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    ...timestamps,
  },
  (table) => [
    uniqueIndex("credit_purchase_reference_unique").on(table.reference),
    uniqueIndex("credit_purchase_invoice_id_unique").on(table.mayarInvoiceId),
    uniqueIndex("credit_purchase_transaction_id_unique").on(
      table.mayarTransactionId
    ),
    index("credit_purchase_user_created_idx").on(table.userId, table.createdAt),
    // The reconciliation job scans by status and age.
    index("credit_purchase_status_created_idx").on(
      table.status,
      table.createdAt
    ),
  ]
);

export const webhookEvents = sqliteTable(
  "webhook_event",
  {
    attemptCount: integer("attempt_count").default(0).notNull(),
    completedAt: integer("completed_at", { mode: "timestamp_ms" }),
    errorMessage: text("error_message"),
    eventType: text("event_type").notNull(),
    id: text("id").primaryKey(),
    lockedUntil: integer("locked_until", { mode: "timestamp_ms" }),
    payload: text("payload", { mode: "json" }).$type<JsonObject>().notNull(),
    processedAt: integer("processed_at", { mode: "timestamp_ms" }),
    provider: text("provider").default("mayar").notNull(),
    providerEventId: text("provider_event_id").notNull(),
    status: text("status", { enum: WEBHOOK_EVENT_STATUS })
      .default("received")
      .notNull(),
    transactionId: text("transaction_id"),
    ...timestamps,
  },
  (table) => [
    unique("webhook_provider_event_unique").on(
      table.provider,
      table.providerEventId
    ),
    uniqueIndex("webhook_transaction_id_unique").on(table.transactionId),
  ]
);

export const setupMetadata = sqliteTable(
  "setup_metadata",
  {
    id: text("id").primaryKey(),
    key: text("key").notNull(),
    value: text("value", { mode: "json" }).$type<JsonObject>().notNull(),
    ...timestamps,
  },
  // One row per key. The constraint is what makes the setup claim a race the
  // database decides rather than the application. See ADR-0014.
  (table) => [uniqueIndex("setup_metadata_key_unique").on(table.key)]
);

export const shopSettings = sqliteTable(
  "shop_settings",
  {
    generationEnabled: integer("generation_enabled").notNull().default(1),
    id: integer("id").primaryKey(),
    mcpDailyLimit: integer("mcp_daily_limit").notNull().default(100),
    mcpEnabled: integer("mcp_enabled").notNull().default(0),
    mcpRequirePass: integer("mcp_require_pass").notNull().default(1),
    requireInvitation: integer("require_invitation").notNull().default(0),
    shopUrl: text("shop_url").notNull().default(""),
    signupCredits: integer("signup_credits").notNull().default(0),
  },
  (t) => [
    check("shop_settings_id_check", sql`${t.id}=1`),
    check(
      "shop_settings_signup_check",
      sql`${t.signupCredits} BETWEEN 0 AND 10000`
    ),
    check("shop_settings_enabled_check", sql`${t.generationEnabled} IN (0,1)`),
    check(
      "shop_settings_invitation_check",
      sql`${t.requireInvitation} IN (0,1)`
    ),
    check("shop_settings_mcp_enabled_check", sql`${t.mcpEnabled} IN (0,1)`),
    check("shop_settings_mcp_pass_check", sql`${t.mcpRequirePass} IN (0,1)`),
    check("shop_settings_mcp_limit_check", sql`${t.mcpDailyLimit} >= 0`),
  ]
);

export const mcpApiKeys = sqliteTable(
  "mcp_api_key",
  {
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    id: text("id").primaryKey().notNull(),
    keyHash: text("key_hash").notNull().unique(),
    name: text("name").notNull(),
    prefix: text("prefix").notNull(),
    revokedAt: integer("revoked_at", { mode: "timestamp_ms" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
  },
  (t) => [index("mcp_api_key_user_idx").on(t.userId, t.createdAt)]
);

export const mcpDailyQuota = sqliteTable(
  "mcp_daily_quota",
  {
    dayKey: text("day_key").notNull(),
    usedCount: integer("used_count").notNull().default(0),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.dayKey] }),
    check("mcp_quota_used_count_check", sql`${t.usedCount} >= 0`),
  ]
);

export const modelSettings = sqliteTable(
  "model_settings",
  {
    cost: integer("cost").notNull(),
    enabled: integer("enabled").notNull(),
    id: text("id").primaryKey(),
    label: text("label").notNull(),
  },
  (t) => [
    check("model_settings_cost_check", sql`${t.cost} BETWEEN 1 AND 10000`),
    check("model_settings_enabled_check", sql`${t.enabled} IN (0,1)`),
  ]
);

export const creditPackages = sqliteTable(
  "credit_package",
  {
    createdAt: integer("created_at").notNull(),
    credits: integer("credits").notNull(),
    displayPrice: text("display_price").notNull(),
    enabled: integer("enabled").notNull(),
    id: text("id").primaryKey(),
    mcpPassHours: integer("mcp_pass_hours").default(0).notNull(),
    name: text("name").notNull(),
    purchaseUrl: text("purchase_url").notNull().default(""),
  },
  (t) => [
    check(
      "credit_package_credits_check",
      sql`${t.credits} BETWEEN 0 AND 100000`
    ),
    check(
      "credit_package_pass_hours_check",
      sql`typeof(${t.mcpPassHours})='integer' AND ${t.mcpPassHours} BETWEEN 0 AND 8760`
    ),
    check(
      "credit_package_credits_or_pass_check",
      sql`${t.credits} > 0 OR ${t.mcpPassHours} > 0`
    ),
    check("credit_package_enabled_check", sql`${t.enabled} IN (0,1)`),
  ]
);

export const redeemBatches = sqliteTable("redeem_batch", {
  createdAt: integer("created_at").notNull(),
  id: text("id").primaryKey(),
  packageId: text("package_id")
    .notNull()
    .references(() => creditPackages.id),
  packageName: text("package_name").notNull(),
});

export const redeemCodes = sqliteTable(
  "redeem_code",
  {
    batchId: text("batch_id")
      .notNull()
      .references(() => redeemBatches.id),
    ciphertext: text("ciphertext").notNull(),
    credits: integer("credits").notNull(),
    digest: text("digest").notNull().unique(),
    hint: text("hint").notNull(),
    id: text("id").primaryKey(),
    iv: text("iv").notNull(),
    mcpPassHours: integer("mcp_pass_hours").default(0).notNull(),
    redeemedAt: integer("redeemed_at"),
    redeemedBy: text("redeemed_by").references(() => users.id, {
      onDelete: "set null",
    }),
    state: text("state", { enum: ["unused", "redeemed", "void"] })
      .notNull()
      .default("unused"),
  },
  (t) => [
    index("redeem_code_batch_idx").on(t.batchId),
    index("redeem_code_redeemed_idx").on(t.redeemedAt),
    check("redeem_code_credits_check", sql`${t.credits}>=0`),
    check(
      "redeem_code_pass_hours_check",
      sql`typeof(${t.mcpPassHours})='integer' AND ${t.mcpPassHours} BETWEEN 0 AND 8760`
    ),
    check(
      "redeem_code_credits_or_pass_check",
      sql`${t.credits} > 0 OR ${t.mcpPassHours} > 0`
    ),
    check(
      "redeem_code_state_check",
      sql`${t.state} IN ('unused','redeemed','void')`
    ),
  ]
);

export const imageReservation = sqliteTable(
  "image_reservation",
  {
    bytes: integer("bytes").notNull(),
    generationId: text("generation_id").primaryKey().notNull(),
    objectKey: text("object_key").notNull().unique(),
  },
  (t) => [check("image_reservation_positive", sql`${t.bytes}>0`)]
);

export const imageStorage = sqliteTable(
  "image_storage",
  {
    id: integer("id").primaryKey(),
    usedBytes: integer("used_bytes").notNull().default(0),
  },
  (t) => [
    check("image_storage_id_check", sql`${t.id}=1`),
    check("image_storage_bytes_check", sql`${t.usedBytes}>=0`),
  ]
);

export const invitationBatches = sqliteTable(
  "invitation_batch",
  {
    createdAt: integer("created_at").notNull(),
    createdBy: text("created_by").references(() => users.id, {
      onDelete: "set null",
    }),
    encryptedCodes: text("encrypted_codes"),
    id: text("id").primaryKey(),
    memberDay: integer("member_day"),
    note: text("note").notNull().default(""),
    totalCount: integer("total_count").notNull(),
  },
  (table) => [
    index("invitation_batch_created_idx").on(table.createdAt),
    uniqueIndex("invitation_batch_member_day_unique").on(
      table.createdBy,
      table.memberDay
    ),
    check(
      "invitation_batch_total_count_check",
      sql`${table.totalCount} BETWEEN 1 AND 500`
    ),
  ]
);

export const invitationCodes = sqliteTable(
  "invitation_code",
  {
    batchId: text("batch_id")
      .notNull()
      .references(() => invitationBatches.id, { onDelete: "cascade" }),
    codeHash: text("code_hash").notNull(),
    createdAt: integer("created_at").notNull(),
    hint: text("hint").notNull(),
    id: text("id").primaryKey(),
    reservationId: text("reservation_id"),
    reservedUntil: integer("reserved_until"),
    state: text("state", {
      enum: ["unused", "reserved", "used", "void"],
    })
      .default("unused")
      .notNull(),
    usedAt: integer("used_at"),
    usedBy: text("used_by").references(() => users.id, {
      onDelete: "set null",
    }),
  },
  (table) => [
    index("invitation_code_batch_state_idx").on(table.batchId, table.state),
    index("invitation_code_used_at_idx").on(table.usedAt),
    uniqueIndex("invitation_code_hash_unique").on(table.codeHash),
    uniqueIndex("invitation_code_reservation_unique").on(table.reservationId),
    check(
      "invitation_code_state_check",
      sql`${table.state} IN ('unused', 'reserved', 'used', 'void')`
    ),
    check(
      "invitation_code_reservation_check",
      sql`((${table.state} = 'reserved' AND ${table.reservationId} IS NOT NULL AND ${table.reservedUntil} IS NOT NULL) OR (${table.state} != 'reserved' AND ${table.reservationId} IS NULL AND ${table.reservedUntil} IS NULL))`
    ),
    check(
      "invitation_code_used_at_check",
      sql`(${table.state} = 'used') = (${table.usedAt} IS NOT NULL)`
    ),
  ]
);

export const siteAnnouncement = sqliteTable("site_announcement", {
  draftBody: text("draft_body").notNull(),
  draftTitle: text("draft_title").notNull(),
  id: integer("id").primaryKey(),
  publishedBody: text("published_body"),
  publishedTitle: text("published_title"),
  revision: text("revision"),
});

/** Minimal, append-only record of administrator mutations and image access. */
export const adminAuditLogs = sqliteTable(
  "admin_audit_log",
  {
    action: text("action").notNull(),
    actorUserId: text("actor_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: integer("created_at").notNull(),
    detail: text("detail"),
    id: text("id").primaryKey(),
    targetId: text("target_id"),
    targetType: text("target_type").notNull(),
  },
  (table) => [
    index("admin_audit_created_idx").on(table.createdAt),
    index("admin_audit_actor_created_idx").on(
      table.actorUserId,
      table.createdAt
    ),
  ]
);

export const authSchema = {
  account: accounts,
  session: sessions,
  twoFactor,
  user: users,
  verification: verifications,
};

export const schema = {
  ...authSchema,
  adminAuditLogs,
  creditAccounts,
  creditEntries,
  creditPurchases,
  generationRequests,
  generations,
  invitationBatches,
  invitationCodes,
  mcpApiKeys,
  mcpDailyQuota,
  setupMetadata,
  webhookEvents,
};
