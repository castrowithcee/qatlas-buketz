import { describe, expect, it } from "vitest";
import { actorLabel } from "./actor-label";
import { agentLabel } from "./agent";

describe("an agent of the workspace", () => {
  const account = { id: "g", name: "Martina", workspaceAgent: true };

  it("never reads as acting for itself", () => {
    for (const type of ["agent", "account"] as const) {
      expect(actorLabel({ type, tokenName: "Martina", account })).toBe(
        "Agent ‚Martina‘ des Workspace",
      );
    }
    expect(
      agentLabel({ id: "a", name: "Martina", account, workspace: true }),
    ).toBe("Martina (Workspace)");
  });
});
