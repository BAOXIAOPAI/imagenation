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
import { AccountMcpPanel } from "@/components/account-mcp";
import { publicToolList } from "@/mcp/public-tools";

const { createKey, invalidate, revokeKey } = vi.hoisted(() => ({
  createKey: vi.fn(),
  invalidate: vi.fn(),
  revokeKey: vi.fn(),
}));
vi.mock("@tanstack/react-router", () => ({
  useRouter: () => ({ invalidate }),
}));
vi.mock("@/lib/mcp-access.functions", () => ({
  createAccountMcpKey: createKey,
  revokeAccountMcpKey: revokeKey,
}));

const url = "https://site.example.test/mcp/owner";
const secret = "imcp_test-only-never-in-examples";
const key = {
  createdAt: 1,
  id: "key-id",
  name: "laptop",
  prefix: "imcp_test",
  revokedAt: null,
};
const account = {
  keys: [key],
  quota: {
    balance: 7,
    dailyLimit: 50,
    dailyLimitExempt: false,
    dayKey: "2026-12-04",
    enabled: true,
    expiresAt: null,
    limit: 50,
    passActive: false,
    remaining: 47,
    requirePass: false,
    used: 3,
  },
  url,
  userId: "owner",
};

function mockClipboard() {
  const writeText = vi
    .fn<(text: string) => Promise<void>>()
    .mockResolvedValue();
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  return writeText;
}

async function issueVisibleKey() {
  createKey.mockResolvedValue({ ...key, secret });
  fireEvent.change(screen.getByRole("textbox", { name: "密钥名称" }), {
    target: { value: "desktop" },
  });
  fireEvent.click(screen.getByRole("button", { name: "创建密钥" }));
  await screen.findByText(secret);
  await waitFor(() => expect(createKey).toHaveBeenCalledOnce());
}

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

it("shows quota and a new secret once, never inserts it into examples or previously issued keys", async () => {
  createKey.mockResolvedValue({ ...key, secret });
  const { container } = render(createElement(AccountMcpPanel, { account }));
  expect(screen.getByText(url)).toBeDefined();
  expect(container.textContent).toContain(
    "站点：已开放 · 普通权限（每日 50 张，已用 3 / 50，剩余 47）· 兑换 MCP 日卡可解除每日 50 次限制"
  );
  expect(container.textContent).toContain("生图仍按模型价格扣除积分");
  expect(container.textContent).toContain("15 分钟内");
  fireEvent.change(screen.getByRole("textbox", { name: "密钥名称" }), {
    target: { value: "  desktop " },
  });
  fireEvent.click(screen.getByRole("button", { name: "创建密钥" }));
  await screen.findByText(secret);
  expect(createKey).toHaveBeenCalledWith({ data: { name: "desktop" } });
  expect(container.querySelector("details")?.textContent).not.toContain(secret);
  expect(container.querySelector("ul")?.textContent).not.toContain(secret);
  expect(invalidate).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole("button", { name: "已保存，隐藏密钥" }));
  expect(container.textContent).not.toContain(secret);
  expect(screen.getByText(`${key.prefix}…`)).toBeDefined();
});

it("requires confirmation before revoking the selected key", async () => {
  render(createElement(AccountMcpPanel, { account }));
  fireEvent.click(screen.getByRole("button", { name: "撤销" }));
  fireEvent.click(screen.getByRole("button", { name: "取消" }));
  expect(revokeKey).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "撤销" }));
  fireEvent.click(screen.getByRole("button", { name: "确认撤销" }));
  await waitFor(() => expect(invalidate).toHaveBeenCalledOnce());
  expect(revokeKey).toHaveBeenCalledWith({ data: { keyId: key.id } });
});

it("presents three compact steps with all seven server tools and actual account policy", () => {
  const { container } = render(createElement(AccountMcpPanel, { account }));
  expect(
    screen.getAllByRole("heading", { level: 3 }).map((node) => node.textContent)
  ).toEqual([
    "第一步 · 准备 API 密钥",
    "第二步 · 连接 MCP 客户端",
    "第三步 · 把接入提示词交给 AI",
  ]);
  expect(container.querySelectorAll("details[open]").length).toBe(0);
  expect(publicToolList).toHaveLength(7);
  for (const { name } of publicToolList) {
    expect(container.textContent).toContain(name);
  }
  expect(container.textContent).toContain("北京时间零点重置");
  expect(container.textContent).toContain("所有密钥共享");
  expect(container.textContent).toContain("1–5 张");
  expect(container.textContent).toContain("不进入网页历史");
  expect(container.textContent).toContain("普通权限（每日 50 张");
  expect(container.textContent).not.toContain("未开通");
  expect(container.textContent).not.toContain("默认每日 100");
});

