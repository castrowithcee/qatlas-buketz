// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ProjectSwitcher } from "./project-switcher";

afterEach(cleanup);

describe("ProjectSwitcher", () => {
  it("closes with Escape and after a choice", () => {
    render(
      <ProjectSwitcher
        projectId="p"
        workspaces={[
          {
            id: "w",
            name: "Werk",
            projects: [{ id: "p", name: "Offen", archived: false }],
          },
        ]}
      />,
    );
    const details = document.querySelector("details")!;
    const link = screen.getByRole("link", { name: "Offen", hidden: true });

    details.open = true;
    fireEvent.keyDown(link, { key: "Escape" });
    expect(details.open).toBe(false);
    expect(document.activeElement?.tagName).toBe("SUMMARY");

    details.open = true;
    fireEvent.click(link);
    expect(details.open).toBe(false);
  });
});
