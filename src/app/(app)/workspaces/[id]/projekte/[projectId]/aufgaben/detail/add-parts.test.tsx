// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { AddMenu, AddScope } from "@/app/_ui/add-part";
import { LinkList, type LinkItem } from "@/app/_ui/link-list";
import { AttachmentList } from "./attachment-list";
import { DependencyList } from "./dependency-list";
import { ProjectList } from "./project-list";
import { SubtaskList } from "./subtask-list";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("../actions", () => ({ setStatusAction: vi.fn() }));
vi.mock("../dependency-actions", () => ({
  searchTasksAction: vi.fn(),
  changeDependencyAction: vi.fn(),
}));
vi.mock("../share-actions", () => ({ shareTaskAction: vi.fn() }));
vi.mock("../subtask-actions", () => ({
  addSubtaskAction: vi.fn(),
  changeParentAction: vi.fn(),
}));
vi.mock("../attachment-actions", () => ({
  attachFileAction: vi.fn(),
  detachAttachmentAction: vi.fn(),
  projectFilesAction: vi.fn(),
}));
vi.mock("@/app/_ui/link-actions", () => ({
  changeLinkAction: vi.fn(),
  searchTargetsAction: vi.fn(),
}));

beforeAll(() => {
  // happy-dom has neither.
  HTMLElement.prototype.showPopover = () => {};
  HTMLElement.prototype.hidePopover = () => {};
});
afterEach(cleanup);

const target = { workspaceId: "w", projectId: "p", taskId: "t" };
const link: LinkItem = {
  kind: "page",
  id: "s",
  title: "Plan",
  href: "/s",
  manual: true,
  named: null,
  status: null,
};
const task = (mayEdit: boolean, filled = false) => (
  <AddScope>
    <SubtaskList
      target={target}
      version={1}
      done={false}
      counts={{ subtasks: [], hiddenSubtasks: 0, openSubtasks: 0 }}
      entries={[]}
      parentId={null}
      hasParent={false}
      canEdit={mayEdit}
    />
    <DependencyList
      target={target}
      blocked={false}
      blockedBy={
        filled
          ? [
              {
                id: "b",
                shortId: "HAU-2",
                title: "Keller",
                statusCategory: "open",
                href: "/k",
                removable: mayEdit,
              },
            ]
          : []
      }
      blocks={[]}
      hidden={{ blockedBy: 0, blocks: 0 }}
      canEdit={mayEdit}
    />
    <LinkList
      from={{ kind: "task", id: "t" }}
      title="Verknüpfte Inhalte"
      items={filled ? [link] : []}
      hidden={0}
      more={false}
      addKinds={mayEdit ? ["page"] : []}
    />
    <AttachmentList
      accountId="a"
      target={target}
      title="Umzug"
      items={[]}
      canAttach={mayEdit}
      maxBytes={10}
    />
    <AddMenu label="Weiteres" />
    <ProjectList
      target={target}
      projects={[{ id: "p", name: "Umzug", removable: false }]}
      hidden={filled ? 1 : 0}
      targets={[]}
    />
  </AddScope>
);

/** Without the styles, a part is shown when no element around it carries the class that hides it. */
const shown = (element: Element) => element.closest(".hidden") === null;
const headings = () =>
  screen
    .queryAllByRole("heading", { level: 3 })
    .filter(shown)
    .map((it) => it.textContent);
const entries = () =>
  screen
    .queryAllByRole("menuitem", { hidden: true })
    .filter((item) => item.closest('[aria-label="Weiteres"]'));
const choose = (name: string) =>
  fireEvent.click(entries().find((item) => item.textContent === name)!);

describe("the sections of a task", () => {
  it("are not there while empty, and each comes with its choice and goes again", () => {
    render(task(true));
    expect(headings()).toEqual([]);
    // Always ready to be typed in.
    expect(shown(screen.getByLabelText("Neue Unteraufgabe"))).toBe(true);
    expect(entries().map((item) => item.textContent)).toEqual([
      "Verknüpfung",
      "Abhängigkeit",
      "Datei",
    ]);
    for (const [name, heading] of [
      ["Verknüpfung", "Verknüpfte Inhalte"],
      ["Abhängigkeit", "Abhängigkeiten"],
      ["Datei", "Anhänge"],
    ]) {
      choose(name!);
      expect(headings()).toEqual([heading]);
      const focused = document.activeElement!;
      expect(shown(focused)).toBe(true);
      fireEvent.keyDown(focused, { key: "Escape" });
      expect(headings()).toEqual([]);
    }
  });

  it("keep their removal and offer a plus once filled", () => {
    render(task(true, true));
    expect(headings()).toEqual([
      "Abhängigkeiten",
      "Verknüpfte Inhalte",
      "Weitere Projekte",
    ]);
    expect(
      screen.getByRole("button", { name: "Abhängigkeiten: hinzufügen" }),
    ).toBeTruthy();
    for (const name of [/^Wartet auf „Keller“ entfernen/, /lösen$/]) {
      expect(screen.getByRole("button", { name })).toBeTruthy();
    }
    for (const name of ["Abhängigkeit entfernen", "Verknüpfung lösen"]) {
      expect(screen.getByRole("menuitem", { hidden: true, name })).toBeTruthy();
    }
  });

  it("offer nothing to whoever may not edit", () => {
    const { container } = render(task(false, true));
    expect(headings()).toEqual([
      "Abhängigkeiten",
      "Verknüpfte Inhalte",
      "Weitere Projekte",
    ]);
    expect(entries()).toEqual([]);
    expect(
      container.querySelector(
        "form, input, button:not([data-tip='Nummer kopieren'])",
      ),
    ).toBeNull();
  });
});
