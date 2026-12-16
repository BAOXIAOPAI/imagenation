import {
  createFileRoute,
  Link,
  Outlet,
  redirect,
} from "@tanstack/react-router";
import {
  Coins,
  Images,
  LayoutDashboard,
  Megaphone,
  Radio,
  Receipt,
  Settings,
  Settings2,
  Ticket,
  Users,
} from "lucide-react";

import { ensureAdmin, getSession } from "@/lib/auth.functions";
import { getSetupStatus } from "@/lib/setup.functions";

const adminNavItems = [
  // Overview matches exactly. Without it, "/admin" counts as active on every
  // page below it and the whole nav reads as selected.
  { exact: true, icon: LayoutDashboard, label: "运营总览", to: "/admin" },
  { exact: false, icon: Users, label: "用户管理", to: "/admin/accounts" },
  {
    exact: false,
    icon: Receipt,
    label: "套餐与卡密",
    to: "/admin/purchases",
  },
  { exact: false, icon: Images, label: "生图任务", to: "/admin/tasks" },
  { exact: false, icon: Settings2, label: "模型管理", to: "/admin/models" },
  { exact: false, icon: Radio, label: "MCP 渠道", to: "/admin/channels" },
  { exact: false, icon: Coins, label: "积分流水", to: "/admin/ledger" },
  { exact: false, icon: Ticket, label: "内测邀请码", to: "/admin/invitations" },
  {
    exact: false,
    icon: Megaphone,
    label: "站点公告",
    to: "/admin/announcements",
  },
  { exact: false, icon: Settings, label: "站点设置", to: "/admin/settings" },
] as const;

export const Route = createFileRoute("/admin")({
  beforeLoad: async () => {
    const { complete } = await getSetupStatus();

    if (!complete) {
      throw redirect({ to: "/setup" });
    }

    try {
      return { session: await ensureAdmin() };
    } catch {
      if (await getSession()) {
        // biome-ignore lint/style/useErrorCause: TanStack redirect is the intended control flow.
        throw redirect({ to: "/account" });
      }
      // biome-ignore lint/style/useErrorCause: TanStack redirect is the intended control flow.
      throw redirect({ search: { next: "/admin" }, to: "/auth" });
    }
  },
  component: AdminLayout,
});

function AdminLayout() {
  return (
    <main className="mx-auto flex max-w-7xl flex-col gap-10 px-5 pt-10 pb-20 sm:px-8 lg:flex-row">
      <aside className="lg:w-56 lg:shrink-0">
        <p className="text-muted-foreground text-sm">运营管理</p>
        <h1 className="mt-2 font-heading font-medium text-3xl tracking-[-0.05em]">
          管理后台
        </h1>
        <nav
          aria-label="管理后台导航"
          className="mt-5 grid grid-cols-2 gap-1 sm:grid-cols-3 lg:mt-7 lg:grid-cols-1"
        >
          {adminNavItems.map(({ exact, icon: Icon, label, to }) => (
            <Link
              activeOptions={{ exact, includeSearch: false }}
              className="inline-flex min-h-11 items-center gap-3 rounded-xl px-3 text-muted-foreground text-sm transition-colors hover:bg-muted hover:text-foreground [&.active]:bg-muted [&.active]:text-foreground"
              key={to}
              to={to}
            >
              <Icon aria-hidden="true" className="size-4" />
              {label}
            </Link>
          ))}
        </nav>
      </aside>
      <div className="min-w-0 flex-1">
        <Outlet />
      </div>
    </main>
  );
}
