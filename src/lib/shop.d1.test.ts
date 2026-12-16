import { env } from "cloudflare:workers";
import { expect, it } from "vitest";
import { requireSignupInvitation } from "@/lib/invitations";
import { listPacks, shopSettings } from "@/lib/shop";

it("defaults to open registration, enforces a boolean toggle and preserves other settings", async () => {
  const initial = await shopSettings();
  expect(initial.require_invitation).toBe(0);
  expect(await requireSignupInvitation()).toBe(false);
  await env.DB.prepare(
    "UPDATE shop_settings SET require_invitation=1 WHERE id=1"
  ).run();
  expect(await requireSignupInvitation()).toBe(true);
  expect(await shopSettings()).toEqual({ ...initial, require_invitation: 1 });
  await expect(
    env.DB.prepare(
      "UPDATE shop_settings SET require_invitation=2 WHERE id=1"
    ).run()
  ).rejects.toThrow();
  await expect(
    env.DB.prepare(
      "UPDATE shop_settings SET require_invitation=NULL WHERE id=1"
    ).run()
  ).rejects.toThrow();
  await env.DB.prepare(
    "UPDATE shop_settings SET require_invitation=0 WHERE id=1"
  ).run();
  expect(await requireSignupInvitation()).toBe(false);
  expect(await shopSettings()).toEqual(initial);
});

it("returns safe purchase URLs and excludes disabled packages from public reads", async () => {
  const statement = env.DB.prepare(
    "INSERT INTO credit_package (id,name,display_price,credits,enabled,created_at,purchase_url,mcp_pass_hours) VALUES(?,?,?,?,?,?,?,?)"
  );
  const validUrl = "https://shop.example.test/goods/100";
  await env.DB.batch([
    statement.bind(
      "public-pack",
      "已上架套餐",
      "¥9.90",
      100,
      1,
      1,
      validUrl,
      48
    ),
    statement.bind(
      "legacy-pack",
      "旧套餐",
      "¥1.00",
      100,
      1,
      2,
      "javascript:alert(1)",
      0
    ),
    statement.bind("pass-pack", "纯通行套餐", "¥2.00", 0, 1, 3, validUrl, 24),
    statement.bind(
      "private-pack",
      "未上架套餐",
      "¥1.00",
      100,
      0,
      4,
      validUrl,
      72
    ),
  ]);
  const packs = await listPacks();
  expect(
    packs.map(({ id, credits, mcp_pass_hours, purchaseUrl }) => ({
      credits,
      id,
      mcp_pass_hours,
      purchaseUrl,
    }))
  ).toEqual([
    {
      credits: 100,
      id: "public-pack",
      mcp_pass_hours: 48,
      purchaseUrl: validUrl,
    },
    { credits: 100, id: "legacy-pack", mcp_pass_hours: 0, purchaseUrl: "" },
    { credits: 0, id: "pass-pack", mcp_pass_hours: 24, purchaseUrl: validUrl },
  ]);
  expect(await listPacks(false)).toEqual(packs);
  expect(await listPacks(true)).toEqual([
    ...packs,
    expect.objectContaining({
      enabled: 0,
      id: "private-pack",
      mcp_pass_hours: 72,
      purchaseUrl: validUrl,
    }),
  ]);
  await env.DB.prepare("UPDATE credit_package SET enabled=0").run();
  expect(await listPacks()).toEqual([]);
});

it("defaults legacy credit-only packages to zero MCP pass hours", async () => {
  await env.DB.prepare(
    "INSERT INTO credit_package (id,name,display_price,credits,enabled,created_at) VALUES('credit-only','积分套餐','¥1',100,1,1)"
  ).run();
  expect(await listPacks()).toEqual([
    {
      credits: 100,
      display_price: "¥1",
      enabled: 1,
      id: "credit-only",
      mcp_pass_hours: 0,
      name: "积分套餐",
      purchaseUrl: "",
    },
  ]);
});

it.each([
  [0, 0],
  [-1, 24],
  [0, -1],
  [0, 8761],
  [0, 1.5],
])(
  "rejects packages with invalid benefits: %i credits, %s hours",
  async (credits, hours) => {
    const before = await listPacks(true);
    await expect(
      env.DB.prepare(
        "INSERT INTO credit_package (id,name,display_price,credits,enabled,created_at,mcp_pass_hours) VALUES('invalid','无效套餐','¥1',?,1,1,?)"
      )
        .bind(credits, hours)
        .run()
    ).rejects.toThrow();
    expect(await listPacks(true)).toEqual(before);
  }
);

it("retains the configured shop URL and supports an empty preparing shop", async () => {
  expect((await shopSettings()).shop_url).toBe("");
  await env.DB.prepare("UPDATE shop_settings SET shop_url=? WHERE id=1")
    .bind("https://shop.example.test/store")
    .run();
  expect((await shopSettings()).shop_url).toBe(
    "https://shop.example.test/store"
  );
});
