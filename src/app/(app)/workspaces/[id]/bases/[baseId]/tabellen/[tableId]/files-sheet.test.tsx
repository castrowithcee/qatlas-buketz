// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { ItemSheet } from "@/app/_ui/item-view";
import { OpenAsProvider } from "@/app/_ui/open-as";
import { offerUndo, UndoHost } from "@/app/_ui/undo";
import { FilesSheet } from "./files-sheet";

vi.mock("next/navigation", () => ({
  usePathname: () => "/p",
  useRouter: () => ({}),
}));
HTMLElement.prototype.hidePopover = () => {};
vi.stubGlobal("matchMedia", () => ({
  matches: true,
  addEventListener: () => {},
  removeEventListener: () => {},
}));
afterEach(() => {
  cleanup();
  act(() => offerUndo(null));
});

const file = {
  ...{ id: "f", name: "Etikett.pdf", size: 1, mimeType: "application/pdf" },
  scanStatus: "clean",
} as never;
function Entry() {
  const [isOpen, setOpen] = useState(false);
  return (
    <ItemSheet title="Wein" head={null} onClose={() => {}}>
      <button type="button" onClick={() => setOpen(true)}>
        Öffnen
      </button>
      {isOpen && (
        <FilesSheet
          subject="Wein"
          held={{ files: [file], hidden: 0, unavailable: 0 }}
          {...{ workspaceId: "w", uploadUrl: "/u", uploadScope: "u" }}
          canEdit
          maxBytes={1}
          change={async () => null}
          onUploaded={() => {}}
          onClose={() => setOpen(false)}
        />
      )}
    </ItemSheet>
  );
}

it("takes a file back from the window itself, also above an entry in a sheet", async () => {
  render(
    <OpenAsProvider initial="popup" save={async () => {}}>
      <UndoHost />
      <Entry />
    </OpenAsProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Öffnen" }));
  const files = within(screen.getByRole("dialog", { name: "Dateien" }));
  await act(
    async () =>
      void fireEvent.click(files.getByRole("button", { name: /^Entfernen/ })),
  );
  const all = screen.getAllByRole("button", { name: "Rückgängig" });
  expect(all).toEqual([files.getByRole("button", { name: "Rückgängig" })]);
  expect(document.activeElement).toBe(all[0]);
});
