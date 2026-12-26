// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { FormField } from "@/lib/apps";
import { TRAP_FIELD } from "@/lib/bot-protection/challenge";
import { dropUnsent } from "../use-save";
import type { FormGuard, FormProof, SendAnswer } from "./answers";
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
  proof?: FormProof,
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

describe("sending a form without an account", () => {
  type Got = Awaited<ReturnType<FormGuard["get"]>>;
  /** Hands out p1, p2 and so on, one until it is dropped. */
  function guarding(...others: Got[]) {
    let at = 1;
    const get = vi.fn(
      async (): Promise<Got> =>
        others.shift() ?? { status: "ready", proof: `p${at}` },
    );
    return { get, drop: vi.fn(() => void at++) };
  }
  const open = (send: Send, guard = guarding(), more: object = {}) => {
    const shown = render(form(send, { guard, account: null, ...more }));
    fireEvent.focus(number());
    return { ...shown, guard };
  };
  const trap = () =>
    document.querySelector<HTMLInputElement>(`[name=${TRAP_FIELD}]`)!;

  it("gets ready once somebody begins, thanks and begins anew", async () => {
    const send = sending({ status: "sent" }, { status: "sent" });
    const { guard } = open(send);
    fireEvent.focus(number());
    expect(guard.get).toHaveBeenCalledTimes(1);
    type("B-1");
    submit();
    const again = await screen.findByRole("button", {
      name: "Noch etwas eintragen",
    });
    expect(screen.getByRole("status").textContent).toBe(
      "Danke, wir haben deine Angaben.",
    );
    expect(send.mock.calls[0]).toEqual([
      { n: "B-1" },
      expect.any(String),
      { proof: "p1", trap: "" },
    ]);
    fireEvent.click(again);
    expect(document.activeElement).toBe(number());
    expect(number().value).toBe("");
    type("B-2");
    submit();
    await screen.findByRole("button", { name: "Noch etwas eintragen" });
    expect(send.mock.calls[1]![2]!.proof).toBe("p2");
    expect(send.mock.calls[1]![1]).not.toBe(send.mock.calls[0]![1]);
  });

  it("hides the input that only programs fill in, and sends it along", async () => {
    const send = sending({ status: "sent" });
    open(send);
    expect(trap().tabIndex).toBe(-1);
    expect(trap().autocomplete).toBe("off");
    expect(trap().closest("[aria-hidden=true]")).toBeTruthy();
    expect(screen.getAllByRole("textbox")).not.toContain(trap());
    type("B-1");
    fireEvent.change(trap(), { target: { value: "http://x" } });
    submit();
    await waitFor(() => expect(send).toHaveBeenCalled());
    expect(send.mock.calls[0]![2]!.trap).toBe("http://x");
  });

  it("repeats the same request with the same proof, also shown again", async () => {
    const send = sending(new Error("offline"), { status: "sent" });
    const first = open(send);
    type("B-1");
    submit();
    await screen.findByRole("button", { name: "Erneut senden" });
    first.unmount();
    open(send, guarding({ status: "ready", proof: "other" }));
    submit("Erneut senden");
    await screen.findByRole("button", { name: "Noch etwas eintragen" });
    expect(send.mock.calls[1]).toEqual(send.mock.calls[0]);
  });

  it("gets another proof by itself when the first one is over", async () => {
    const send = sending({ status: "expired" }, { status: "sent" });
    open(send);
    type("B-1");
    submit();
    await screen.findByRole("button", { name: "Noch etwas eintragen" });
    const [first, second] = send.mock.calls;
    expect(second![0]).toEqual(first![0]);
    expect(second![1]).not.toBe(first![1]);
    expect(second![2]!.proof).toBe("p2");
  });

  it("keeps the proof when a value is refused", async () => {
    const send = sending(
      { status: "invalid", fieldId: "n" },
      { status: "sent" },
    );
    const { guard } = open(send);
    type("B-1");
    submit();
    await waitFor(() =>
      expect(number().getAttribute("aria-invalid")).toBe("true"),
    );
    expect(guard.drop).not.toHaveBeenCalled();
    type("B-2");
    submit();
    await screen.findByRole("button", { name: "Noch etwas eintragen" });
    expect(send.mock.calls[1]![2]!.proof).toBe("p1");
  });

  it.each([
    [{ status: "later", seconds: 500 }, /Warte 9 Minuten/],
    [{ status: "full" }, /Heute nimmt dieses Formular nichts mehr an/],
    [{ status: "closed" }, /lässt sich gerade nicht absenden/],
    [{ status: "gone" }, /gibt es hier nicht mehr/],
    [{ status: "too_large" }, /zusammen zu lang/],
  ] as [SendAnswer, RegExp][])(
    "says what is wrong and keeps the input: %o",
    async (answer, said) => {
      open(sending(answer));
      type("B-1");
      submit();
      const alert = await screen.findByRole("alert");
      expect(alert.textContent).toMatch(said);
      expect(alert.textContent).not.toContain("Anmeldung");
      expect(number().value).toBe("B-1");
      expect(screen.getByRole("button", { name: "Absenden" })).toBeTruthy();
    },
  );

  it("says so before it is filled in when nothing more is taken today", async () => {
    const send = sending();
    open(send, guarding({ status: "full" }));
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Heute nimmt dieses Formular nichts mehr an.",
    );
    expect(send).not.toHaveBeenCalled();
  });

  it("sends nothing without a connection, and tells whoever has to wait", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const send = sending({ status: "sent" });
      let fail = () => {};
      const get = vi.fn(
        () =>
          new Promise<Got>((_, reject) => (fail = () => reject(new Error()))),
      );
      open(send, { get, drop: vi.fn() });
      type("B-1");
      submit();
      const status = document.querySelector(".sr-only[role=status]")!;
      expect(status.textContent).toBe("");
      await act(() => vi.advanceTimersByTimeAsync(1_100));
      expect(status.textContent).toContain("Einen Moment");
      fail();
      expect((await screen.findByRole("alert")).textContent).toContain(
        "keine Verbindung",
      );
      expect(status.textContent).toBe("");
      expect(send).not.toHaveBeenCalled();
      expect(number().value).toBe("B-1");
    } finally {
      vi.useRealTimers();
    }
  });
});
