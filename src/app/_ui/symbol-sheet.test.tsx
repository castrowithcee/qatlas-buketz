// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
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
import type { SymbolState } from "@/lib/symbols/rules";
import type { SymbolAnswer } from "./symbol-actions";
import { SymbolSheet } from "./symbol-sheet";

vi.mock("./symbol-image", async (original) => ({
  ...(await original<typeof import("./symbol-image")>()),
  toSymbolImage: vi.fn(async () => new Blob(["b"], { type: "image/png" })),
}));

const NOTHING: SymbolState = {
  kind: "project",
  id: "p",
  icon: null,
  color: null,
  showsImage: false,
  image: null,
  pendingImage: null,
  version: 0,
};
const IMAGE: SymbolState = {
  ...NOTHING,
  showsImage: true,
  image: { id: "i", contentType: "image/png", size: 5 },
  version: 3,
};

const read = vi.fn();
const save = vi.fn();
const onSaved = vi.fn();
const onClose = vi.fn();

// Loaded ahead, so that waiting for the picker does not time out on a busy machine.
beforeAll(async () => {
  await import("./color-picker-parts");
});
beforeEach(() => {
  HTMLElement.prototype.showPopover ??= () => {};
  vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:x");
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  save.mockImplementation(async (): Promise<SymbolAnswer> => ({
    status: "saved",
    symbol: NOTHING,
  }));
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

async function open(state: SymbolState | null) {
  read.mockResolvedValue(state);
  render(
    <SymbolSheet
      subject={{ kind: "project", id: "p", name: "Weinhandel" }}
      actions={{ read, save }}
      onSaved={onSaved}
      onClose={onClose}
    />,
  );
  await act(async () => {});
}
const button = (name: string) =>
  screen.getByRole<HTMLButtonElement>("button", { name });
const press = (name: string) =>
  act(async () => {
    fireEvent.click(button(name));
  });
const tab = (name: string) =>
  fireEvent.click(screen.getByRole("tab", { name }));
const upload = () =>
  act(async () => {
    fireEvent.change(document.querySelector("input[type=file]")!, {
      target: { files: [new File(["x"], "logo.svg")] },
    });
  });
const wanted = () => save.mock.lastCall![2];

describe("the window for a symbol", () => {
  it("finds icons by a German word and stores the chosen one", async () => {
    await open(NOTHING);
    expect(button("Übernehmen").disabled).toBe(true);
    const all = screen.getAllByRole("radio").length;
    fireEvent.change(screen.getByRole("searchbox", { name: "Symbol suchen" }), {
      target: { value: "wein" },
    });
    const found = screen.getAllByRole("radio");
    expect(found.length).toBeLessThan(all);
    fireEvent.click(found.find((one) => one.getAttribute("value") === "wine")!);
    expect(screen.getByText("Neu")).toBeTruthy();
    await press("Übernehmen");
    expect(save.mock.lastCall!.slice(0, 2)).toEqual([
      { kind: "project", id: "p" },
      {
        icon: null,
        color: null,
        showsImage: false,
        imageId: null,
        isWaiting: false,
      },
    ]);
    expect(wanted()).toEqual({ icon: "wine" });
    expect(onSaved).toHaveBeenCalledOnce();
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("says when no icon fits", async () => {
    await open(NOTHING);
    fireEvent.change(screen.getByRole("searchbox"), {
      target: { value: "qqqq" },
    });
    expect(screen.queryAllByRole("radio")).toEqual([]);
    expect(screen.getByText(/Kein Symbol gefunden/)).toBeTruthy();
  });

  it("stores nothing before it is taken over, and keeps the image behind an icon", async () => {
    await open(IMAGE);
    expect(
      screen.getByRole("tab", { name: "Bild" }).getAttribute("aria-selected"),
    ).toBe("true");
    tab("Symbol");
    fireEvent.click(screen.getAllByRole("radio")[0]!);
    expect(save).not.toHaveBeenCalled();
    expect(screen.getByText(/Das Bild bleibt/)).toBeTruthy();
    tab("Bild");
    await press("Dieses Bild verwenden");
    tab("Symbol");
    fireEvent.click(screen.getAllByRole("radio")[1]!);
    await press("Abbrechen");
    expect(save).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("removes an image only when that is asked for", async () => {
    await open(IMAGE);
    await press("Bild entfernen");
    await press("Übernehmen");
    expect(wanted()).toEqual({ removesImage: true });
  });

  it("offers twenty colors and an own one", async () => {
    await open(NOTHING);
    tab("Farbe");
    expect(screen.getAllByRole("radio")).toHaveLength(20);
    await press("Eigene Farbe wählen");
    const field = await screen.findByRole("textbox", { name: "Farbwert" });
    fireEvent.change(field, { target: { value: "#102a6b" } });
    fireEvent.blur(field);
    expect(
      screen.getByText("(#102a6b, gewählt)", { exact: false }),
    ).toBeTruthy();
    await press("Übernehmen");
    expect(wanted()).toEqual({ color: "#102a6b" });
  });

  it("tells that a new image is still scanned", async () => {
    await open(NOTHING);
    tab("Bild");
    await upload();
    save.mockResolvedValue({
      status: "saved",
      symbol: { ...NOTHING, pendingImage: { state: "pending" }, version: 1 },
    });
    await press("Übernehmen");
    expect(wanted()).toEqual({});
    expect((save.mock.lastCall![3] as FormData).get("image")).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByText(/wird auf Viren geprüft/)).toBeTruthy();
  });

  it("names the finding of a discarded image", async () => {
    await open({
      ...NOTHING,
      pendingImage: { state: "blocked", threat: "Eicar-Test" },
    });
    expect(screen.getByRole("alert").textContent).toContain("Eicar-Test");
  });

  it("keeps the choice when others chose something, and without an answer", async () => {
    await open(NOTHING);
    fireEvent.click(screen.getAllByRole("radio")[0]!);
    save.mockRejectedValueOnce(new Error("off"));
    await press("Übernehmen");
    expect(screen.getByRole("alert").textContent).toContain(
      "nicht geantwortet",
    );
    save.mockResolvedValueOnce({
      status: "refused",
      message: "Inzwischen",
      symbol: { ...NOTHING, color: "#dc4a4a", version: 1 },
    });
    await press("Übernehmen");
    expect(screen.getByRole("alert").textContent).toBe("Inzwischen");
    expect(screen.getAllByRole<HTMLInputElement>("radio")[0]!.checked).toBe(
      true,
    );
    expect(onClose).not.toHaveBeenCalled();
  });

  it("changes tabs with the arrow keys", async () => {
    await open(NOTHING);
    const tabs = screen.getByRole("tablist");
    fireEvent.keyDown(tabs, { key: "ArrowRight" });
    expect(document.activeElement).toBe(
      within(tabs).getByRole("tab", { name: "Farbe" }),
    );
    fireEvent.keyDown(tabs, { key: "End" });
    expect(document.activeElement?.textContent).toBe("Bild");
  });

  it("says when the object is gone", async () => {
    await open(null);
    expect(screen.getByRole("alert").textContent).toContain("nicht mehr");
    expect(screen.queryByRole("button", { name: "Übernehmen" })).toBeNull();
  });
});
