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
import { useState, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { DateField, DatePeriod } from "./date-field";
import { dateInputOf } from "./date-test";
import { Sheet } from "./sheet";
import { TimeField } from "./time-field";

// happy-dom has no popover API. Opening and the top layer are the browser's part.
beforeAll(() => {
  HTMLElement.prototype.showPopover ??= () => {};
  HTMLElement.prototype.hidePopover ??= () => {};
});
beforeEach(() => {
  vi.stubGlobal("CSS", { escape: (text: string) => text });
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 11, 29, 12) });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const trigger = (name = "Tag") => screen.getByRole("combobox", { name });
const text = () =>
  screen.getByRole<HTMLInputElement>("textbox", { name: /eintippen$/ });
const grid = () => screen.findByRole("grid");
const month = () => screen.getByRole("heading").textContent;
const day = (name: string | RegExp) =>
  within(screen.getByRole("grid")).getByRole("button", { name });
const press = (key: string) => {
  fireEvent.keyDown(document.activeElement!, { key });
  fireEvent.keyUp(document.activeElement!, { key });
};
const valueOf = (name?: string) => dateInputOf(trigger(name)).value;
async function open(name?: string) {
  fireEvent.click(trigger(name));
  await grid();
  await act(async () => {});
}
const type = (typed: string) =>
  fireEvent.change(text(), { target: { value: typed } });
const form = () => screen.getByRole<HTMLFormElement>("form");
const inForm = (field: ComponentProps<typeof DateField>) =>
  render(
    <form aria-label="Formular">
      <DateField {...field} />
      <button>Senden</button>
    </form>,
  );

