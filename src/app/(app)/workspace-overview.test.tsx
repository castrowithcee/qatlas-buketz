// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { WorkspaceOverview } from "./workspace-overview";

afterEach(cleanup);

const workspace = {
  id: "w",
  name: "Werk",
  projects: [],
  canCreate: false,
  canManageMembers: false,
  canManageSettings: false,
};
const link = (name: string) => screen.queryByRole("link", { name });

describe("WorkspaceOverview", () => {
  it("explains the missing workspace", () => {
    render(<WorkspaceOverview workspaces={[]} />);
    expect(screen.getByText(/in keinem Workspace/)).toBeTruthy();
  });

  it("explains the missing project and offers only what is allowed", () => {
    render(<WorkspaceOverview workspaces={[workspace]} />);
    expect(screen.getByText(/noch keine Projekte/)).toBeTruthy();
    expect(link("Kataloge")).toBeTruthy();
    expect(link("Felder")?.getAttribute("href")).toBe("/workspaces/w/felder");
    expect(link("Projekt anlegen")).toBeNull();
    expect(link("Mitglieder")).toBeNull();
    expect(link("Einstellungen")).toBeNull();
  });

  it("links every project and the administration with the right", () => {
    render(
      <WorkspaceOverview
        workspaces={[
          {
            ...workspace,
            canCreate: true,
            canManageMembers: true,
            canManageSettings: true,
            projects: [
              { id: "p", name: "Offen", archived: false },
              { id: "a", name: "Alt", archived: true },
            ],
          },
        ]}
      />,
    );
    expect(link("Offen")?.getAttribute("href")).toBe(
      "/workspaces/w/projekte/p",
    );
    expect(link("Alt")).toBeTruthy();
    expect(link("Projekt anlegen")).toBeTruthy();
    expect(link("Mitglieder")).toBeTruthy();
    expect(link("Einstellungen")?.getAttribute("href")).toBe(
      "/workspaces/w/einstellungen",
    );
  });
});
