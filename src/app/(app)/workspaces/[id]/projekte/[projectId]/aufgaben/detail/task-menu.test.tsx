// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { TaskAction } from "./task-actions";
import { TaskMenu } from "./task-menu";

afterEach(cleanup);

const task = {
  workspaceId: "w",
  projectId: "p",
  taskId: "t",
  version: 1,
  title: "Titel",
};
const action: TaskAction = {
  id: "delete",
  label: "Löschen",
  allowed: ({ canEdit }) => canEdit,
  Run: () => null,
};

describe("TaskMenu", () => {
  it("appears only with an entry the account may use", () => {
    render(<TaskMenu {...task} canEdit actions={[]} />);
    render(<TaskMenu {...task} canEdit={false} actions={[action]} />);
    expect(screen.queryByRole("button")).toBeNull();
    render(<TaskMenu {...task} canEdit actions={[action]} />);
    expect(screen.getByRole("button", { name: "Aktionen" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { hidden: true }).textContent).toBe(
      "Löschen",
    );
  });
});
