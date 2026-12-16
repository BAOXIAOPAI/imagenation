import assert from "node:assert/strict";
import { test } from "node:test";
import { createHttpWorker, readServerFn } from "./http-worker.mjs";

const hiddenName = "DO_NOT_LEAK_DISABLED_7839";
const hiddenUrl = "https://shop.example.test/hidden";
const productUrl = "https://shop.example.test/goods/100";
const shopUrl = "https://shop.example.test/store";
const unsafeUrls = [
  "javascript:alert(1)",
  "http://shop.example.test",
  "https://user:pass@shop.example.test",
  "https://@shop.example.test",
  "https:///shop.example.test",
  "not a url",
];
const articles = /<article\b[^>]*>[\s\S]*?<\/article>/g;

async function shopHtml(worker) {
  const response = await worker.request("/shop");
  if (response.status !== 200) {
    throw new Error(`GET /shop returned ${response.status}`);
  }
  return response.text();
}

test("public shop HTTP returns only enabled packages and exposes their safe purchase URLs", async () => {
  const worker = await createHttpWorker();
  try {
    const pack = worker.db.prepare(
      "INSERT INTO credit_package (id,name,display_price,credits,enabled,created_at,purchase_url,mcp_pass_hours) VALUES(?,?,?,?,?,?,?,?)"
    );
    await worker.db.batch([
      pack.bind(
        "visible-pack",
        "公开积分包",
        "¥9.90",
        100,
        1,
        1,
        productUrl,
        48
      ),
      pack.bind(
        "legacy-pack",
        "旧积分包",
        "¥19.90",
        200,
        1,
        2,
        unsafeUrls[0],
        0
      ),
      pack.bind(
        "pass-pack",
        "24 小时纯通行包",
        "¥2.00",
        0,
        1,
        3,
        productUrl,
        24
      ),
      pack.bind(
        "hidden-pack",
        hiddenName,
        "SECRET_PRICE",
        999,
        0,
        4,
        hiddenUrl,
        72
      ),
    ]);
    await Promise.all(
      [undefined, { includeDisabled: true }, { enabled: 0 }].map(
        async (data) => {
          const response = await worker.serverFn("getPublicShop", { data });
          assert.equal(response.status, 200);
          const payload = await readServerFn(response);
          assert.deepEqual(payload.result, {
            packs: [
              {
                credits: 100,
                displayPrice: "¥9.90",
                id: "visible-pack",
                mcpPassHours: 48,
                name: "公开积分包",
                purchaseUrl: productUrl,
              },
              {
                credits: 200,
                displayPrice: "¥19.90",
                id: "legacy-pack",
                mcpPassHours: 0,
                name: "旧积分包",
                purchaseUrl: "",
              },
              {
                credits: 0,
                displayPrice: "¥2.00",
                id: "pass-pack",
                mcpPassHours: 24,
                name: "24 小时纯通行包",
                purchaseUrl: productUrl,
              },
            ],
            shopUrl: "",
          });
        }
      )
    );
    const html = (await shopHtml(worker)).replace(/<!--[\s\S]*?-->/g, "");
    const [direct, unconfigured, pass] = html.match(articles);
    assert.ok(direct.includes("公开积分包"));
    assert.ok(direct.includes(`href="${productUrl}"`));
    assert.ok(direct.includes('rel="noopener noreferrer"'));
    assert.ok(direct.includes('target="_blank"'));
    assert.ok(direct.includes("前往购买"));
    assert.ok(direct.includes("100 积分"));
    assert.ok(direct.includes("MCP 通行 48 小时"));
    assert.ok(unconfigured.includes("旧积分包"));
    assert.ok(unconfigured.includes("暂未配置购买链接"));
    assert.equal(unconfigured.includes("MCP 通行"), false);
    assert.ok(pass.includes("24 小时纯通行包"));
    assert.ok(pass.includes("MCP 通行 24 小时"));
    assert.ok(pass.includes("解除 MCP 每日 50 次数量限制"));
    assert.ok(pass.includes("生成仍正常扣积分"));
    assert.ok(pass.includes("此套餐不含积分，请另备足够积分"));
    assert.ok(pass.includes(`href="${productUrl}"`));
    assert.equal(pass.includes("0 积分"), false);
    assert.ok(html.includes("若尚未到期，则从原到期时间继续累加"));
    assert.ok(html.includes("已到期则从本次兑换时间重新计算"));
    assert.ok(html.includes("仍受并发与调用频率限制"));
    assert.ok(html.includes(">购买与兑换</h2>"));
    assert.ok(html.includes('href="/credits#redeem"'));
    for (const privateValue of [
      hiddenName,
      "SECRET_PRICE",
      hiddenUrl,
      unsafeUrls[0],
      "店铺筹备中",
    ]) {
      assert.equal(html.includes(privateValue), false, privateValue);
    }

    await worker.db.prepare("UPDATE credit_package SET enabled=0").run();
    const empty = await shopHtml(worker);
    assert.ok(empty.includes("暂时没有已上架套餐"));
    assert.ok(empty.includes("店铺筹备中"));
    assert.ok(empty.includes('href="/credits#redeem"'));
    assert.equal(empty.includes("公开积分包"), false);

    await Promise.all(
      ["/", "/credits"].map(async (path) => {
        const response = await worker.request(path);
        assert.equal(response.status, 200);
        const page = await response.text();
        assert.ok(page.includes('href="/shop"'));
        assert.equal(page.includes(hiddenName), false);
        if (path === "/credits") {
          assert.ok(page.includes('id="redeem"'));
          assert.ok(page.includes('id="redeem-card"'));
        } else {
          assert.ok(page.includes("MCP 接入"));
          assert.ok(page.includes("工作台快捷入口"));
        }
      })
    );
  } finally {
    await worker.dispose();
  }
});

