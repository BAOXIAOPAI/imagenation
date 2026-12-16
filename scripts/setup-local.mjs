import { randomBytes } from "node:crypto";
import { chmod, readFile, rename, writeFile } from "node:fs/promises";

try {
  const template = await readFile(".dev.vars.example", "utf8");
  const localVars = template.replace(
    /^ADMIN_SETUP_TOKEN=.*$/m,
    `ADMIN_SETUP_TOKEN=${randomBytes(32).toString("base64url")}`
  );
  await writeFile(".dev.vars", localVars, { flag: "wx", mode: 0o600 });
  await chmod(".dev.vars", 0o600);
  console.log("已创建本地 Mock 配置 .dev.vars，并生成随机初始化令牌。");
} catch (error) {
  if (error.code !== "EEXIST") {
    throw error;
  }
  const existing = await readFile(".dev.vars", "utf8");
  const legacyDefault = "ADMIN_SETUP_TOKEN=local-imagenation-setup-token";
  if (existing.includes(legacyDefault)) {
    const replacement = `ADMIN_SETUP_TOKEN=${randomBytes(32).toString("base64url")}`;
    const temporary = `.dev.vars.${process.pid}.tmp`;
    await writeFile(temporary, existing.replace(legacyDefault, replacement), {
      flag: "wx",
      mode: 0o600,
    });
    await rename(temporary, ".dev.vars");
    await chmod(".dev.vars", 0o600);
    console.log("已替换本地旧版初始化令牌。");
  } else {
    console.log("沿用现有 .dev.vars。");
  }
}