describe("DateField", () => {
  it("is a native input without a script", () => {
    const html = renderToStaticMarkup(
      <>
        <DateField label="Tag" name="tag" defaultValue="2027-02-24" required />
        <DateField label="Ab" withTime defaultValue="2027-02-24T17:30" />
        <TimeField label="Zeit" name="zeit" defaultValue="17:30" />
      </>,
    );
    expect(html.match(/<input[^>]*>/g)).toEqual([
      expect.stringMatching(
        /(?=.*type="date")(?=.*name="tag")(?=.*value="2027-02-24")(?=.*required)/,
      ),
      expect.stringMatching(
        /(?=.*type="datetime-local")(?=.*value="2027-02-24T17:30")/,
      ),
      expect.stringMatching(/(?=.*type="time")(?=.*value="17:30")/),
    ]);
    expect(html).not.toContain("<button");
  });

  it("has a name, a role and a state, and its value as text", async () => {
    render(<DateField label="Tag" defaultValue="2027-02-24" required />);
    expect(screen.getByLabelText("Tag")).toBe(trigger());
    expect(trigger().textContent).toBe("Mi., 24. Feb. 2027");
    expect(trigger().getAttribute("aria-haspopup")).toBe("dialog");
    expect(trigger().getAttribute("aria-expanded")).toBe("false");
    expect(trigger().getAttribute("aria-required")).toBe("true");
    await open();
    expect(trigger().getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByRole("dialog", { name: "Tag" })).toBeTruthy();
    expect(month()).toContain("Februar 2027");
    expect(
      screen.getAllByRole("columnheader", { hidden: true })[0]!.textContent,
    ).toBe("Mo");
    expect(text().value).toBe("24.2.2027");
    expect(screen.queryByRole("button", { name: "Leeren" })).toBeNull();
  });

  it.each([
    ["24.2.", "2027-02-24"],
    ["24.2.2028", "2028-02-24"],
    ["morgen", "2026-12-30"],
    ["+7", "2027-01-05"],
  ])("takes %j with Enter, like a native input", async (typed, value) => {
    const onChange = vi.fn();
    const onForm = vi.fn();
    render(
      <form aria-label="Formular" onChange={onForm}>
        <DateField
          label="Tag"
          name="tag"
          onChange={({ target }) => onChange(target.value)}
        />
      </form>,
    );
    await open();
    type(typed);
    expect(onForm).not.toHaveBeenCalled();
    press("Enter");
    expect(new FormData(form()).get("tag")).toBe(value);
    expect(onChange.mock.calls).toEqual([[value]]);
    expect(onForm).toHaveBeenCalledOnce();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(trigger());

    await act(async () => form().reset());
    expect(valueOf()).toBe("");
    expect(trigger().textContent).toBe("Datum wählen");
  });

  it("starts with what is typed on the closed control", async () => {
    render(<DateField label="Tag" defaultValue="2027-02-24" />);
    trigger().focus();
    press("m");
    expect(text().value).toBe("m");
    expect(document.activeElement).toBe(text());
    type("morgen");
    press("Enter");
    expect(valueOf()).toBe("2026-12-30");
    await act(async () => {});
  });

  it("refuses a day that there is not, and is sent neither with it nor with the one before", async () => {
    const onSubmit = vi.fn((event: SubmitEvent) => event.preventDefault());
    inForm({ label: "Tag", name: "tag", defaultValue: "2027-02-24" });
    form().addEventListener("submit", onSubmit);
    await open();
    type("31.2.");
    press("Enter");
    expect(screen.getByRole("alert").textContent).toContain("kein Datum");
    expect(text().getAttribute("aria-invalid")).toBe("true");
    expect(valueOf()).toBe("2027-02-24");

    act(() => screen.getByText("Senden").focus());
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(trigger().textContent).toBe("31.2.");
    expect(screen.getByRole("alert").textContent).toContain("kein Datum");
    expect(valueOf()).toBe("");
    expect(dateInputOf(trigger()).validity.valid).toBe(false);
    fireEvent.click(screen.getByText("Senden"));
    expect(onSubmit).not.toHaveBeenCalled();
    await waitFor(() => expect(document.activeElement).toBe(trigger()));

    // What was typed is there again to be corrected.
    await open();
    expect(text().value).toBe("31.2.");
    type("28.2.");
    press("Enter");
    expect(valueOf()).toBe("2027-02-28");
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.click(screen.getByText("Senden"));
    expect(onSubmit).toHaveBeenCalledOnce();
  });

  it("takes back with Escape what cannot be read, and what is typed", async () => {
    render(
      <>
        <DateField label="Tag" defaultValue="2027-02-24" />
        <button>Weiter</button>
      </>,
    );
    await open();
    type("1.3.");
    press("Escape");
    expect(document.activeElement).toBe(trigger());
    expect(valueOf()).toBe("2027-02-24");

    await open();
    type("quatsch");
    act(() => screen.getByText("Weiter").focus());
    expect(valueOf()).toBe("");
    trigger().focus();
    press("Escape");
    expect(valueOf()).toBe("2027-02-24");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("counts what is typed once it is left, before the form around it knows", async () => {
    const saved: string[] = [];
    function Host() {
      const [value, setValue] = useState("");
      return (
        <form
          onBlur={({ relatedTarget }) => {
            if (relatedTarget?.id === "next") saved.push(value);
          }}
        >
          <DateField
            label="Tag"
            value={value}
            onChange={({ target }) => setValue(target.value)}
          />
          <button id="next">Weiter</button>
        </form>
      );
    }
    render(<Host />);
    await open();
    type("24.2.");
    expect(valueOf()).toBe("");
    act(() => screen.getByText("Weiter").focus());
    expect(saved).toEqual(["2027-02-24"]);

    // Also from something else in the calendar, and with a press beside it.
    await open();
    type("25.2.");
    act(() => screen.getByRole("button", { name: "Heute" }).focus());
    expect(valueOf()).toBe("2027-02-24");
    act(() => screen.getByText("Weiter").focus());
    expect(saved.at(-1)).toBe("2027-02-25");
    await open();
    type("26.2.");
    act(() => screen.getByRole("button", { name: "Heute" }).focus());
    fireEvent.pointerDown(document.body);
    expect(valueOf()).toBe("2027-02-26");
    act(() => screen.getByText("Weiter").focus());
    expect(document.activeElement).toBe(screen.getByText("Weiter"));
  });

  it("picks a day, today and none", async () => {
    render(<DateField label="Tag" defaultValue="2027-02-24" />);
    await open();
    fireEvent.click(screen.getByRole("button", { name: "Nächster Monat" }));
    expect(month()).toContain("März 2027");
    fireEvent.click(day(/ 29\. März 2027/));
    expect(valueOf()).toBe("2027-03-29");
    expect(document.activeElement).toBe(trigger());

    await open();
    fireEvent.click(day(/ 29\. März 2027/));
    expect(screen.queryByRole("dialog")).toBeNull();
    await open();
    fireEvent.click(screen.getByRole("button", { name: "Heute" }));
    expect(valueOf()).toBe("2026-12-29");
    await open();
    fireEvent.click(screen.getByRole("button", { name: "Leeren" }));
    expect(valueOf()).toBe("");
  });

  it("goes with the arrows from the text into the days", async () => {
    render(<DateField label="Tag" defaultValue="2027-02-28" />);
    await open();
    expect(document.activeElement).toBe(text());
    press("ArrowDown");
    expect(document.activeElement).toBe(day(/28\. Februar 2027/));
    press("ArrowRight");
    await waitFor(() =>
      expect(document.activeElement).toBe(day(/ 1\. März 2027/)),
    );
    press("Enter");
    expect(valueOf()).toBe("2027-03-01");
    expect(document.activeElement).toBe(trigger());
  });

  it("keeps to the first and the last day", async () => {
    inForm({
      label: "Tag",
      min: "2026-12-30",
      max: "2027-01-10",
    });
    await open();
    expect(
      screen.getByRole<HTMLButtonElement>("button", { name: "Heute" }).disabled,
    ).toBe(true);
    expect(day(/29\. Dezember/).getAttribute("aria-disabled")).toBe("true");
    expect(day(/30\. Dezember/).getAttribute("aria-disabled")).toBeNull();
    type("gestern");
    press("Enter");
    expect(screen.getByRole("alert").textContent).toBe(
      "Frühestens 30.12.2026 ist möglich.",
    );
    type("11.1.");
    press("Enter");
    expect(screen.getByRole("alert").textContent).toBe(
      "Spätestens 10.1.2027 ist möglich.",
    );
    type("10.1.");
    press("Enter");
    expect(valueOf()).toBe("2027-01-10");
  });

  it("opens at the first day when that is still to come", async () => {
    render(<DateField label="Tag" min="2027-02-10" />);
    await open();
    expect(month()).toContain("Februar 2027");
  });

  it("says what is missing and leads there", async () => {
    inForm({ label: "Tag", required: true });
    let isValid = true;
    act(() => {
      isValid = form().reportValidity();
    });
    expect(isValid).toBe(false);
    expect(screen.getByRole("alert").textContent).toBe("Bitte ausfüllen");
    expect(trigger().getAttribute("aria-invalid")).toBe("true");
    await waitFor(() => expect(document.activeElement).toBe(trigger()));
    fireEvent.change(dateInputOf(trigger()), {
      target: { value: "2027-02-24" },
    });
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("follows what its caller holds", () => {
    function Held() {
      const [value, setValue] = useState("2027-02-24");
      return (
        <>
          <DateField label="Tag" value={value} onChange={() => {}} />
          <button onClick={() => setValue("2027-03-01")}>Setzen</button>
        </>
      );
    }
    render(<Held />);
    fireEvent.change(dateInputOf(trigger()), {
      target: { value: "2027-05-05" },
    });
    expect(trigger().textContent).toBe("Mi., 24. Feb. 2027");
    fireEvent.click(screen.getByText("Setzen"));
    expect(trigger().textContent).toBe("Mo., 1. März 2027");
  });

  it("closes alone with Escape in a sheet", async () => {
    const onClose = vi.fn();
    render(
      <Sheet title="Blatt" onClose={onClose}>
        <DateField label="Tag" />
      </Sheet>,
    );
    await open();
    press("Escape");
    expect(screen.queryByRole("grid")).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    press("Escape");
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("sends the form with Enter while it is closed", () => {
    const onSubmit = vi.fn((event: SubmitEvent) => event.preventDefault());
    inForm({ label: "Tag" });
    form().addEventListener("submit", onSubmit);
    trigger().focus();
    fireEvent.keyDown(trigger(), { key: "Enter" });
    fireEvent.click(trigger());
    expect(onSubmit).toHaveBeenCalledOnce();
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("a day with a time", () => {
  it("is typed, or picked with the time left to type", async () => {
    render(<DateField label="Tag" withTime isPast />);
    await open();
    type("24.2. 17:30");
    press("Enter");
    expect(valueOf()).toBe("2026-02-24T17:30");
    expect(trigger().textContent).toBe("Di., 24. Feb. 2026, 17:30");

    await open();
    fireEvent.click(day(/25\. Februar/));
    expect(valueOf()).toBe("2026-02-25T17:30");
    expect(document.activeElement).toBe(text());
    const { value, selectionStart, selectionEnd } = text();
    expect(value.slice(selectionStart!, selectionEnd!)).toBe("17:30");
    type("25.2.2026 8");
    fireEvent.click(screen.getByRole("button", { name: "Fertig" }));
    expect(valueOf()).toBe("2026-02-25T08:00");
  });
});

describe("DatePeriod", () => {
  it("sends both ends under their names and marks what lies between", async () => {
    render(
      <form aria-label="Formular">
        <DatePeriod
          from={{ label: "Von", name: "von", defaultValue: "2027-02-10" }}
          to={{ label: "Bis", name: "bis" }}
        />
      </form>,
    );
    await open("Bis");
    // Without a value of its own it opens where the period begins.
    expect(month()).toContain("Februar 2027");
    type("12.2.");
    const isMarked = (name: RegExp) =>
      /bg-accent/.test(day(name).getAttribute("class")!);
    expect(isMarked(/ 9\. Februar/)).toBe(false);
    expect(isMarked(/11\. Februar/)).toBe(true);
    expect(isMarked(/13\. Februar/)).toBe(false);
    press("Enter");
    // An end before the beginning is up to whoever takes it.
    await open("Von");
    type("20.2.2027");
    press("Enter");
    expect(Object.fromEntries(new FormData(form()))).toEqual({
      von: "2027-02-20",
      bis: "2027-02-12",
    });
  });
});

describe("TimeField", () => {
  const time = () => screen.getByLabelText<HTMLInputElement>("Zeit");

  it("takes a time with Enter and on leaving, and takes back with Escape", () => {
    const onForm = vi.fn();
    render(
      <form aria-label="Formular" onChange={onForm}>
        <TimeField label="Zeit" name="zeit" />
        <button type="button">Weiter</button>
      </form>,
    );
    const sent = () => new FormData(form()).get("zeit");
    act(() => time().focus());
    fireEvent.change(time(), { target: { value: "930" } });
    expect(onForm).not.toHaveBeenCalled();
    act(() => press("Enter"));
    expect(sent()).toBe("09:30");
    expect(time().value).toBe("09:30");
    expect(onForm).toHaveBeenCalledOnce();

    fireEvent.change(time(), { target: { value: "25:00" } });
    act(() => screen.getByText("Weiter").focus());
    expect(sent()).toBe("");
    expect(time().value).toBe("25:00");
    expect(form().checkValidity()).toBe(false);
    expect(screen.getByRole("alert").textContent).toContain("keine Uhrzeit");
    act(() => time().focus());
    act(() => press("Escape"));
    expect(sent()).toBe("09:30");
    expect(form().checkValidity()).toBe(true);

    fireEvent.change(time(), { target: { value: "" } });
    act(() => screen.getByText("Weiter").focus());
    expect(sent()).toBe("");
    expect(form().checkValidity()).toBe(true);
  });
});

describe("before the calendar is loaded", () => {
  it("already reads what is typed", async () => {
    vi.resetModules();
    const { DateField } = await import("./date-field");
    render(<DateField label="Tag" />);
    fireEvent.click(trigger());
    expect(screen.queryByRole("grid")).toBeNull();
    screen.getByText("Wird geladen…");
    type("24.2.");
    press("Enter");
    expect(valueOf()).toBe("2027-02-24");
    await act(async () => {});
  });
});