it("shows an active day pass without a numeric cap or remaining count and copies the same policy", async () => {
  const writeText = mockClipboard();
  const { container } = render(
    createElement(AccountMcpPanel, {
      account: {
        ...account,
        quota: {
          ...account.quota,
          dailyLimitExempt: true,
          expiresAt: Date.parse("2026-12-05T00:00:00Z"),
          limit: null,
          passActive: true,
          remaining: null,
          used: 75,
        },
      },
    })
  );
  expect(container.textContent).toContain(
    "MCP 日卡生效中（已解除每日 50 次限制，正常消耗积分 · 北京时间 2026/12/05 08:00 到期）"
  );
  expect(container.textContent).toContain("今日已用 75 张");
  expect(container.textContent).not.toContain("已用 75 / 50");
  expect(container.textContent).not.toContain("剩余 0");
  expect(container.textContent).toContain(
    "账号并发、请求频率及其他安全限制仍然有效"
  );
  fireEvent.click(screen.getByRole("button", { name: "复制 AI 接入提示词" }));
  await waitFor(() => expect(writeText).toHaveBeenCalledOnce());
  const [prompt] = writeText.mock.calls[0];
  expect(prompt).toContain("MCP 日卡生效中");
  expect(prompt).toContain("daily_limit_exempt=true");
  expect(prompt).toContain("limit 和 remaining 均为 null");
  expect(prompt).toContain("不代表积分免费");
  expect(prompt).not.toContain("普通权限（每日");
});

it("restores the ordinary quota after expiry and reflects custom administrator limits", () => {
  const { container } = render(
    createElement(AccountMcpPanel, {
      account: {
        ...account,
        quota: {
          ...account.quota,
          dailyLimit: 12,
          expiresAt: 1,
          limit: 12,
          remaining: 0,
          used: 15,
        },
      },
    })
  );
  expect(container.textContent).toContain(
    "普通权限（每日 12 张，已用 15 / 12，剩余 0）· 兑换 MCP 日卡可解除每日 12 次限制"
  );
  expect(container.textContent).not.toContain("未开通");
  expect(container.textContent).not.toContain("日卡生效中");
  expect(container.textContent).not.toContain("每日 50");
});

it.each([true, false])(
  "preserves the administrator pass gate and site state (enabled: %s)",
  (enabled) => {
    const { container } = render(
      createElement(AccountMcpPanel, {
        account: {
          ...account,
          quota: { ...account.quota, enabled, requirePass: true },
        },
      })
    );
    expect(container.textContent).toContain(
      `站点：${enabled ? "已开放" : "未开放"}`
    );
    expect(container.textContent).toContain(
      "需要有效的 MCP 日卡（暂无有效日卡）"
    );
    expect(container.textContent).not.toContain("普通权限（每日");
  }
);

it("copies the personalized URL, valid HTTP JSON and curl without a credential", async () => {
  const writeText = mockClipboard();
  const personalUrl = "https://tenant.example.test/mcp/another%2Faccount";
  render(
    createElement(AccountMcpPanel, {
      account: { ...account, url: personalUrl },
    })
  );
  fireEvent.click(screen.getByRole("button", { name: "复制 URL" }));
  await waitFor(() => expect(writeText).toHaveBeenLastCalledWith(personalUrl));
  fireEvent.click(screen.getByText("连接示例：JSON 配置与 curl 验证"));
  fireEvent.click(screen.getByRole("button", { name: "复制 JSON 配置" }));
  await waitFor(() => expect(writeText).toHaveBeenCalledTimes(2));
  const [config] = writeText.mock.calls[1];
  expect(JSON.parse(config)).toEqual({
    mcpServers: {
      imagenation: {
        headers: { Authorization: "Bearer <你的API_KEY>" },
        type: "http",
        url: personalUrl,
      },
    },
  });
  fireEvent.click(screen.getByRole("button", { name: "复制 curl 命令" }));
  await waitFor(() => expect(writeText).toHaveBeenCalledTimes(3));
  const [command] = writeText.mock.calls[2];
  expect(command).toContain(`curl --request POST '${personalUrl}'`);
  expect(command).toContain('"Authorization: Bearer $IMAGENATION_MCP_KEY"');
  expect(command).toContain('"Content-Type: application/json"');
  expect(command).toContain('"Accept: application/json, text/event-stream"');
  expect(command).toContain('"method":"initialize"');
  expect(command).toContain('"protocolVersion":"2025-03-26"');
  expect(command).not.toContain(secret);
});