test("shop cards prefer individual purchase links and fall back to the configured store", async () => {
  const worker = await createHttpWorker();
  try {
    await worker.db.batch([
      worker.db
        .prepare("UPDATE shop_settings SET shop_url=? WHERE id=1")
        .bind(shopUrl),
      worker.db
        .prepare(
          "INSERT INTO credit_package (id,name,display_price,credits,enabled,created_at,purchase_url) VALUES('direct','直接购买','¥1',100,1,1,?)"
        )
        .bind(productUrl),
      worker.db.prepare(
        "INSERT INTO credit_package (id,name,display_price,credits,enabled,created_at) VALUES('fallback','店铺购买','¥2',200,1,2)"
      ),
    ]);
    const html = await shopHtml(worker);
    const [direct, fallback] = html.match(articles);
    assert.ok(direct.includes(`href="${productUrl}"`));
    assert.equal(direct.includes(shopUrl), false);
    assert.ok(fallback.includes(`href="${shopUrl}"`));
    assert.ok(fallback.includes('rel="noopener noreferrer"'));
    assert.ok(fallback.includes('target="_blank"'));
    assert.ok(fallback.includes("前往店铺购买"));
    assert.ok(html.includes(">购买与兑换</h2>"));
    assert.equal(html.includes("店铺筹备中"), false);

    await worker.db.prepare("UPDATE credit_package SET enabled=0").run();
    const empty = await shopHtml(worker);
    assert.ok(empty.includes(`href="${shopUrl}"`));
    assert.ok(empty.includes(">购买与兑换</h2>"));
  } finally {
    await worker.dispose();
  }
});

for (const unsafe of unsafeUrls) {
  test(`shop HTTP omits unsafe stored URLs: ${unsafe}`, async () => {
    const worker = await createHttpWorker();
    try {
      await worker.db.batch([
        worker.db
          .prepare("UPDATE shop_settings SET shop_url=? WHERE id=1")
          .bind(unsafe),
        worker.db
          .prepare(
            "INSERT INTO credit_package (id,name,display_price,credits,enabled,created_at,purchase_url) VALUES('legacy','旧套餐','¥1',100,1,1,?)"
          )
          .bind(unsafe),
      ]);
      const value = await worker.serverFn("getPublicShop").then(readServerFn);
      assert.equal(value.result.shopUrl, "");
      assert.equal(value.result.packs[0].purchaseUrl, "");
    } finally {
      await worker.dispose();
    }
  });
}
