import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execute = promisify(execFile);
const script = fileURLToPath(new URL("configure-staging.mjs", import.meta.url));
const customDomain = { custom_domain: true, pattern: "imagenation.us.ci" };
const accountId = "synthetic-account";
const databaseId = "synthetic-database";
const temporaryDirectories = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { force: true, recursive: true }))
  );
});

async function fixture(previous) {
  const directory = await mkdtemp(join(tmpdir(), "imagenation-configure-"));
  temporaryDirectories.push(directory);
  await writeFile(
    join(directory, "wrangler.jsonc"),
    JSON.stringify({
      compatibility_flags: ["nodejs_compat"],
      ratelimits: [{ name: "AUTH_LIMITER", namespace_id: "2002" }],
      vars: { RUN_MODE: "mock" },
    })
  );
  if (previous) {
    await mkdir(join(directory, ".wrangler"));
    await writeFile(
      join(directory, ".wrangler/staging.json"),
      JSON.stringify(previous)
    );
  }
  return async () => {
    const environment = Object.fromEntries(
      Object.entries(process.env).filter(
        ([name]) => name !== "TURNSTILE_SITE_KEY"
      )
    );
    await execute(process.execPath, [script, databaseId, accountId], {
      cwd: directory,
      env: environment,
    });
    return JSON.parse(
      await readFile(join(directory, ".wrangler/staging.json"), "utf8")
    );
  };
}

function previousConfiguration(overrides = {}) {
  return {
    account_id: accountId,
    d1_databases: [{ database_id: databaseId }],
    routes: [],
    vars: { TURNSTILE_SITE_KEY: "synthetic-public-site-key" },
    workers_dev: true,
    ...overrides,
  };
}

test("declares the custom domain while retaining the migration fallback", async () => {
  const configure = await fixture();
  const configuration = await configure();
  assert.equal(configuration.name, "imagenation-mcp-test");
  assert.deepEqual(configuration.routes, [customDomain]);
  assert.equal(configuration.workers_dev, true);
  assert.equal(configuration.preview_urls, false);
  assert.equal(Object.hasOwn(configuration.vars, "BETTER_AUTH_URL"), false);
});

test("preserves same-resource routes and persists one canonical custom domain", async () => {
  const retainedRoute = {
    pattern: "other.example.test/*",
    zone_name: "example.test",
  };
  const configure = await fixture(
    previousConfiguration({
      routes: [
        retainedRoute,
        "legacy.example.test/*",
        customDomain,
        customDomain,
      ],
    })
  );
  const configuration = await configure();
  assert.deepEqual(configuration.routes, [
    retainedRoute,
    "legacy.example.test/*",
    customDomain,
  ]);
  assert.equal(
    configuration.vars.TURNSTILE_SITE_KEY,
    "synthetic-public-site-key"
  );
  assert.deepEqual((await configure()).routes, configuration.routes);
});

test("does not reopen workers.dev after its explicit closure", async () => {
  const configure = await fixture(
    previousConfiguration({ preview_urls: true, workers_dev: false })
  );
  assert.equal((await configure()).workers_dev, false);
  const regenerated = await configure();
  assert.equal(regenerated.workers_dev, false);
  assert.equal(regenerated.preview_urls, false);
  assert.deepEqual(regenerated.routes, [customDomain]);
});

for (const mismatch of [
  { account_id: "another-account" },
  { d1_databases: [{ database_id: "another-database" }] },
]) {
  test(`does not inherit settings from mismatched ${Object.keys(mismatch)[0]}`, async () => {
    const configure = await fixture(
      previousConfiguration({
        routes: [{ custom_domain: true, pattern: "unrelated.example.test" }],
        workers_dev: false,
        ...mismatch,
      })
    );
    const configuration = await configure();
    assert.deepEqual(configuration.routes, [customDomain]);
    assert.equal(
      Object.hasOwn(configuration.vars, "TURNSTILE_SITE_KEY"),
      false
    );
    assert.equal(configuration.workers_dev, true);
  });
}
