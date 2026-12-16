// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { createElement, useState } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { HomeNotices } from "@/components/home-notices";
import { HomeTools } from "@/components/home-tools";

const { loadAccount, invalidate } = vi.hoisted(() => ({
  invalidate: vi.fn(),
  loadAccount: vi.fn(),
}));
vi.mock("@tanstack/react-router", () => ({
  Link: ({ to, children }: { to: string; children: React.ReactNode }) =>
    createElement("a", { href: to }, children),
  useRouter: () => ({ invalidate }),
}));
vi.mock("@/lib/mcp-access.functions", () => ({ loadAccountMcp: loadAccount }));
vi.mock("@/lib/credits.functions", () => ({ claimDailyCheckIn: vi.fn() }));
vi.mock("@/lib/generation-availability.functions", () => ({
  checkGenerationAvailability: vi.fn(),
}));
vi.mock("@/components/account-mcp", () => ({
  AccountMcpPanel: ({
    account,
    onRefresh,
  }: {
    account: { url: string };
    onRefresh: () => Promise<void>;
  }) =>
    createElement(
      "button",
      { onClick: onRefresh, type: "button" },
      account.url
    ),
}));

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
  localStorage.clear();
});

function NoticesHarness() {
  const [open, setOpen] = useState(false);
  return createElement(
    "div",
    null,
    createElement(HomeTools, {
      hasAnnouncement: true,
      onAnnouncementOpen: () => setOpen(true),
      signedIn: false,
    }),
    createElement(HomeNotices, {
      announcement: {
        body: "已发布全文",
        revision: "revision-one",
        title: "已发布公告",
      },
      announcementOpen: open,
      dailyCheckIn: { claimed: false, reward: 10 },
      onAnnouncementOpenChange: setOpen,
      onSample: vi.fn(),
      signedIn: false,
    })
  );
}

it("automatically opens a new announcement once and top button always reopens the full text", async () => {
  render(createElement(NoticesHarness));
  expect(await screen.findByRole("dialog")).toBeDefined();
  expect(screen.getByText("已发布全文")).toBeDefined();
  fireEvent.click(screen.getByRole("button", { name: "知道了" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  fireEvent.click(screen.getByRole("button", { name: "公告" }));
  expect(await screen.findByRole("dialog")).toBeDefined();
  cleanup();
  render(createElement(NoticesHarness));
  expect(screen.queryByRole("dialog")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "公告" }));
  expect(await screen.findByRole("dialog")).toBeDefined();
});

it("omits the announcement action when unpublished and shows anonymous MCP guidance without an account read", async () => {
  render(
    createElement(HomeTools, {
      hasAnnouncement: false,
      onAnnouncementOpen: vi.fn(),
      signedIn: false,
    })
  );
  expect(screen.queryByRole("button", { name: "公告" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "MCP 接入" }));
  expect(
    await screen.findByRole("link", { name: "登录后管理 MCP 接入" })
  ).toBeDefined();
  expect(loadAccount).not.toHaveBeenCalled();
  expect(screen.getByRole("dialog").textContent).toContain("每日最多 50 张");
  expect(screen.getByRole("dialog").textContent).toContain("生图仍正常扣积分");
  expect(screen.getByRole("dialog").textContent).not.toContain("100");
});

it("loads the shared MCP panel on demand, refreshes metadata, and discards it on close", async () => {
  loadAccount.mockResolvedValue({ url: "owner-url" });
  render(
    createElement(HomeTools, {
      hasAnnouncement: false,
      onAnnouncementOpen: vi.fn(),
      signedIn: true,
    })
  );
  expect(loadAccount).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "MCP 接入" }));
  fireEvent.click(await screen.findByRole("button", { name: "owner-url" }));
  await waitFor(() => expect(loadAccount).toHaveBeenCalledTimes(2));
  fireEvent.click(screen.getByRole("button", { name: "关闭" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  fireEvent.click(screen.getByRole("button", { name: "MCP 接入" }));
  await screen.findByRole("button", { name: "owner-url" });
  expect(loadAccount).toHaveBeenCalledTimes(3);
});

it("offers a retry instead of a broken panel when the account read fails", async () => {
  loadAccount
    .mockRejectedValueOnce(new Error("unavailable"))
    .mockResolvedValueOnce({ url: "retry-url" });
  render(
    createElement(HomeTools, {
      hasAnnouncement: false,
      onAnnouncementOpen: vi.fn(),
      signedIn: true,
    })
  );
  fireEvent.click(screen.getByRole("button", { name: "MCP 接入" }));
  expect(await screen.findByRole("alert")).toBeDefined();
  fireEvent.click(screen.getByRole("button", { name: "重试" }));
  expect(
    await screen.findByRole("button", { name: "retry-url" })
  ).toBeDefined();
});
