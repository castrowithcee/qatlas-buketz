// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { EmbeddedForm } from "@/app/(app)/workspaces/[id]/bases/[baseId]/einbettung/request";
import type { ShownButton } from "@/lib/bases";
import { offerUndo } from "../undo";
import { dropUnsent } from "../use-save";
import { ButtonView } from "./button-view";
import { FormView } from "./form-view";
import { PartView } from "./part-view";

const server = vi.hoisted(() => ({
  form: vi.fn(),
  button: vi.fn(),
  press: vi.fn(),
  run: vi.fn(),
}));
vi.mock("../undo", () => ({ offerUndo: vi.fn() }));
vi.mock("./page-form-sheet", () => ({
  PageFormSheet: ({ onDone }: { onDone: (id: string) => void }) => (
    <button onClick={() => onDone("new")}>Gespeichert</button>
  ),
}));
vi.mock(
  "@/app/(app)/workspaces/[id]/bases/[baseId]/einbettung/request",
  () => ({ fetchForm: server.form, fetchButton: server.button }),
);
vi.mock(
  "@/app/(app)/workspaces/[id]/bases/[baseId]/einbettung/part-actions",
  () => ({}),
);
vi.mock(
  "@/app/(app)/workspaces/[id]/bases/[baseId]/tabellen/[tableId]/link-actions",
  () => ({ searchLinksAction: vi.fn() }),
);
vi.mock(
  "@/app/(app)/workspaces/[id]/bases/[baseId]/tabellen/[tableId]/button-actions",
  () => ({ pressButtonAction: server.press, buttonRunAction: server.run }),
);

const base = {
  ...{ id: "b", workspaceId: "w", name: "Lager" },
  protection: "none" as const,
};
const shown: EmbeddedForm = {
  ...{ base, table: { id: "t", name: "Bestellungen" }, version: 1, gaps: [] },
  form: {
    title: "Neue Bestellung",
    fields: [
      { fieldId: "n", name: "Nummer", type: "text", required: true },
      { fieldId: "m", name: "Menge", type: "number" },
    ],
  },
  ...{ canSend: true, canChange: true, accountId: "me" },
};
const request = vi.fn<typeof fetch>();
beforeEach(() => vi.stubGlobal("fetch", request));
afterEach(() => {
  cleanup();
  dropUnsent();
  vi.unstubAllGlobals();
  request.mockReset();
  vi.mocked(offerUndo).mockClear();
  for (const one of Object.values(server)) one.mockReset();
});

const form = (more: Partial<Parameters<typeof FormView>[0]> = {}) => (
  <FormView
    {...{ workspaceId: "w", pageId: "p", baseId: "b", formId: "f" }}
    {...{ name: "Lager", isPageLocked: false, round: 0 }}
    {...more}
  />
);
const number = () =>
  screen.findByRole<HTMLTextAreaElement>("textbox", { name: /^Nummer/ });

it("sends a form once, and keeps what is entered when the block is drawn anew", async () => {
  server.form.mockResolvedValue(shown);
  const { rerender, unmount } = render(form());
  fireEvent.change(await number(), { target: { value: "B-1" } });
  // Somebody changed something of the base.
  rerender(form({ round: 1 }));
  await waitFor(() => expect(server.form).toHaveBeenCalledTimes(2));
  expect((await number()).value).toBe("B-1");
  // The editor makes a new element for the block.
  unmount();
  render(form());
  expect((await number()).value).toBe("B-1");

  request.mockResolvedValue(new Response(null, { status: 204 }));
  fireEvent.click(screen.getByRole("button", { name: "Absenden" }));
  await screen.findByRole("button", { name: "Weiteren Eintrag erfassen" });
  expect(request).toHaveBeenCalledTimes(1);
  const [path, asked] = request.mock.lastCall!;
  expect(path).toBe("/api/v1/pages/p/base-forms/f/submissions");
  expect(asked!.body).toBe('{"values":{"n":"B-1"}}');
});

