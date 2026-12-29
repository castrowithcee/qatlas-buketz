// @vitest-environment happy-dom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import type { FormField } from "@/lib/apps";
import { dropUnsent } from "../use-save";
import type { FormGuard, OwnEntries, OwnEntry, SendAnswer } from "./answers";
import { PublicEntryForm } from "./public-entry-form";

beforeAll(() => {
  HTMLDialogElement.prototype.showModal ??= function () {
    this.open = true;
  };
});
const FIELDS: FormField[] = [
  { fieldId: "n", name: "Name", type: "text", required: true },
  { fieldId: "c", name: "Personen", type: "number" },
  { fieldId: "w", name: "Wein", type: "link", multiple: false },
];
const SECRET = "geheim";
const link = { secret: SECRET, until: "2026-05-15T10:00:00.000Z" };
const entryOf = (values: OwnEntry["values"], state = "s1"): OwnEntry => ({
  ...{ values, state, until: link.until, closed: false },
});
const entry = entryOf({
  ...{ n: "Clara", c: 2, w: [{ id: "w1", name: "Riesling" }] },
});

const read = vi.fn<OwnEntries["read"]>();
const change = vi.fn<OwnEntries["change"]>();
const send = vi.fn<() => Promise<SendAnswer>>();
const onSent = vi.fn();
const guardOf = (proof: string): FormGuard => ({
  ...{ get: async () => ({ status: "ready", proof }), drop: vi.fn() },
  Room: () => <p>{`Platz für ${proof}`}</p>,
});
const guard = guardOf("p");
const own: OwnEntries = {
  ...{ guard: guardOf("q"), read, change },
  addressOf: (secret) => `http://app.test/a/x#${secret}`,
};
const shown = (arrived: { secret: string } | null = null) => (
  <PublicEntryForm
    {...{ title: "Anmeldung", fields: FIELDS, account: null, guard, send }}
    draftKey="ohne-konto:x:"
    choices={async () => ({ data: [], more: false })}
    {...{ own, arrived, onSent }}
  />
);

beforeEach(() => {
  vi.resetAllMocks();
  read.mockResolvedValue({ status: "ok", entry });
  send.mockResolvedValue({ status: "sent", editLink: link });
  change.mockResolvedValue({ status: "sent" });
});
afterEach(() => {
  cleanup();
  dropUnsent();
});

const name = () =>
  screen.getByRole<HTMLTextAreaElement>("textbox", { name: /^Name/ });
const count = () =>
  screen.getByRole<HTMLInputElement>("spinbutton", { name: "Personen" });
const press = (label: string) =>
  fireEvent.click(screen.getByRole("button", { name: label }));
const enter = (input: HTMLElement, value: string) =>
  fireEvent.change(input, { target: { value } });
const editing = () =>
  screen.findByRole("button", { name: "Änderungen speichern" });

it("shows the link once something was sent, and opens what that was", async () => {
  render(shown());
  enter(name(), "Clara");
  fireEvent.submit(name().form!);
  const copy = await screen.findByRole("button", { name: "Link kopieren" });
  await waitFor(() => expect(document.activeElement).toBe(copy));
  expect(screen.getByTestId("edit-link").textContent).toBe(
    `http://app.test/a/x#${SECRET}`,
  );
  expect(screen.getByText(/noch ändern, bis zum 15\. Mai 2026/)).toBeTruthy();
  expect(screen.getAllByText("Danke, wir haben deine Angaben.")).toHaveLength(
    2,
  );
  expect(onSent).toHaveBeenCalledOnce();

  press("Meine Angaben ändern");
  await editing();
  expect(read).toHaveBeenCalledExactlyOnceWith(SECRET);
  expect(name().value).toBe("Clara");
  expect(count().value).toBe("2");
  expect(screen.getByText("Riesling")).toBeTruthy();
  await waitFor(() =>
    expect(document.activeElement).toBe(
      screen.getByRole("region", { name: "Anmeldung" }),
    ),
  );
  enter(count(), "3");
  press("Änderungen speichern");
  await screen.findByRole("button", { name: "Link kopieren" });
  expect(change).toHaveBeenCalledExactlyOnceWith(
    SECRET,
    { state: "s1", values: { n: "Clara", c: 3, w: ["w1"] } },
    expect.any(String),
    { proof: "q", trap: "" },
  );
  expect(
    screen.getAllByText("Deine Änderungen sind gespeichert.").length,
  ).toBeGreaterThan(0);
  expect(onSent).toHaveBeenCalledTimes(2);

  press("Noch etwas eintragen");
  expect(name().value).toBe("");
  await waitFor(() => expect(document.activeElement).toBe(name()));
  // Nothing of what was opened is left for whoever comes next, neither the secret nor the values.
  expect(JSON.stringify({ ...sessionStorage })).not.toMatch(/geheim|Clara/);
});

