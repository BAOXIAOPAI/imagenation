import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";

import { getSetupStatus } from "@/lib/setup.functions";

export const Route = createFileRoute("/auth")({
  beforeLoad: async () => {
    const { complete } = await getSetupStatus();
    if (!complete) {
      throw redirect({ to: "/setup" });
    }
  },
  component: Outlet,
  validateSearch: (search): { error?: string; next?: "/admin" } => {
    const error =
      typeof search.error === "string" && search.error.trim().length > 0
        ? search.error.trim().slice(0, 80)
        : undefined;
    return {
      ...(error ? { error } : {}),
      ...(search.next === "/admin" ? { next: "/admin" } : {}),
    };
  },
});
