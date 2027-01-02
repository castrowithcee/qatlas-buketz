// @vitest-environment happy-dom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { offerUndo, UndoHost } from "@/app/_ui/undo";
import { UndoNotice } from "../../einstellungen/papierkorb/undo-notice";
import { DeleteTask } from "./delete-task";

const router = { back: vi.fn(), replace: vi.fn(), refresh: vi.fn() };
let pathname = "/workspaces/w/projekte/p";
vi.mock("next/navigation", () => ({
  useRouter: () => router,
  usePathname: () => pathname,
}));
vi.mock("../../einstellungen/papierkorb/actions", () => ({
  previewDeletionAction: async () => ({
    status: "ok",
    subtasks: 2,
    until: "01.02.2027",
  }),
  deleteTaskAction: async () => ({ status: "deleted", version: 2 }),
  restoreTaskAction: async () => ({
    status: "restored",
    title: "Titel",
    taskId: "t",
    gone: ["t"],
  }),
}));

afterEach(() => {
  offerUndo(null);
  cleanup();
  vi.clearAllMocks();
  sessionStorage.clear();
});

const task = {
  workspaceId: "w",
  projectId: "p",
  taskId: "t",
  version: 1,
  title: "Titel",
  canEdit: true,
};
async function confirm() {
  const button = screen.getByRole("button", { name: "Löschen" });
  await waitFor(() => expect(button).toHaveProperty("disabled", false));
  expect(document.body.textContent).toContain("2 Unteraufgaben");
  expect(document.body.textContent).toContain("Bis 01.02.2027");
  fireEvent.click(button);
}

describe("DeleteTask", () => {
  it("goes back to the view behind the task and offers undoing there", async () => {
    render(
      <dialog open data-open-as="popup">
        <DeleteTask {...task} onClose={() => {}} />
      </dialog>,
    );
    await confirm();
    await waitFor(() => expect(router.back).toHaveBeenCalled());
    expect(router.replace).not.toHaveBeenCalled();
    cleanup();

    // Also a notice that is mounted only now, as after a reload.
    render(
      <>
        <UndoNotice projectId="p" />
        <UndoHost />
      </>,
    );
    expect(router.refresh).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Rückgängig" }));
    await screen.findByText(/ ist wiederhergestellt\./);
    expect(screen.queryByRole("button", { name: "Rückgängig" })).toBeNull();
  });

  it("leads from the page of the task to the project", async () => {
    pathname = "/workspaces/w/projekte/p/aufgaben/t";
    render(<UndoNotice projectId="p" />);
    render(<DeleteTask {...task} onClose={() => {}} />);
    await confirm();
    await waitFor(() =>
      expect(router.replace).toHaveBeenCalledWith("/workspaces/w/projekte/p"),
    );
    // Not while the address still is the one of the deleted task.
    expect(router.refresh).not.toHaveBeenCalled();
  });
});