it("has room beside its button for what a person may have to do, each form for its own proof", async () => {
  render(shown());
  const roomBeside = (button: string, proof: string) => {
    const form = screen.getByRole("button", { name: button }).closest("form")!;
    expect(within(form).getByText(`Platz für ${proof}`)).toBeTruthy();
    expect(screen.getAllByText(/^Platz für/)).toHaveLength(1);
  };
  roomBeside("Absenden", "p");
  enter(name(), "Clara");
  fireEvent.submit(name().form!);
  await screen.findByRole("button", { name: "Meine Angaben ändern" });
  expect(screen.queryByText(/^Platz für/)).toBeNull();
  press("Meine Angaben ändern");
  await editing();
  roomBeside("Änderungen speichern", "q");
});

it("opens what the address has brought, and changes nothing without being told to", async () => {
  const { rerender } = render(shown());
  rerender(shown({ secret: SECRET }));
  await editing();
  enter(name(), "Yves");
  press("Abbrechen");
  await screen.findByRole("button", { name: "Meine Angaben ändern" });
  expect(change).not.toHaveBeenCalled();
  expect(onSent).not.toHaveBeenCalled();
});

it("says so when a link opens nothing, and leaves the form for something new", async () => {
  read.mockResolvedValue({ status: "gone" });
  const { rerender } = render(shown({ secret: "x" }));
  expect((await screen.findByRole("alert")).textContent).toMatch(
    /gilt nicht oder nicht mehr.*neu ausfüllen/,
  );
  expect(name().value).toBe("");
  expect(screen.getByRole("button", { name: "Absenden" })).toBeTruthy();
  expect(document.body.textContent).not.toContain(SECRET);

  read.mockRejectedValueOnce(new Error(SECRET));
  rerender(shown({ secret: SECRET }));
  await waitFor(() =>
    expect(screen.getByRole("alert").textContent).toContain("keine Antwort"),
  );
  expect(document.body.textContent).not.toContain(SECRET);
  read.mockResolvedValue({ status: "ok", entry });
  press("Erneut versuchen");
  await editing();
});

it("tells of what others have changed meanwhile, and keeps what was entered", async () => {
  change
    .mockResolvedValueOnce({
      status: "conflict",
      entry: entryOf({ n: "Clara Henning", c: 4 }, "s2"),
    })
    .mockResolvedValueOnce({ status: "sent" });
  render(shown({ secret: SECRET }));
  await editing();
  enter(count(), "3");
  press("Änderungen speichern");
  expect((await screen.findByRole("alert")).textContent).toContain(
    "inzwischen geändert",
  );
  expect(name().value).toBe("Clara Henning");
  expect(count().value).toBe("3");
  expect(screen.getByText("Jetzt gespeichert: 4")).toBeTruthy();
  expect(screen.queryByText("Riesling")).toBeNull();
  press("Änderungen speichern");
  await screen.findByRole("button", { name: "Link kopieren" });
  expect(change.mock.lastCall![1]).toEqual({
    ...{ state: "s2", values: { n: "Clara Henning", c: 3 } },
  });
  expect(change.mock.calls[1]![2]).not.toBe(change.mock.calls[0]![2]);
});

it("repeats the very same request after an answer that got lost", async () => {
  change.mockRejectedValueOnce(new Error("offline"));
  render(shown({ secret: SECRET }));
  await editing();
  enter(count(), "3");
  press("Änderungen speichern");
  expect((await screen.findByRole("alert")).textContent).toContain(
    "abgebrochen",
  );
  press("Änderungen speichern");
  await screen.findByRole("button", { name: "Link kopieren" });
  expect(change.mock.calls[1]).toEqual(change.mock.calls[0]);
});

it.each([
  [{ status: "invalid", fieldId: "n" }, /Name:/],
  [{ status: "invalid", fieldId: "x" }, /fragt inzwischen etwas anderes ab/],
  [{ status: "gone" }, /über diesen Link nicht mehr ändern/],
  [{ status: "closed" }, /Gerade lassen sich deine Angaben nicht ändern/],
  [{ status: "full" }, /keine Änderungen mehr an/],
  [{ status: "later", seconds: 500 }, /Warte 9 Minuten/],
] as [SendAnswer, RegExp][])(
  "says why a change is not taken, and keeps it: %o",
  async (answer, said) => {
    change.mockResolvedValue(answer);
    render(shown({ secret: SECRET }));
    await editing();
    enter(count(), "3");
    press("Änderungen speichern");
    expect((await screen.findByRole("alert")).textContent).toMatch(said);
    expect(count().value).toBe("3");
  },
);

it("checks what is required, and only shows what cannot be changed now", async () => {
  const { unmount } = render(shown({ secret: SECRET }));
  await editing();
  enter(name(), "");
  press("Änderungen speichern");
  expect(name().getAttribute("aria-invalid")).toBe("true");
  expect(change).not.toHaveBeenCalled();
  unmount();
  read.mockResolvedValue({ status: "ok", entry: { ...entry, closed: true } });
  render(shown({ secret: SECRET }));
  await screen.findByRole("button", { name: "Schließen" });
  expect(name().value).toBe("Clara");
  expect(name().closest("fieldset")!.disabled).toBe(true);
  expect(
    screen.queryByRole("button", { name: "Änderungen speichern" }),
  ).toBeNull();
});
