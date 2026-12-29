// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { refresh } from "next/cache";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  allowAssistant,
  getAssistantSettings,
} from "@/lib/assistants/settings";
import { getSessionActor } from "@/lib/auth/access";
import { AssistantSettingsSection } from "./section";

vi.mock("next/cache", () => ({ refresh: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("@/lib/auth/access", () => ({ getSessionActor: vi.fn() }));
vi.mock("@/lib/assistants/settings", () => ({
  getAssistantSettings: vi.fn(),
  allowAssistant: vi.fn(),
}));

const actor = { accountId: "a" };
const providers = [
  { key: "claude", name: "Claude", company: "Anthropic", allowed: true },
  { key: "chatgpt", name: "ChatGPT", company: "OpenAI", allowed: false },
];
const show = async () =>
  render(<>{await AssistantSettingsSection({ workspaceId: "w" })}</>);

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(getSessionActor).mockResolvedValue(actor);
  vi.mocked(getAssistantSettings).mockResolvedValue({
    status: "ok",
    providers,
  });
});
afterEach(cleanup);

it("switches a provider for the workspace and says what follows", async () => {
  vi.mocked(allowAssistant).mockResolvedValue({ status: "changed" });
  await show();
  const [claude, chatgpt] = screen.getAllByRole("switch");
  expect(claude!.getAttribute("aria-checked")).toBe("true");
  expect(chatgpt!.getAttribute("aria-checked")).toBe("false");
  await act(async () => {
    fireEvent.click(screen.getByRole("switch", { name: "Claude erlauben" }));
  });
  expect(allowAssistant).toHaveBeenCalledWith(actor, "w", {
    provider: "claude",
    allowed: false,
  });
  expect(refresh).toHaveBeenCalled();
  expect(document.body.textContent).toContain("ab dem nächsten Aufruf");
});

it("says why nothing was changed", async () => {
  vi.mocked(allowAssistant).mockResolvedValue({ status: "forbidden" });
  await show();
  await act(async () => {
    fireEvent.click(screen.getByRole("switch", { name: "ChatGPT erlauben" }));
  });
  expect(document.body.textContent).toContain("Berechtigung");
  expect(refresh).not.toHaveBeenCalled();
});

it.each(["forbidden", "not_found"] as const)(
  "shows nothing for %s",
  async (status) => {
    vi.mocked(getAssistantSettings).mockResolvedValue({ status });
    await show();
    expect(document.body.textContent).toBe("");
  },
);
