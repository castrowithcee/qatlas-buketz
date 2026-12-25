// @vitest-environment happy-dom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { FormField } from "@/lib/apps";
import { dropUnsent } from "../use-save";
import type { SendAnswer } from "./answers";
import { EntryForm } from "./entry-form";

beforeAll(() => {
  HTMLDialogElement.prototype.showModal ??= function () {
    this.open = true;
  };
});
afterEach(() => {
  cleanup();
  dropUnsent();
});

const FIELDS: FormField[] = [
  { fieldId: "n", name: "Nummer", type: "text", required: true },
  { fieldId: "m", name: "Menge", type: "number" },
];
type Send = (
  values: Record<string, unknown>,
  key: string,
) => Promise<SendAnswer>;

const sending = (...answers: (SendAnswer | Error)[]) => {
  const send = vi.fn<Send>();
  for (const answer of answers) {
    if (answer instanceof Error) send.mockRejectedValueOnce(answer);
    else send.mockResolvedValueOnce(answer);
  }
  return send;
};
const form = (send?: Send, more: object = {}) => (
  <EntryForm
    title="Neue Bestellung"
    fields={FIELDS}
    account={{ id: "me", name: "Jana" }}
    draftKey="me:app:a:page:p:b:form:"
    send={send}
    {...more}
  />
);
const number = () =>
  screen.getByRole<HTMLTextAreaElement>("textbox", { name: /^Nummer/ });
const type = (value: string) =>
  fireEvent.change(number(), { target: { value } });
const submit = (name = "Absenden") =>
  fireEvent.click(screen.getByRole("button", { name }));
const sent = () =>
  screen.findByRole("button", { name: "Weiteren Eintrag erfassen" });

describe("sending a form", () => {
  it("asks for what is required before it sends, and leads there", () => {
    const send = sending();
    render(form(send));
    submit();
    expect(number().getAttribute("aria-invalid")).toBe("true");
    expect(document.activeElement).toBe(number());
    expect(send).not.toHaveBeenCalled();
  });

  it("sends once for a double click, only what was filled in, and thanks", async () => {
    const send = sending({ status: "sent" });
    const onSent = vi.fn();
    render(form(send, { thanks: "Danke dir.", onSent }));
    type("B-1");
    submit();
    fireEvent.submit(number().form!);
    await sent();
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]![0]).toEqual({ n: "B-1" });
    expect(screen.getByRole("status").textContent).toBe("Danke dir.");
    expect(onSent).toHaveBeenCalled();
    fireEvent.click(
      screen.getByRole("button", { name: "Weiteren Eintrag erfassen" }),
    );
    expect(number().value).toBe("");
  });

  it("keeps the input across a lost answer and shown again, and repeats with the same key", async () => {
    const send = sending(new Error("offline"), { status: "sent" });
    const first = render(form(send));
    type("B-1");
    submit();
    await screen.findByRole("button", { name: "Erneut senden" });
    first.unmount();
    render(form(send));
    expect(number().value).toBe("B-1");
    submit("Erneut senden");
    await sent();
    expect(send.mock.calls[1]).toEqual(send.mock.calls[0]);
  });

  it("settles the unanswered request before anything that was changed since", async () => {
    const send = sending(new Error("offline"), { status: "sent" });
    render(form(send));
    type("B-l");
    submit();
    await screen.findByRole("button", { name: "Erneut senden" });
    type("B-1");
    submit("Erneut senden");
    await screen.findByRole("button", { name: "Als weiteren Eintrag senden" });
    // Only the old one went out again, with its key: at most one entry.
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[1]).toEqual(send.mock.calls[0]);
    expect(number().value).toBe("B-1");
  });

  it("sends a change with a new key once the old request is refused", async () => {
    const send = sending(
      new Error("offline"),
      { status: "invalid", fieldId: "n" },
      { status: "sent" },
    );
    render(form(send));
    type("x");
    submit();
    await screen.findByRole("button", { name: "Erneut senden" });
    type("B-1");
    submit("Erneut senden");
    await sent();
    expect(send.mock.calls[2]![0]).toEqual({ n: "B-1" });
    expect(send.mock.calls[2]![1]).not.toBe(send.mock.calls[0]![1]);
  });

  it("shows what the server does not take at its field", async () => {
    render(form(sending({ status: "invalid", fieldId: "n" })));
    type("B-1");
    submit();
    await waitFor(() =>
      expect(number().getAttribute("aria-invalid")).toBe("true"),
    );
    expect(document.activeElement).toBe(number());
  });

  it("loses nothing when it is refused while being filled in", async () => {
    render(form(sending({ status: "refused" })));
    type("B-1");
    submit();
    await screen.findByText(/Du darfst dieses Formular nicht absenden/);
    expect(number().value).toBe("B-1");
  });

  it.each([
    ["closed", { closed: true }, /lässt sich gerade nicht absenden/],
    ["locked", { lockedNote: "Nur gelesen." }, /Nur gelesen/],
  ])("is only shown when it is %s", (_name, more, note) => {
    render(form(_name === "closed" ? sending() : undefined, more));
    expect(number().closest("fieldset")!.disabled).toBe(true);
    expect(screen.getByText(note)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Absenden" })).toBeNull();
  });

  it("searches for what a link can be set to", async () => {
    const send = sending({ status: "sent" });
    const choices = vi.fn(async () => ({
      data: [{ id: "e1", name: "Riesling" }],
      more: false,
    }));
    render(
      form(send, {
        choices,
        fields: [{ fieldId: "w", name: "Wein", type: "link", required: true }],
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Wein auswählen" }));
    fireEvent.click(await screen.findByRole("button", { name: "Riesling" }));
    submit();
    await sent();
    expect(send.mock.calls[0]![0]).toEqual({ w: ["e1"] });
  });
});
