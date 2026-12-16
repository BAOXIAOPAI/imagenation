// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { createElement } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { RedeemCard } from "@/components/redeem-card";
import { formatMoment } from "@/lib/format";

const { invalidate } = vi.hoisted(() => ({ invalidate: vi.fn() }));
vi.mock("@tanstack/react-router", () => ({
  Link: ({ to, children }: { to: string; children: React.ReactNode }) =>
    createElement("a", { href: to }, children),
  useRouter: () => ({ invalidate }),
}));
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

function submitReceipt(receipt: Record<string, number | null>) {
  const fetch = vi.fn().mockResolvedValue(Response.json(receipt));
  vi.stubGlobal("fetch", fetch);
  const { container } = render(createElement(RedeemCard, { signedIn: true }));
  fireEvent.change(screen.getByRole("textbox", { name: "兑换码" }), {
    target: { value: "A".repeat(32) },
  });
  const form = container.querySelector("form");
  if (!form) {
    throw new Error("Missing redemption form");
  }
  fireEvent.submit(form);
  return { container, fetch };
}

it("accepts a pure day-card receipt and shows Beijing expiry without claiming credits arrived", async () => {
  const expiry = Date.parse("2026-12-10T08:00:00.000Z");
  const { container, fetch } = submitReceipt({
    balance: 0,
    credits: 0,
    mcpAccessExpiresAt: expiry,
    mcpPassHours: 24,
  });
  await waitFor(() => expect(invalidate).toHaveBeenCalledOnce());
  expect(fetch).toHaveBeenCalledOnce();
  expect(container.textContent).toContain("MCP 日卡");
  expect(container.textContent).toContain("24");
  expect(container.textContent).toContain(formatMoment(expiry));
  expect(container.textContent).toContain("北京时间");
  expect(container.textContent).not.toContain("已到账 0 积分");
  expect(screen.getByRole("textbox", { name: "兑换码" })).toHaveProperty(
    "value",
    ""
  );
});

it("distinguishes mixed credit and pass benefits", async () => {
  const expiry = Date.parse("2026-12-11T08:00:00.000Z");
  const { container } = submitReceipt({
    balance: 125,
    credits: 25,
    mcpAccessExpiresAt: expiry,
    mcpPassHours: 24,
  });
  await waitFor(() => expect(invalidate).toHaveBeenCalledOnce());
  expect(container.textContent).toContain("25 积分");
  expect(container.textContent).toContain("125 积分");
  expect(container.textContent).toContain("MCP 日卡");
  expect(container.textContent).toContain(formatMoment(expiry));
});

it("does not claim a pass extension for a credits-only code on an existing pass", async () => {
  const expiry = Date.parse("2026-12-11T08:00:00.000Z");
  const { container } = submitReceipt({
    balance: 30,
    credits: 10,
    mcpAccessExpiresAt: expiry,
    mcpPassHours: 0,
  });
  await waitFor(() => expect(invalidate).toHaveBeenCalledOnce());
  const notice = container.querySelector('[aria-live="polite"]')?.textContent;
  expect(notice).toContain("10 积分");
  expect(notice).not.toContain("顺延");
  expect(notice).not.toContain(formatMoment(expiry));
});
