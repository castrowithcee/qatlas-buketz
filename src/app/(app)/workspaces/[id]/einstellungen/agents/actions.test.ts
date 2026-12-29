import { expect, it, vi } from "vitest";

const changeWorkspaceAgent = vi.fn();
vi.mock("next/cache", () => ({ refresh: vi.fn() }));
vi.mock("next/headers", () => ({ headers: vi.fn() }));
vi.mock("@/lib/agents/workspace", () => ({ changeWorkspaceAgent }));
vi.mock("@/lib/agents/workspace-tokens", () => ({}));

const { saveAgentAction } = await import("./actions");

it("asks for a responsible person instead of saving nobody", async () => {
  const form = new FormData();
  form.set("workspaceId", "w");
  form.set("agentId", "a");
  form.set("name", "Martina");
  form.set("responsibleId", "");
  expect(await saveAgentAction(form)).toMatchObject({
    message: "Wähle eine verantwortliche Person.",
    entered: { name: ["Martina"] },
  });
  expect(changeWorkspaceAgent).not.toHaveBeenCalled();
});