it("copies a safe AI prompt even while a new full key is visible", async () => {
  const writeText = mockClipboard();
  const { container } = render(createElement(AccountMcpPanel, { account }));
  await issueVisibleKey();
  fireEvent.click(screen.getByRole("button", { name: "复制 AI 接入提示词" }));
  await waitFor(() => expect(writeText).toHaveBeenCalledOnce());
  const [prompt] = writeText.mock.calls[0];
  expect(prompt).toContain(url);
  expect(prompt).toContain("Bearer <你的API_KEY>");
  expect(prompt).toContain("验证连接时不要生图");
  expect(prompt).toContain("先让我确认");
  expect(prompt).toContain("idempotency_key");
  expect(prompt).not.toContain(secret);
  for (const { name } of publicToolList) {
    expect(prompt).toContain(name);
  }
  for (const details of container.querySelectorAll("details")) {
    expect(details.textContent).not.toContain(secret);
  }
  fireEvent.click(screen.getByRole("button", { name: "复制完整密钥" }));
  await waitFor(() => expect(writeText).toHaveBeenLastCalledWith(secret));
  fireEvent.click(screen.getByRole("button", { name: "已保存，隐藏密钥" }));
  expect(container.textContent).not.toContain(secret);
  expect(screen.queryByRole("button", { name: "复制完整密钥" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "复制 AI 接入提示词" }));
  await waitFor(() => expect(writeText).toHaveBeenLastCalledWith(prompt));
});

it.each(["denied", "unavailable"])(
  "gives actionable clipboard feedback when %s",
  async (failure) => {
    if (failure === "denied") {
      mockClipboard().mockRejectedValue(new Error("Access denied"));
    } else {
      vi.stubGlobal("navigator", {});
    }
    render(createElement(AccountMcpPanel, { account }));
    fireEvent.click(screen.getByRole("button", { name: "复制 URL" }));
    const feedback = await screen.findByText(
      "无法访问剪贴板，请手动选择对应文本复制。"
    );
    expect(feedback.getAttribute("aria-live")).toBe("polite");
    expect(screen.queryByText("已复制")).toBeNull();
    expect(screen.getByText(url)).toBeDefined();
  }
);

it("uses dialog refresh without dropping the one-time key and refreshes again on revocation", async () => {
  const onRefresh = vi.fn<() => Promise<void>>().mockResolvedValue();
  const { rerender } = render(
    createElement(AccountMcpPanel, { account, onRefresh })
  );
  await issueVisibleKey();
  await waitFor(() => expect(onRefresh).toHaveBeenCalledOnce());
  expect(invalidate).not.toHaveBeenCalled();
  rerender(
    createElement(AccountMcpPanel, {
      account: { ...account, keys: [{ ...key, name: "desktop" }] },
      onRefresh,
    })
  );
  expect(screen.getByText(secret)).toBeDefined();
  fireEvent.click(screen.getByRole("button", { name: "已保存，隐藏密钥" }));
  fireEvent.click(screen.getByRole("button", { name: "撤销" }));
  fireEvent.click(screen.getByRole("button", { name: "确认撤销" }));
  await waitFor(() => expect(onRefresh).toHaveBeenCalledTimes(2));
  expect(revokeKey).toHaveBeenCalledWith({ data: { keyId: key.id } });
  expect(invalidate).not.toHaveBeenCalled();
});

it.each([false, true])(
  "keeps the issued secret when refresh fails (custom refresh: %s)",
  async (custom) => {
    const failedRefresh = vi
      .fn<() => Promise<void>>()
      .mockRejectedValue(new Error("offline"));
    if (!custom) {
      invalidate.mockRejectedValue(new Error("offline"));
    }
    render(
      createElement(AccountMcpPanel, {
        account,
        onRefresh: custom ? failedRefresh : undefined,
      })
    );
    await issueVisibleKey();
    await screen.findByText(
      "操作已成功，密钥列表未刷新。请保存新密钥后重新加载页面。"
    );
    expect(screen.getByText(secret)).toBeDefined();
    expect(custom ? failedRefresh : invalidate).toHaveBeenCalledOnce();
  }
);

it("drops one-time secrets on account changes and updates all account-specific guidance", async () => {
  const { rerender, container } = render(
    createElement(AccountMcpPanel, { account })
  );
  await issueVisibleKey();
  const otherUrl = "https://site.example.test/mcp/other-owner";
  rerender(
    createElement(AccountMcpPanel, {
      account: { ...account, keys: [], url: otherUrl, userId: "other-owner" },
    })
  );
  expect(container.textContent).not.toContain(secret);
  expect(container.textContent).not.toContain(url);
  expect(screen.getByText(otherUrl)).toBeDefined();
});
