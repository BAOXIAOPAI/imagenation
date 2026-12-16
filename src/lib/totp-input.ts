const CODE_SPACING = /\s/g;
const SIX_DIGITS = /^[0-9]{6}$/;

export function normalizeTotpInput(input: string) {
  return input.replace(CODE_SPACING, "");
}

export function isTotpCode(code: string) {
  return SIX_DIGITS.test(code);
}

export function twoFactorErrorMessage(error: {
  code?: string;
  status: number;
}) {
  switch (error.code) {
    case "MFA_REQUIRED":
      return "请先退出并重新登录，完成二次验证后再管理验证器。";
    case "INVALID_PASSWORD":
      return "当前登录密码不正确。此处需要 Imagenation 登录密码，不能填写 6 位动态验证码。";
    case "INVALID_CODE":
      return "验证码不匹配。请确认验证器使用的是本次绑定的密钥，等新验证码出现后再试。";
    case "INVALID_BACKUP_CODE":
      return "备用码不正确或已使用。";
    case "TOTP_NOT_ENABLED":
      return "找不到当前绑定。请回到账号页重新生成绑定信息。";
    case "INVALID_TWO_FACTOR_COOKIE":
    case "TOO_MANY_ATTEMPTS_REQUEST_NEW_CODE":
      return "本次验证已失效，请重新登录后再试。";
    case "ACCOUNT_TEMPORARILY_LOCKED":
      return "验证码错误次数过多，请等待 15 分钟后再试。";
    default:
      if (error.status === 429) {
        return "尝试过于频繁，请一分钟后再试。";
      }
      if (error.status === 401) {
        return "登录会话已过期，请重新登录后再试。";
      }
      return "暂时无法验证，请稍后重试。";
  }
}
