import { TanStackDevtools } from "@tanstack/react-devtools";
import {
  createRootRoute,
  HeadContent,
  Outlet,
  Scripts,
} from "@tanstack/react-router";
import { TanStackRouterDevtoolsPanel } from "@tanstack/react-router-devtools";

import { SiteFooter } from "@/components/site-footer";
import { SiteHeader } from "@/components/site-header";
import { Button } from "@/components/ui/button";
import { getBalanceSummary } from "@/lib/credits.functions";

import appCss from "../styles.css?url";

export const Route = createRootRoute({
  component: RootComponent,
  errorComponent: ({ error, reset }) => (
    <main className="mx-auto max-w-xl px-5 pt-20 pb-32 sm:px-8">
      <p className="text-destructive text-sm">加载失败</p>
      <h1 className="mt-3 font-heading font-medium text-4xl tracking-[-0.05em]">
        页面暂时无法打开
      </h1>
      <p className="mt-4 text-muted-foreground text-sm leading-6">
        {error instanceof Error ? error.message : "请检查网络连接后重试。"}
      </p>
      <Button className="mt-6 rounded-full" onClick={reset} type="button">
        重试
      </Button>
    </main>
  ),
  head: () => ({
    links: [
      {
        href: appCss,
        rel: "stylesheet",
      },
    ],
    meta: [
      {
        charSet: "utf-8",
      },
      {
        content: "width=device-width, initial-scale=1",
        name: "viewport",
      },
      {
        title: "Imagenation · AI 生图工作台",
      },
      {
        content: "选择风格，输入提示词，按积分生成图片。",
        name: "description",
      },
    ],
  }),
  // The header shows the balance across all pages.
  loader: () =>
    getBalanceSummary().catch(() => ({
      balance: 0,
      creditExempt: false,
      signedIn: false as const,
    })),
  notFoundComponent: () => (
    <main className="mx-auto max-w-xl px-5 pt-20 pb-32 sm:px-8">
      <p className="text-muted-foreground text-sm">404</p>
      <h1 className="mt-3 font-heading font-medium text-5xl tracking-[-0.06em]">
        找不到这个页面
      </h1>
      <p className="mt-4 text-muted-foreground">链接可能已过期或页面已移动。</p>
    </main>
  ),
  pendingComponent: () => (
    <main className="mx-auto max-w-xl px-5 pt-20 pb-32 sm:px-8">
      <p className="text-muted-foreground text-sm">加载中</p>
      <h1 className="mt-3 font-heading font-medium text-4xl tracking-[-0.05em]">
        正在加载页面
      </h1>
    </main>
  ),
  shellComponent: RootDocument,
});

function RootComponent() {
  const { balance, signedIn } = Route.useLoaderData();

  return (
    <>
      <SiteHeader balance={balance} signedIn={signedIn} />
      <div id="main-content">
        <Outlet />
      </div>
      <SiteFooter />
    </>
  );
}

function RootDocument({ children }: { children: React.ReactNode }) {
  return (
    <html lang="zh-CN">
      <head>
        <HeadContent />
      </head>
      <body>
        <a
          className="sr-only focus:not-sr-only focus:fixed focus:top-4 focus:left-4 focus:z-50 focus:rounded-full focus:bg-background focus:px-4 focus:py-2 focus:text-sm focus:shadow-lg"
          href="#main-content"
        >
          跳到正文
        </a>
        {children}
        {import.meta.env.DEV ? (
          <TanStackDevtools
            config={{
              position: "bottom-right",
            }}
            plugins={[
              {
                name: "Tanstack Router",
                render: <TanStackRouterDevtoolsPanel />,
              },
            ]}
          />
        ) : null}
        <Scripts />
      </body>
    </html>
  );
}