it("only shows the form to who reads the base, and nothing without a right to see it", async () => {
  server.form.mockResolvedValue({ ...shown, canSend: false, canChange: false });
  render(form({ onChange: vi.fn() }));
  expect((await number()).closest("fieldset")!.disabled).toBe(true);
  expect(screen.getByText(/musst du diese Base bearbeiten/)).toBeTruthy();
  expect(screen.queryByRole("button")).toBeNull();
  cleanup();
  server.form.mockResolvedValue(null);
  render(form());
  expect(await screen.findByText("Formular: Keine Berechtigung")).toBeTruthy();
});

it("tells who can change the form what it lacks, and names the form that was made of a copy", async () => {
  server.form.mockResolvedValue({
    ...shown,
    form: { ...shown.form!, closed: true },
    gaps: [
      {
        ...{ pageId: "page", blockId: "form", part: "required", id: "x" },
        reason: "missing",
      },
    ],
  });
  const onChange = vi.fn();
  const { rerender } = render(form({ onChange }));
  expect(await screen.findByText(/fehlt ein Pflichtfeld/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Formular einstellen" }));
  fireEvent.click(screen.getByRole("button", { name: "Gespeichert" }));
  expect(onChange).toHaveBeenCalledWith("new");
  rerender(form({ onChange, isPageLocked: true }));
  expect(screen.queryByRole("button")).toBeNull();
});

const wine: ShownButton = {
  ...{ base, tableId: "t", entry: { id: "e", name: "Riesling" } },
  ...{ usable: true, canPress: true },
};
const button = () => (
  <ButtonView
    {...{ workspaceId: "w", baseId: "b", name: "Lager" }}
    button={{ fieldId: "f", entryId: "e", label: "Inventur anstoßen" }}
    isPageLocked={false}
    round={0}
  />
);
const pressed = () => screen.getByRole("button", { name: "Inventur anstoßen" });
const told = () => vi.mocked(offerUndo).mock.calls.at(-1)?.[0]?.text;

it("presses the button of the base for its entry", async () => {
  server.button.mockResolvedValue(wine);
  server.press.mockResolvedValue({ status: "pressed", runId: "r" });
  server.run.mockResolvedValue({ status: "done", reason: null });
  render(button());
  await waitFor(() =>
    expect(pressed().getAttribute("aria-disabled")).toBeNull(),
  );
  fireEvent.click(pressed());
  fireEvent.click(pressed());
  await waitFor(() =>
    expect(told()).toBe("„Inventur anstoßen“: Regel ausgeführt"),
  );
  expect(server.press).toHaveBeenCalledTimes(1);
  expect(server.press).toHaveBeenCalledWith({
    ...{ baseId: "b", tableId: "t", entryId: "e", fieldId: "f" },
  });
});

it.each<[Partial<ShownButton>, RegExp]>([
  [{ canPress: false }, /bearbeiten dürfen/],
  [
    { canPress: false, base: { ...base, protection: "locked" } },
    /Base ist gesperrt/,
  ],
  [{ usable: false }, /keine Regel aktiv/],
  [{ entry: null }, /gibt es nicht mehr/],
  [{ tableId: null, entry: null }, /gibt es nicht mehr/],
])("says why a button does nothing: %j", async (more, reason) => {
  server.button.mockResolvedValue({ ...wine, ...more });
  render(button());
  expect(await screen.findByText(reason)).toBeTruthy();
  await act(async () => void fireEvent.click(pressed()));
  expect(told()).toMatch(reason);
  expect(server.press).not.toHaveBeenCalled();
});

it("draws the part that the block names", async () => {
  server.form.mockResolvedValue(shown);
  const block = {
    ...{ workspaceId: "w", pageId: "p", baseId: "b", name: "Lager" },
    ...{ isPageLocked: false, round: 0 },
  };
  render(<PartView {...block} part={{ type: "form", formId: "f" }} />);
  expect(
    await screen.findByRole("group", { name: "Formular: Neue Bestellung" }),
  ).toBeTruthy();
});
