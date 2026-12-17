import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { readD1Migrations } from "@cloudflare/vitest-pool-workers";
import { Miniflare } from "miniflare";
import { expect, it } from "vitest";

it("upgrades populated card tables without losing references, redemption state, or account balances", async () => {
  const worker = new Miniflare({
    compatibilityDate: "2026-08-05",
    d1Databases: ["DB"],
    modules: true,
    script: "export default {fetch(){return new Response('fixture')}}",
  });
  try {
    const db = await worker.getD1Database("DB");
    const migrations = await readD1Migrations(resolve("drizzle"));
    const latest = migrations.find((m) => m.name.startsWith("0019_"));
    if (!latest?.name.includes("0019_mcp_pass_cards_and_50_limit")) {
      throw new Error("Expected the pass migration");
    }
    for (const migration of migrations.slice(0, migrations.indexOf(latest))) {
      // biome-ignore lint/performance/noAwaitInLoops: Migrations depend on the preceding schema.
      await db.batch(migration.queries.map((query) => db.prepare(query)));
    }
    await db.batch([
      db.prepare(
        "INSERT INTO user(id,name,email,created_at,updated_at) VALUES('owner','Fixture','owner@example.test',1,1)"
      ),
      db.prepare(
        "INSERT INTO credit_package(id,name,display_price,credits,enabled,created_at,purchase_url) VALUES('pack','Legacy credits','10',25,1,1,'https://example.test/pack')"
      ),
      db.prepare(
        "INSERT INTO redeem_batch(id,package_id,package_name,created_at) VALUES('batch','pack','Legacy credits',1)"
      ),
      ...["unused", "redeemed", "void"].map((state) =>
        db
          .prepare(
            "INSERT INTO redeem_code(id,batch_id,digest,ciphertext,iv,hint,credits,state,redeemed_by,redeemed_at) VALUES(?,'batch',?,'encrypted','iv','hint',25,?,CASE WHEN ?='redeemed' THEN 'owner' END,CASE WHEN ?='redeemed' THEN 1 END)"
          )
          .bind(state, state, state, state, state)
      ),
      db.prepare(
        "INSERT INTO credit_account(user_id,balance,created_at,updated_at) VALUES('owner',25,1,1)"
      ),
    ]);
    const oldCodes = await db
      .prepare("SELECT * FROM redeem_code ORDER BY id")
      .all();
    await db.batch(latest.queries.map((query) => db.prepare(query)));
    const upgraded = await db
      .prepare("SELECT * FROM redeem_code ORDER BY id")
      .all();
    expect(upgraded.results).toEqual(
      oldCodes.results.map((code) => ({ ...code, mcp_pass_hours: 0 }))
    );
    expect(await db.prepare("PRAGMA foreign_key_check").all()).toMatchObject({
      results: [],
    });
    expect(await db.prepare("PRAGMA quick_check").first("quick_check")).toBe(
      "ok"
    );
    expect(
      await db
        .prepare("SELECT balance FROM credit_account WHERE user_id='owner'")
        .first("balance")
    ).toBe(25);
    expect(
      await db
        .prepare(
          "SELECT purchase_url,mcp_pass_hours FROM credit_package WHERE id='pack'"
        )
        .first()
    ).toEqual({
      mcp_pass_hours: 0,
      purchase_url: "https://example.test/pack",
    });
    expect(
      await db
        .prepare(
          "SELECT mcp_enabled,mcp_require_pass,mcp_daily_limit FROM shop_settings WHERE id=1"
        )
        .first()
    ).toEqual({
      mcp_daily_limit: 50,
      mcp_enabled: 1,
      mcp_require_pass: 0,
    });
    await db
      .prepare(
        "UPDATE redeem_code SET state='redeemed',redeemed_by='owner',redeemed_at=2 WHERE id='unused'"
      )
      .run();
    expect(
      await db
        .prepare("SELECT balance FROM credit_account WHERE user_id='owner'")
        .first("balance")
    ).toBe(50);
    await db
      .prepare(
        "INSERT INTO credit_package(id,name,display_price,credits,mcp_pass_hours,enabled,created_at) VALUES('pass','24h','5',0,24,1,1)"
      )
      .run();
    await db
      .prepare("INSERT INTO redeem_batch VALUES('pass-batch','pass','24h',1)")
      .run();
    await db
      .prepare(
        "INSERT INTO redeem_code(id,batch_id,digest,ciphertext,iv,hint,credits,mcp_pass_hours) VALUES('day','pass-batch','day','encrypted','iv','hint',0,24)"
      )
      .run();
    await expect(
      db
        .prepare(
          "UPDATE redeem_code SET state='redeemed',redeemed_at=3 WHERE id='day'"
        )
        .run()
    ).rejects.toThrow("redeem_invalid_claim");
    await expect(
      db
        .prepare(
          "UPDATE redeem_code SET state='redeemed',redeemed_by='owner' WHERE id='day'"
        )
        .run()
    ).rejects.toThrow("redeem_invalid_claim");
    expect(
      await db
        .prepare("SELECT state FROM redeem_code WHERE id='day'")
        .first("state")
    ).toBe("unused");
    await db
      .prepare(
        "UPDATE redeem_code SET state='redeemed',redeemed_by='owner',redeemed_at=3 WHERE id='day'"
      )
      .run();
    await expect(
      db.prepare("UPDATE redeem_code SET state='unused' WHERE id='day'").run()
    ).rejects.toThrow("redeem_terminal_state");
    await expect(
      db.prepare("UPDATE redeem_code SET state='unused' WHERE id='void'").run()
    ).rejects.toThrow("redeem_terminal_state");
    expect(
      await db
        .prepare("SELECT mcp_access_expires_at FROM user WHERE id='owner'")
        .first("mcp_access_expires_at")
    ).toBe(3 + 86_400_000);
    expect(
      await db
        .prepare("SELECT balance FROM credit_account WHERE user_id='owner'")
        .first("balance")
    ).toBe(50);
    expect(
      await db
        .prepare("SELECT COUNT(*) AS n FROM credit_entry WHERE ref_id='day'")
        .first("n")
    ).toBe(0);
    await expect(
      db.prepare("UPDATE credit_package SET credits=0 WHERE id='pack'").run()
    ).rejects.toThrow();
    await expect(
      db
        .prepare(
          "UPDATE credit_package SET mcp_pass_hours=8761 WHERE id='pass'"
        )
        .run()
    ).rejects.toThrow();
    await expect(
      db.prepare("UPDATE redeem_code SET credits=-1 WHERE id='day'").run()
    ).rejects.toThrow();
    const schema = await readFile(
      resolve("drizzle/0019_mcp_pass_cards_and_50_limit.sql"),
      "utf8"
    );
    expect(schema).not.toContain("PRAGMA foreign_keys=OFF");
    // Deleted recipients still leave their redeemed cards consumed.
    await db.prepare("DELETE FROM user WHERE id='owner'").run();
    expect(
      await db
        .prepare("SELECT state,redeemed_by FROM redeem_code WHERE id='day'")
        .first()
    ).toEqual({ redeemed_by: null, state: "redeemed" });
    expect(
      (await db.prepare("PRAGMA foreign_key_check").all()).results
    ).toEqual([]);
  } finally {
    await worker.dispose();
  }
}, 30_000);
