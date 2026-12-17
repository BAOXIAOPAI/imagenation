import {
  createFileRoute,
  useNavigate,
  useRouter,
} from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { getSignupConfig } from "@/lib/auth.functions";
import { authClient } from "@/lib/auth-client";
import {
  ZENSHI_ACCESS_DENIED_MESSAGE,
  ZENSHI_PREMIUM_REQUIRED_CODE,
  ZENSHI_PREMIUM_REVOKED_MESSAGE,
} from "@/lib/zenshi-oauth-constants";

type Mode = "sign-in" | "sign-up";

const BS_DEMO_EMAIL = "review@imagenation.us.ci";
const BS_DEMO_PASSWORD = "SUDA_BS";

type TurnstileApi = {
  render: (
    element: HTMLElement,
    options: {
      action: string;
      callback: (token: string) => void;
      "error-callback": () => void;
      sitekey: string;
      "expired-callback": () => void;
    }
  ) => string;
  remove: (widgetId: string) => void;
  reset: (widgetId?: string) => void;
};

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

export const Route = createFileRoute("/auth/")({
  component: AuthPage,
  head: () => ({
    meta: [{ title: "登录与注册 · Imagenation" }],
  }),
  loader: () => getSignupConfig(),
});

/**
 * One page, two modes.
 *
 * The tempting alternative is to ask for the email first and then decide which
 * form to show. That needs an endpoint answering "does this account exist",
 * which is an oracle anybody can query against any address. A switch costs one
 * click and leaks nothing.
 *
 * Visitors from the admin area start in sign-in mode.
 *
 * The switch is a toggle group rather than tabs, because the form below is one
 * shared form, not two panels. Switching keeps whatever is already typed.
 */
function authErrorMessage(
  error: { code?: string; status: number },
  mode: Mode
) {
  const messages: Record<string, string> = {
    INVALID_EMAIL: "请输入有效的邮箱地址。",
    INVALID_EMAIL_OR_PASSWORD: "邮箱或密码不正确。",
    INVITATION_INVALID: "邀请码无效、已过期或已使用。",
    INVITATION_REQUIRED: "注册需要邀请码，请向已注册用户获取。",
    MISSING_RESPONSE: "请先完成安全验证。",
    PASSWORD_TOO_LONG: "密码过长，请缩短后重试。",
    PASSWORD_TOO_SHORT: "密码至少需要 8 位。",
    UNKNOWN_ERROR: "安全验证暂时不可用，请稍后重试。",
    USER_ALREADY_EXISTS: "该邮箱已注册，请直接登录。",
    USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL: "该邮箱已注册，请直接登录。",
    VERIFICATION_FAILED: "安全验证未通过，请重试。",
  };
  if (error.status === 429) {
    return "操作过于频繁，请稍后再试。";
  }
  const fallback =
    mode === "sign-up"
      ? "注册失败，请检查填写内容或稍后重试。"
      : "登录失败，请检查邮箱和密码。";
  return messages[error.code ?? ""] ?? fallback;
}

function oauthErrorMessage(code?: string) {
  if (!code) {
    return "";
  }
  if (code === "access_denied") {
    return ZENSHI_ACCESS_DENIED_MESSAGE;
  }
  if (code === ZENSHI_PREMIUM_REQUIRED_CODE) {
    return ZENSHI_PREMIUM_REVOKED_MESSAGE;
  }
  if (code === "USER_BANNED") {
    return "此账号已被封禁，请联系站长。";
  }
  return "Zenshi 登录未完成，请重试。";
}

