// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { WorkspaceAgentList, type AgentRow } from "./agent-list";

vi.mock("./actions", () => ({}));
vi.mock("@/app/_ui/instructions/field", () => ({
  InstructionsField: () => null,
}));
afterEach(cleanup);

const agent: AgentRow = {
  id: "a",
  name: "Martina",
  description: "Redaktion",
  responsible: null,
  places: [{ id: "p", name: "Katalog", role: "Bearbeiter", icon: "projects" }],
  hiddenPlaces: 1,
  instructions: null,
  tokens: [
    {
      settings: {
        id: "t",
        name: "Server",
        version: 1,
        readOnly: false,
        levels: { projects: "edit", knowledge: "edit", bases: "edit" },
        rights: { delete: true, export: false, import: false, automate: false },
        followsAgent: false,
        limits: { requests: null, changes: null, concurrent: null },
        places: [],
        end: { date: "01.02.2027", isOver: true },
      },
      prefix: "bk_…",
      rights: "Lesen und schreiben",
      scope: "Noch kein Ort",
      issuedBy: "Leonie",
      unreachedPlaces: 1,
      used: "nie",
      revoked: null,
    },
  ],
};

it("says what an agent reaches, what its token misses and that nobody is responsible", () => {
  render(
    <WorkspaceAgentList
      workspaceId="w"
      accountId="me"
      people={[{ id: "me", name: "Ich" }]}
      agents={[agent]}
      most={{ requests: 10, changes: 10, concurrent: 10 }}
      today="2027-02-03"
    />,
  );
  expect(screen.getByText("Niemand ist verantwortlich.")).toBeTruthy();
  expect(
    screen.getByRole("button", { name: "Verantwortliche Person wählen" }),
  ).toBeTruthy();
  expect(screen.getByText("Katalog")).toBeTruthy();
  expect(screen.getByText("Abgelaufen am 01.02.2027")).toBeTruthy();
  expect(screen.getByText("Erreicht 1 Ort des Agent nicht.")).toBeTruthy();
});
