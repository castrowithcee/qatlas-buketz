// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { approveConnection, readConnectionRequest } from "@/lib/assistants";
import { WithFrameTexts } from "@/i18n/test-texts";
import { approveAction } from "./actions";
import ConnectPage from "./page";
import { targetOf } from "./words";

const query = vi.hoisted(() => ({ text: "" }));
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ "x-qatlas-one-query": query.text }),
  cookies: async () => ({ get: () => ({ value: "w2" }) }),
}));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("@/lib/auth/access", () => ({
  getSessionFor: async () => ({
    user: { id: "u", name: "Anna", email: "anna@example.test" },
  }),
}));
vi.mock("@/lib/auth/client", () => ({ authClient: {} }));
vi.mock("@/lib/assistants", () => ({
  readConnectionRequest: vi.fn(),
  approveConnection: vi.fn(),
  denyConnection: vi.fn(),
}));
const workspace = (id: string, name: string) => ({
  id,
  name,
  projects: [],
  teamspaces: [],
  bases: [],
  personal: [],
});
vi.mock("@/lib/tokens", () => ({
  listScopeOptions: async () => ({
    status: "ok",
    workspaces: [workspace("w1", "Erster"), workspace("w2", "Zweiter")],
  }),
}));

const kept = vi.hoisted(() => ({ blocked: {} as Record<string, string[]> }));
vi.mock("@/lib/assistants/settings", () => ({
  listBlockedAssistants: async () => ({ status: "ok", ...kept }),
}));

const assign = vi.fn();
beforeEach(() => {
  query.text = "client_id=x&sig=y";
  kept.blocked = {};
  vi.stubGlobal("location", { assign, reload: vi.fn() });
  vi.mocked(readConnectionRequest).mockResolvedValue({
    status: "ok",
    request: {
      assistant: { name: "Claude", provider: "Anthropic", key: "claude" },
      redirectUri: "http://localhost:4000/callback",
    },
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const show = async () =>
  render(await ConnectPage(), { wrapper: WithFrameTexts });

it("asks with the last workspace and nothing further ticked, and goes to the assistant", async () => {
  vi.mocked(approveConnection).mockResolvedValue({
    status: "connected",
    connectionId: "c",
    url: "http://localhost:4000/callback?code=1",
  });
  await show();
  expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(
    "Claude möchte mit Qatlas One arbeiten",
  );
  expect(document.body.textContent).toContain(
    "einem Programm auf diesem Gerät (localhost:4000)",
  );
  await act(async () => {
    fireEvent.submit(document.querySelector("form")!);
  });
  expect(approveConnection).toHaveBeenCalledWith(
    expect.anything(),
    query.text,
    expect.objectContaining({
      // Filled in with the assistant.
      name: "Claude",
      levels: { projects: "edit", knowledge: "edit", bases: "edit" },
      chat: "none",
      rights: { delete: false, export: false, import: false },
      workspaceIds: ["w2"],
      excludesPersonal: true,
    }),
  );
  expect(assign).toHaveBeenCalledWith("http://localhost:4000/callback?code=1");
});

it("lets the assistant into the chat only when somebody chooses that", async () => {
  vi.mocked(approveConnection).mockResolvedValue({ status: "empty_scope" });
  await show();
  expect(document.body.textContent).toContain("nie deine Direktnachrichten");
  const chat = document.querySelector<HTMLSelectElement>(
    "select[name='level.chat'], input[name='level.chat']",
  )!;
  expect(chat.value).toBe("none");
  const form = new FormData();
  form.set("level.chat", "write");
  await approveAction(query.text, form);
  expect(approveConnection).toHaveBeenLastCalledWith(
    expect.anything(),
    query.text,
    expect.objectContaining({ chat: "write" }),
  );
});

it("neither offers nor ticks a workspace that keeps the assistant out", async () => {
  kept.blocked = { w2: ["claude"], w1: ["chatgpt"] };
  await show();
  const first = screen.getByRole<HTMLInputElement>("checkbox", {
    name: "Erster",
  });
  const second = screen.getByRole<HTMLInputElement>("checkbox", {
    name: "Zweiter",
  });
  expect([first.disabled, first.checked]).toEqual([false, true]);
  expect([second.disabled, second.checked]).toEqual([true, false]);
  expect(document.body.textContent).toContain(
    "Dieser Workspace erlaubt Claude nicht.",
  );
});

it("says what was refused and lets one try again", async () => {
  vi.mocked(approveConnection).mockResolvedValue({ status: "empty_scope" });
  await show();
  await act(async () => {
    fireEvent.submit(document.querySelector("form")!);
  });
  expect(document.body.textContent).toContain(
    "Wähle mindestens einen Workspace.",
  );
  expect(assign).not.toHaveBeenCalled();
});

it("says to start anew in the assistant for a request that does not hold", async () => {
  vi.mocked(readConnectionRequest).mockResolvedValue({
    status: "invalid_request",
  });
  await show();
  expect(document.body.textContent).toContain("Beginne im Assistenten neu.");
  expect(screen.queryByRole("button", { name: "Erlauben" })).toBeNull();
});

it("shows a text of its own for an error, and nothing that came with it", async () => {
  query.text =
    "error=unknown_assistant&error_description=Ruf+an&state=fremd&sig=y";
  await show();
  expect(document.body.textContent).toContain("kennt Qatlas One nicht");
  expect(document.body.textContent).not.toMatch(/Ruf|fremd|Anna/);
});

it("names another host as it is", () => {
  expect(targetOf("https://claude.ai/api/mcp/auth_callback")).toBe("claude.ai");
});
