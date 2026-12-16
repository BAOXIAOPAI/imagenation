import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

const [databaseId, accountId] = process.argv.slice(2);
if (!(databaseId && accountId)) {
  throw new Error(
    "用法：npm run configure:staging -- <D1 数据库 ID> <Cloudflare 账号 ID>"
  );
}
const source = JSON.parse(await readFile("wrangler.jsonc", "utf8"));
let previous;
try {
  previous = JSON.parse(await readFile(".wrangler/staging.json", "utf8"));
} catch (error) {
  if (error.code !== "ENOENT") {
    throw error;
  }
}
const sameResources =
  previous?.account_id === accountId &&
  previous?.d1_databases?.[0]?.database_id === databaseId;
const previousSiteKey = sameResources
  ? previous.vars?.TURNSTILE_SITE_KEY
  : undefined;
const turnstileSiteKey = process.env.TURNSTILE_SITE_KEY ?? previousSiteKey;
const customDomain = "imagenation.us.ci";
const previousRoutes =
  sameResources && Array.isArray(previous.routes) ? previous.routes : [];
const configuration = {
  ...source,
  account_id: accountId,
  compatibility_flags: [
    ...new Set([...source.compatibility_flags, "global_fetch_strictly_public"]),
  ],
  d1_databases: [
    {
      binding: "DB",
      database_id: databaseId,
      database_name: "imagenation-mcp-test-db",
      migrations_dir: resolve("drizzle"),
    },
  ],
  durable_objects: {
    bindings: [{ class_name: "Scheduler", name: "SCHEDULER" }],
  },
  main: resolve("src/server-live.ts"),
  migrations: [{ new_sqlite_classes: ["Scheduler"], tag: "v1" }],
  name: "imagenation-mcp-test",
  preview_urls: false,
  r2_buckets: [
    { binding: "BUCKET", bucket_name: "imagenation-mcp-test-images" },
  ],
  ratelimits: source.ratelimits.map((binding) => ({
    ...binding,
    namespace_id: String(Number(binding.namespace_id) + 36_000),
  })),
  routes: [
    ...previousRoutes.filter(
      (route) =>
        (typeof route === "string" ? route : route.pattern) !== customDomain
    ),
    { custom_domain: true, pattern: customDomain },
  ],
  vars: {
    ...source.vars,
    IMAGE_STORAGE_LIMIT_BYTES: String(512 * 1024 * 1024),
    RUN_MODE: "live",
    ...(turnstileSiteKey ? { TURNSTILE_SITE_KEY: turnstileSiteKey } : {}),
  },
  // Keep the fallback during migration, and retain its later explicit closure.
  workers_dev: !(sameResources && previous.workers_dev === false),
};
await mkdir(".wrangler", { recursive: true });
await writeFile(
  ".wrangler/staging.json",
  `${JSON.stringify(configuration, null, 2)}\n`
);
