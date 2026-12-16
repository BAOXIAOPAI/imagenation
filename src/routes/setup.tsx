import { createFileRoute, Link } from "@tanstack/react-router";
import { type FormEvent, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Field,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { getSetupStatus, runSetup } from "@/lib/setup.functions";

export const Route = createFileRoute("/setup")({
  component: SetupPage,
  loader: () => getSetupStatus(),
});

function SetupPage() {
  const { complete } = Route.useLoaderData();
  const [done, setDone] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setSubmitting(true);
    const form = new FormData(event.currentTarget);
    try {
      await runSetup({
        data: {
          email: String(form.get("email") ?? ""),
          name: String(form.get("name") ?? ""),
          password: String(form.get("password") ?? ""),
          token: String(form.get("token") ?? ""),
        },
      });
      setDone(true);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "初始化失败，请重试。");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <main className="mx-auto max-w-lg px-5 pt-16 pb-32 sm:px-8">
      <p className="text-muted-foreground text-sm">网站初始化</p>
      <h1 className="mt-3 font-heading font-medium text-4xl tracking-[-0.05em]">
        {complete || done ? "Imagenation 已就绪" : "创建管理员账号"}
      </h1>
      {complete || done ? (
        <Link
          className="mt-8 inline-flex text-sm underline-offset-4 hover:underline"
          to="/auth"
        >
          登录账号
        </Link>
      ) : (
        <form className="mt-8" method="post" onSubmit={submit}>
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="setup-name">姓名</FieldLabel>
              <Input id="setup-name" minLength={2} name="name" required />
            </Field>
            <Field>
              <FieldLabel htmlFor="setup-email">邮箱</FieldLabel>
              <Input id="setup-email" name="email" required type="email" />
            </Field>
            <Field>
              <FieldLabel htmlFor="setup-password">密码</FieldLabel>
              <Input
                autoComplete="new-password"
                id="setup-password"
                minLength={8}
                name="password"
                required
                type="password"
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="setup-token">初始化令牌</FieldLabel>
              <Input
                autoComplete="off"
                id="setup-token"
                minLength={16}
                name="token"
                required
                type="password"
              />
            </Field>
            <FieldError>{error}</FieldError>
            <Button
              className="rounded-full"
              disabled={submitting}
              type="submit"
            >
              {submitting ? <Spinner data-icon="inline-start" /> : null}
              完成初始化
            </Button>
          </FieldGroup>
        </form>
      )}
    </main>
  );
}
