// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { useState } from "react";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { Select } from "./choice";
import type { Option } from "./option";
import { OptionPopover } from "./option-popover";
import { selectOf } from "./select-test";
import { Sheet } from "./sheet";
import { Status } from "./status";

// happy-dom has no popover API. Opening and the top layer are the browser's part.
beforeAll(() => {
  HTMLElement.prototype.showPopover ??= () => {};
  HTMLElement.prototype.hidePopover ??= () => {};
});
beforeEach(() => {
  vi.stubGlobal("CSS", { escape: (text: string) => text });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const numbered = (count: number): Option[] =>
  Array.from({ length: count }, (_, at) => ({
    id: `${at}`,
    name: `Eintrag ${at}`,
  }));
const CITIES: Option[] = [
  "Aachen",
  "Bonn",
  "Celle",
  "Dresden",
  "Essen",
  "Fulda",
  "Görlitz",
  "Köln",
  "Lübeck",
].map((name) => ({ id: name.slice(0, 2), name }));
const FEW: Option[] = [
  { id: "a", name: "Offen" },
  { id: "b", name: "Gesperrt", disabled: true },
  { id: "c", name: "Erledigt" },
];

const trigger = (name = "Ort") => screen.getByRole("combobox", { name });
const list = () => screen.findByRole("listbox");
const option = (name: string) => screen.getByRole("option", { name });
async function open(name?: string) {
  fireEvent.click(trigger(name));
  await list();
  await act(async () => {});
}
/** As typed: React Aria goes by what the browser says about it before. */
function type(text: string) {
  const search = screen.getByRole("searchbox");
  act(() => {
    search.dispatchEvent(
      new InputEvent("beforeinput", { inputType: "insertText" }),
    );
  });
  fireEvent.change(search, { target: { value: text } });
}
function press(key: string) {
  fireEvent.keyDown(document.activeElement!, { key });
  fireEvent.keyUp(document.activeElement!, { key });
}

describe("Select", () => {
  it("has a name, a role and a state, and its value as text", async () => {
    render(
      <Select label="Ort" options={FEW} defaultValue="c" required name="ort" />,
    );
    expect(screen.getByLabelText("Ort")).toBe(trigger());
    expect(trigger().textContent).toBe("Erledigt");
    expect(trigger().getAttribute("aria-expanded")).toBe("false");
    expect(trigger().getAttribute("aria-required")).toBe("true");
    await open();
    expect(trigger().getAttribute("aria-expanded")).toBe("true");
    const options = within(await list()).getAllByRole("option");
    expect(options.map((one) => one.getAttribute("aria-selected"))).toEqual([
      "false",
      "false",
      "true",
    ]);
    expect(screen.queryByRole("searchbox")).toBeNull();
  });

  it("sends, resets and reports its value like a native select", async () => {
    const onChange = vi.fn();
    const onForm = vi.fn();
    render(
      <form onChange={onForm} aria-label="Formular">
        <Select
          label="Ort"
          name="ort"
          empty="Kein Ort"
          options={FEW}
          onChange={({ target }) => onChange(target.value)}
        />
      </form>,
    );
    const form = screen.getByRole<HTMLFormElement>("form");
    const sent = () => new FormData(form).get("ort");
    expect(sent()).toBe("");
    await open();
    fireEvent.click(option("Erledigt"));
    expect(sent()).toBe("c");
    expect(onChange.mock.calls).toEqual([["c"]]);
    expect(onForm).toHaveBeenCalledOnce();
    expect(trigger().textContent).toBe("Erledigt");
    expect(document.activeElement).toBe(trigger());
    expect(screen.queryByRole("listbox")).toBeNull();

    await act(async () => form.reset());
    expect(sent()).toBe("");
    expect(trigger().textContent).toBe("Kein Ort");
  });

  it("shows what its caller holds", async () => {
    function Held() {
      const [value, setValue] = useState("a");
      return (
        <>
          <Select
            label="Ort"
            options={FEW}
            value={value}
            onChange={({ target }) => target.value !== "c" && setValue("a")}
          />
          <button onClick={() => setValue("c")}>Setzen</button>
        </>
      );
    }
    render(<Held />);
    await open();
    fireEvent.click(option("Erledigt"));
    expect(trigger().textContent).toBe("Offen");
    expect(selectOf(trigger()).value).toBe("a");
    fireEvent.click(screen.getByText("Setzen"));
    expect(trigger().textContent).toBe("Erledigt");
  });

  it("searches from nine entries on, without case and accents", async () => {
    render(<Select label="Ort" name="ort" options={CITIES} />);
    await open();
    expect(document.activeElement).toBe(screen.getByRole("searchbox"));
    type("GOR");
    expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual([
      "Görlitz",
    ]);
    type("xy");
    expect((await list()).textContent).toContain("Nichts gefunden");
    type("ss");
    press("Enter");
    expect(selectOf(trigger()).value).toBe("Es");
    expect(document.activeElement).toBe(trigger());
  });

  it("goes on with the arrows from the search", async () => {
    render(<Select label="Ort" options={CITIES} />);
    await open();
    type("l");
    press("ArrowDown");
    expect(document.activeElement).toBe(screen.getByRole("searchbox"));
    press("Enter");
    await waitFor(() => expect(trigger().textContent).toBe("Fulda"));
  });

  it("starts the search with a letter on the closed control", async () => {
    render(<Select label="Ort" options={CITIES} />);
    trigger().focus();
    press("k");
    await list();
    expect(screen.getByRole<HTMLInputElement>("searchbox").value).toBe("k");
    expect(screen.getAllByRole("option")).toHaveLength(2);
  });

  it("finds a short choice by its first letter without opening", () => {
    render(<Select label="Ort" options={FEW} />);
    trigger().focus();
    press("e");
    expect(trigger().textContent).toBe("Erledigt");
    // What is disabled is left out.
    press("g");
    expect(trigger().textContent).toBe("Erledigt");
  });

  it("finds a short choice by what is typed in one go", () => {
    const names = ["Ja", "Jeder Wert", "Jeder Tag", "Nein"];
    render(
      <Select
        label="Ort"
        options={names.map((name) => ({ id: name, name }))}
      />,
    );
    trigger().focus();
    for (const key of "jeder t") press(key);
    expect(trigger().textContent).toBe("Jeder Tag");
  });

  it("goes over disabled entries and does not take them", async () => {
    const onChange = vi.fn();
    render(<Select label="Ort" options={FEW} onChange={onChange} />);
    trigger().focus();
    press("ArrowDown");
    await waitFor(() => expect(document.activeElement).toBe(option("Offen")));
    press("ArrowDown");
    await waitFor(() =>
      expect(document.activeElement).toBe(option("Erledigt")),
    );
    expect(option("Gesperrt").getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(option("Gesperrt"));
    expect(onChange).not.toHaveBeenCalled();
    press("Enter");
    expect(onChange).toHaveBeenCalledOnce();
    expect(trigger().textContent).toBe("Erledigt");
  });

  it("closes alone with Escape in a sheet, and leaves its forms alone", async () => {
    const onClose = vi.fn();
    const onChange = vi.fn();
    render(
      <Sheet title="Blatt" onClose={onClose}>
        <form onChange={onChange}>
          <Select label="Ort" options={CITIES} />
        </form>
      </Sheet>,
    );
    await open();
    type("k");
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(document.activeElement).toBe(trigger());
    expect(onClose).not.toHaveBeenCalled();
    expect(onChange).not.toHaveBeenCalled();
    // The next one is for the sheet.
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("does not tell a popover around it that it was closed", async () => {
    const onToggle = vi.fn();
    render(
      <div onToggle={onToggle}>
        <Select label="Ort" options={FEW} />
      </div>,
    );
    await open();
    const box = (await list()).closest("[popover]")!;
    const closed = Object.assign(new Event("toggle"), { newState: "closed" });
    act(() => void box.dispatchEvent(closed));
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(onToggle).not.toHaveBeenCalled();
  });

  it("says what is missing and leads there", async () => {
    render(
      <form aria-label="Formular">
        <Select label="Ort" options={FEW} empty="Bitte wählen" required />
      </form>,
    );
    let isValid = true;
    act(() => {
      isValid = screen.getByRole<HTMLFormElement>("form").reportValidity();
    });
    expect(isValid).toBe(false);
    expect(screen.getByRole("alert").textContent).toBe("Bitte ausfüllen");
    expect(trigger().getAttribute("aria-invalid")).toBe("true");
    await waitFor(() => expect(document.activeElement).toBe(trigger()));
    fireEvent.change(selectOf(trigger()), { target: { value: "a" } });
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("gives the focus of the select that carries the value to what is seen", () => {
    render(<Select label="Ort" options={FEW} />);
    selectOf(trigger()).focus();
    expect(document.activeElement).toBe(trigger());
  });

  it("shows an entry as its value looks, with groups and what tells it apart", async () => {
    const entries: Option[] = [
      {
        id: "a",
        name: "Offen",
        look: <Status name="Offen" category="open" />,
        group: "Laufend",
      },
      { id: "b", name: "Anna", detail: "Einkauf", group: "Personen" },
      { id: "c", name: "<b>Ina</b>", detail: "Verkauf", group: "Personen" },
    ];
    render(<Select label="Ort" options={entries} />);
    expect(trigger().querySelector("[data-mark=open]")).not.toBeNull();
    await open();
    expect(
      option("Offen").querySelector("svg")?.getAttribute("data-mark"),
    ).toBe("open");
    const people = screen.getByRole("group", { name: "Personen" });
    expect(
      within(people)
        .getAllByRole("option")
        .map((one) => one.textContent),
    ).toEqual(["AnnaEinkauf", "<b>Ina</b>Verkauf"]);
  });
});

describe("before the list is loaded", () => {
  async function fresh(options: Option[]) {
    vi.resetModules();
    const { Select } = await import("./select");
    render(<Select label="Ort" options={options} />);
    trigger().focus();
  }
  const after = (name: string) =>
    waitFor(() => expect(trigger().textContent).toBe(name));

  it("keeps the keys for a short one", async () => {
    await fresh(FEW);
    for (const key of ["ArrowDown", "ArrowDown", "Enter"]) press(key);
    expect(screen.queryByRole("listbox")).toBeNull();
    screen.getByText("Wird geladen…");
    await after("Erledigt");
  });

  it("keeps what is typed into the search", async () => {
    await fresh(CITIES);
    press("b");
    expect(screen.queryByRole("listbox")).toBeNull();
    fireEvent.change(document.activeElement!, { target: { value: "ko" } });
    press("Enter");
    await after("Köln");
  });
});

describe("OptionPopover", () => {
  it("adds and takes away of several and stays open", async () => {
    const onPick = vi.fn();
    const onClose = vi.fn();
    render(
      <OptionPopover
        label="Etiketten"
        options={FEW}
        chosen={["a"]}
        multiple
        anchor={() => new DOMRect()}
        onPick={onPick}
        onClose={onClose}
      />,
    );
    expect((await list()).getAttribute("aria-multiselectable")).toBe("true");
    fireEvent.click(option("Offen"));
    fireEvent.click(option("Erledigt"));
    expect(onPick.mock.calls).toEqual([["a"], ["c"]]);
    expect(onClose).not.toHaveBeenCalled();
  });

  it("draws of 500 entries only what is seen", async () => {
    vi.stubEnv("VIRT_ON", "1");
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(400);
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(300);
    vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(44);
    render(<Select label="Ort" options={numbered(500)} />);
    await open();
    await waitFor(() =>
      expect(screen.getAllByRole("option").length).toBeGreaterThan(3),
    );
    expect(screen.getAllByRole("option").length).toBeLessThan(40);
    expect(option("Eintrag 0").getAttribute("aria-setsize")).toBe("500");
    type("499");
    await waitFor(() =>
      expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual([
        "Eintrag 499",
      ]),
    );
    press("Enter");
    expect(trigger().textContent).toBe("Eintrag 499");
  });
});