function InvitationField({
  mode,
  requireInvitation,
}: {
  mode: Mode;
  requireInvitation: boolean;
}) {
  return (
    <Field>
      <FieldLabel htmlFor="auth-invitation-code">
        邀请码 · {requireInvitation ? "必填" : "选填"}
      </FieldLabel>
      {requireInvitation ? null : (
        <FieldDescription>
          选填（填写有效邀请码双方各得 100 积分）
        </FieldDescription>
      )}
      <Input
        autoCapitalize="characters"
        autoComplete="off"
        autoCorrect="off"
        id="auth-invitation-code"
        maxLength={64}
        name="invitationCode"
        placeholder="输入收到的一次性邀请码"
        required={mode === "sign-up" && requireInvitation}
        spellCheck={false}
      />
    </Field>
  );
}

function DemoAccountHint({
  onUseDemo,
  visible,
}: {
  onUseDemo: () => void;
  visible: boolean;
}) {
  if (!visible) {
    return null;
  }
  return (
    <p className="mt-3 text-center text-muted-foreground text-xs">
      <button
        className="underline underline-offset-4 transition-colors hover:text-foreground"
        onClick={onUseDemo}
        type="button"
      >
        BS 课程可使用指定账号体验
      </button>
    </p>
  );
}

function ZenshiLoginCard({
  disabled,
  loading,
  onLogin,
  visible,
}: {
  disabled: boolean;
  loading: boolean;
  onLogin: () => void;
  visible: boolean;
}) {
  if (!visible) {
    return null;
  }
  return (
    <section className="mt-6 rounded-3xl border border-border/80 bg-muted/25 p-5">
      <Button
        className="min-h-11 w-full rounded-full"
        disabled={disabled}
        onClick={onLogin}
        type="button"
        variant="outline"
      >
        {loading ? <Spinner data-icon="inline-start" /> : null}
        使用 Zenshi 登录
      </Button>
      <p className="mt-2.5 text-center text-muted-foreground text-xs leading-5">
        仅限 Zenshi 高级用户 · 与本站邮箱账号相互独立
      </p>
    </section>
  );
}

