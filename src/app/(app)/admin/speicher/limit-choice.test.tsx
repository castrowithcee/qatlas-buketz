// @vitest-environment happy-dom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { setStorageLimitAction } from "./actions";
import { LimitChoice } from "./limit-choice";
import { selectOf } from "@/app/_ui/select-test";

vi.mock("./actions", () => ({ setStorageLimitAction: vi.fn() }));
const change = vi.mocked(setStorageLimitAction);

beforeAll(() => {
  HTMLDialogElement.prototype.showModal ??= function () {
    this.open = true;
  };
  HTMLElement.prototype.scrollIntoView ??= () => {};
});
beforeEach(() => {
  change.mockReset();
  change.mockResolvedValue({ tone: "info", message: "Gespeichert." });
});
afterEach(() => {
  cleanup();
  window.location.hash = "";
});

const show = (maxBytes: number | null) =>
  render(
    <LimitChoice workspaceId="w" name="Werk" maxBytes={maxBytes} version={3} />,
  );
const select = () =>
  selectOf(screen.getByRole("combobox", { name: "Grenze für Werk" }));

describe("the storage limit of a workspace", () => {
  it("shows a preset, an uneven value and none", () => {
    show(50 * 1024 ** 3);
    expect(select().value).toBe("50");
    cleanup();
    show(1.5 * 1024 ** 3);
    expect(select().selectedOptions[0]!.textContent).toBe("1,5 GB");
    cleanup();
    show(null);
    expect(select().value).toBe("");
  });

  it("stores a choice at once with the version it was shown with", async () => {
    show(null);
    fireEvent.change(select(), { target: { value: "100" } });
    await screen.findByText("Gespeichert.");
    expect(change).toHaveBeenCalledWith("w", "100", 3);
  });

  it("keeps the window with an own value on a refusal", async () => {
    change.mockResolvedValue({ tone: "error", message: "Gib eine Zahl an." });
    show(null);
    fireEvent.change(select(), { target: { value: "custom" } });
    fireEvent.click(screen.getByRole("button", { name: "Übernehmen" }));
    await screen.findByText("Gib eine Zahl an.");
    // Empty must not end the limit.
    expect(change).toHaveBeenCalledWith("w", "0", 3);
    change.mockResolvedValue({ tone: "info", message: "Gespeichert." });
    fireEvent.change(screen.getByLabelText("Grenze in GB"), {
      target: { value: "12,5" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Übernehmen" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(change).toHaveBeenLastCalledWith("w", "12,5", 3);
  });

  it("takes the focus when the address names it", () => {
    window.location.hash = "#workspace-w";
    show(null);
    expect(document.activeElement).toBe(screen.getByRole("combobox"));
  });
});
