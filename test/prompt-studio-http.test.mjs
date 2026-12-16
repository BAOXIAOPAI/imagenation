import assert from "node:assert/strict";
import { test } from "node:test";
import { createHttpWorker, readServerFn, signUp } from "./http-worker.mjs";

const LAUNCHER = /提示词助手/;

test("Prompt Studio is available to new zero-credit accounts without an allowlist", async () => {
  const worker = await createHttpWorker();
  try {
    const anonymous = await worker.serverFn("canUsePromptStudioBeta");
    assert.equal((await readServerFn(anonymous)).result, false);
    const publicPage = await worker.request("/");
    assert.equal(publicPage.status, 200);
    assert.doesNotMatch(await publicPage.text(), LAUNCHER);

    const account = await signUp(worker, "New Prompt Studio user");
    const balance = await worker.serverFn("getBalanceSummary", {
      cookie: account.jar.header,
    });
    assert.deepEqual((await readServerFn(balance)).result, {
      balance: 0,
      creditExempt: false,
      signedIn: true,
    });
    const access = await worker.serverFn("canUsePromptStudioBeta", {
      cookie: account.jar.header,
    });
    assert.equal((await readServerFn(access)).result, true);
    const signedInPage = await worker.request("/", {
      cookie: account.jar.header,
    });
    assert.equal(signedInPage.status, 200);
    assert.match(await signedInPage.text(), LAUNCHER);

    const logout = await worker.request("/api/auth/sign-out", {
      body: {},
      cookie: account.jar.header,
    });
    assert.equal(logout.status, 200);
    const revoked = await worker.serverFn("canUsePromptStudioBeta", {
      cookie: account.jar.header,
    });
    assert.equal((await readServerFn(revoked)).result, false);
    const revokedPage = await worker.request("/", {
      cookie: account.jar.header,
    });
    assert.equal(revokedPage.status, 200);
    assert.doesNotMatch(await revokedPage.text(), LAUNCHER);
  } finally {
    await worker.dispose();
  }
});