function AuthPage() {
  const { requireInvitation, turnstileSiteKey, zenshiOAuthEnabled } =
    Route.useLoaderData();
  const { error: oauthErrorParam, next } = Route.useSearch();
  const navigate = useNavigate();
  const router = useRouter();
  const [mode, setMode] = useState<Mode>(
    next === "/admin" ? "sign-in" : "sign-up"
  );
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState(() => oauthErrorMessage(oauthErrorParam));
  const [oauthSubmitting, setOauthSubmitting] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [turnstileToken, setTurnstileToken] = useState("");
  const turnstileWidget = useRef<HTMLDivElement>(null);
  const turnstileId = useRef<string | undefined>(undefined);

  useEffect(() => {
    if (mode !== "sign-up" || !turnstileSiteKey || !turnstileWidget.current) {
      return;
    }
    const render = () => {
      if (
        !(window.turnstile && turnstileWidget.current) ||
        turnstileId.current
      ) {
        return;
      }
      turnstileId.current = window.turnstile.render(turnstileWidget.current, {
        action: "signup",
        callback: (token) => {
          setTurnstileToken(token);
        },
        "error-callback": () => {
          setTurnstileToken("");
          setError("安全验证未通过，请重试。");
        },
        "expired-callback": () => setTurnstileToken(""),
        sitekey: turnstileSiteKey,
      });
    };
    render();
    const scriptSelector = 'script[data-imagenation-turnstile="true"]';
    const existingScript =
      document.querySelector<HTMLScriptElement>(scriptSelector);
    const script = existingScript ?? document.createElement("script");
    const createdScript = !existingScript;
    if (createdScript) {
      script.dataset.imagenationTurnstile = "true";
      script.src =
        "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
      script.async = true;
      script.defer = true;
    }
    script.addEventListener("load", render);
    if (window.turnstile) {
      render();
    }
    if (createdScript) {
      document.head.appendChild(script);
    }
    return () => {
      script?.removeEventListener("load", render);
      turnstileId.current = undefined;
    };
  }, [mode, turnstileSiteKey]);

  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: Keep auth mode validation and safe captcha reset in one submit boundary.
  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setSubmitting(true);

    const form = new FormData(event.currentTarget);
    const invitationCode = String(form.get("invitationCode") ?? "").trim();

    const isSignup = mode === "sign-up";
    try {
      if (isSignup && !turnstileSiteKey) {
        throw new Error("注册安全验证尚未配置，请稍后再试。");
      }
      if (isSignup && !turnstileToken) {
        throw new Error("请先完成安全验证。");
      }
      if (isSignup && requireInvitation && !invitationCode) {
        throw new Error("注册需要邀请码，请向已注册用户获取。");
      }
      const result = isSignup
        ? await authClient.signUp.email(
            {
              email,
              name: String(form.get("name") ?? ""),
              password,
            },
            {
              headers: {
                "x-captcha-response": turnstileToken,
                ...(invitationCode
                  ? { "x-invitation-code": invitationCode }
                  : {}),
              },
            }
          )
        : await authClient.signIn.email({ email, password });

      if (result.error) {
        throw new Error(authErrorMessage(result.error, mode));
      }

      if (
        result.data &&
        "twoFactorRedirect" in result.data &&
        result.data.twoFactorRedirect === true
      ) {
        await navigate({
          replace: true,
          search: { next },
          to: "/auth/two-factor",
        });
        return;
      }

      // The header balance and the signup grant both come from the root
      // loader, so it has to run again before the app is shown.
      await router.invalidate();
      await navigate({ to: isSignup ? "/" : (next ?? "/") });
    } catch (caught) {
      if (isSignup) {
        setTurnstileToken("");
        window.turnstile?.reset(turnstileId.current);
      }
      setError(
        caught instanceof Error
          ? caught.message
          : "操作失败，请检查填写内容后重试。"
      );
    } finally {
      setSubmitting(false);
    }
  }

  useEffect(() => {
    setError(oauthErrorMessage(oauthErrorParam));
  }, [oauthErrorParam]);

  async function startZenshiLogin() {
    setError("");
    setOauthSubmitting(true);
    try {
      const result = await authClient.signIn.oauth2({
        callbackURL: "/",
        errorCallbackURL: "/auth",
        providerId: "zenshi",
      });
      if (result.error) {
        throw new Error("Zenshi 登录暂时不可用，请稍后重试。");
      }
    } catch (caught) {
      setError(
        caught instanceof Error
          ? caught.message
          : "Zenshi 登录暂时不可用，请稍后重试。"
      );
      setOauthSubmitting(false);
    }
  }

  const signupNote = requireInvitation
    ? "当前开启邀请制注册，请填写有效邀请码并完成人机验证。使用用户邀请码成功注册后，你和邀请人各得 100 积分。"
    : "邮箱注册现已开放，完成人机验证即可创建账号。邀请码选填，使用有效的用户邀请码注册，双方各得 100 积分。";
  let turnstileContent: React.ReactNode = null;
  if (mode === "sign-up") {
    if (turnstileSiteKey) {
      turnstileContent = <div className="min-h-[65px]" ref={turnstileWidget} />;
    } else {
      turnstileContent = (
        <FieldDescription>
          注册安全验证尚未配置，暂时无法注册；已有账号仍可登录。
        </FieldDescription>
      );
    }
  }
  return (
    <main className="mx-auto max-w-md px-5 pt-16 pb-24 sm:px-8">
      <h1 className="font-heading font-medium text-4xl tracking-[-0.05em]">
        {mode === "sign-up" ? "创建账号" : "欢迎回来"}
      </h1>
      <p className="mt-3 text-muted-foreground text-sm leading-6">
        {mode === "sign-up"
          ? signupNote
          : "登录后继续创作，查看你的图片和积分。"}
      </p>

      <ZenshiLoginCard
        disabled={oauthSubmitting || submitting}
        loading={oauthSubmitting}
        onLogin={startZenshiLogin}
        visible={zenshiOAuthEnabled && next !== "/admin"}
      />

      <ToggleGroup
        aria-label="登录或注册"
        className="mt-8 grid w-full grid-cols-2 rounded-full border border-border/70 bg-muted/40 p-1"
        onValueChange={(value: string[]) => {
          const [nextMode] = value;

          // An empty group means the active item was clicked again. The mode
          // has to stay on something, so that click is ignored.
          if (nextMode === "sign-in" || nextMode === "sign-up") {
            setMode(nextMode);
            setError("");
            setTurnstileToken("");
          }
        }}
        spacing={1}
        value={[mode]}
      >
        <ToggleGroupItem
          className="min-h-10 rounded-full text-muted-foreground aria-pressed:bg-foreground aria-pressed:text-background"
          value="sign-up"
        >
          注册账号
        </ToggleGroupItem>
        <ToggleGroupItem
          className="min-h-10 rounded-full text-muted-foreground aria-pressed:bg-foreground aria-pressed:text-background"
          value="sign-in"
        >
          登录
        </ToggleGroupItem>
      </ToggleGroup>

      <DemoAccountHint
        onUseDemo={() => {
          setMode("sign-in");
          setEmail(BS_DEMO_EMAIL);
          setPassword(BS_DEMO_PASSWORD);
          setError("");
          setTurnstileToken("");
        }}
        visible={mode === "sign-up" && next !== "/admin"}
      />

      <form className="mt-8" method="post" onSubmit={submit}>
        <FieldGroup>
          {/* Stays mounted in both modes: a transition needs two states to
              interpolate between. The -mb-6 cancels FieldGroup's gap-6, which
              a zero-height child would otherwise still claim; the pb-6 inside
              re-creates it so the gap collapses with the field. */}
          <div
            className="-mb-6 disclosure"
            data-open={mode === "sign-up"}
            inert={mode !== "sign-up"}
          >
            <div>
              <div className="pb-6">
                <Field>
                  <FieldLabel htmlFor="auth-name">昵称</FieldLabel>
                  <Input
                    autoComplete="name"
                    id="auth-name"
                    name="name"
                    // `inert` hides the field but does not exempt it from
                    // constraint validation, so an unconditional `required`
                    // would block the sign-in form from ever submitting.
                    required={mode === "sign-up"}
                  />
                </Field>
              </div>
            </div>
          </div>
          <div
            className="-mb-6 disclosure"
            data-open={mode === "sign-up"}
            inert={mode !== "sign-up"}
          >
            <div>
              <div className="pb-6">
                <InvitationField
                  mode={mode}
                  requireInvitation={requireInvitation}
                />
              </div>
            </div>
          </div>
          <Field>
            <FieldLabel htmlFor="auth-email">邮箱地址</FieldLabel>
            <Input
              autoComplete="email"
              id="auth-email"
              name="email"
              onChange={(event) => setEmail(event.target.value)}
              required
              type="email"
              value={email}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor="auth-password">密码</FieldLabel>
            <Input
              autoComplete={
                mode === "sign-up" ? "new-password" : "current-password"
              }
              id="auth-password"
              minLength={mode === "sign-up" ? 8 : undefined}
              name="password"
              onChange={(event) => setPassword(event.target.value)}
              required
              type="password"
              value={password}
            />
            {mode === "sign-up" ? (
              <FieldDescription>密码至少 8 位。</FieldDescription>
            ) : null}
          </Field>

          <FieldError>{error}</FieldError>

          {turnstileContent}

          <Button
            className="min-h-11 rounded-full"
            disabled={
              submitting ||
              (mode === "sign-up" && !(turnstileSiteKey && turnstileToken))
            }
            type="submit"
          >
            {submitting ? <Spinner data-icon="inline-start" /> : null}
            {mode === "sign-up" ? "注册账号" : "登录"}
          </Button>
        </FieldGroup>
      </form>
    </main>
  );
}
