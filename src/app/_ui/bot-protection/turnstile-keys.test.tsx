// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import type { ComponentProps } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { WrongTurnstileKeys } from "@/lib/bot-protection";
import {
  solveTurnstile,
  WidgetError,
  type WidgetProblem,
} from "@/lib/bot-protection/widget";
import type * as Widget from "@/lib/bot-protection/widget";
import { conflictOf, REMOVED, SAVED, wrongKeys } from "./keys-text";
import { useOwnDocument } from "./own-document";
import { TurnstileKeys } from "./turnstile-keys";

vi.mock("@/lib/bot-protection/widget", async (original) => ({
  ...(await original<typeof Widget>()),
  solveTurnstile: vi.fn(),
}));
vi.mock("./own-document", () => ({ useOwnDocument: vi.fn() }));

const HOST = "qatlas-one.example";
const KEPT = { siteKey: "0x4AAA", isTest: false };
const save = vi.fn<ComponentProps<typeof TurnstileKeys>["save"]>();
const remove = vi.fn<ComponentProps<typeof TurnstileKeys>["remove"]>();
const keysOf = (
  keys: ComponentProps<typeof TurnstileKeys>["info"]["keys"],
  version: string | null = "1",
) => (
  <TurnstileKeys
    info={{ keys, hostname: HOST, action: "act" }}
    {...{ version, save, remove }}
    reach="Er gilt für alle Apps."
    loss="Ab sofort schützt Qatlas One selbst."
  />
);
const site = () => screen.getByLabelText<HTMLInputElement>("Websiteschlüssel");
const secret = () =>
  screen.getByLabelText<HTMLInputElement>("Geheimer Schlüssel");
const button = (name: string) => screen.getByRole("button", { name });
const press = (name: string) => act(async () => fireEvent.click(button(name)));
async function enter(key = "0x4AAA", hidden = "geheim-1") {
  fireEvent.input(site(), { target: { value: key } });
  fireEvent.input(secret(), { target: { value: hidden } });
  await act(async () => void fireEvent.submit(site().form!));
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(useOwnDocument).mockReturnValue(true);
  vi.mocked(solveTurnstile).mockResolvedValue("token");
  save.mockResolvedValue(SAVED);
  remove.mockResolvedValue(REMOVED);
});
afterEach(cleanup);

it("tries the keys out and keeps nothing of the secret", async () => {
  const { rerender, container } = render(keysOf(null));
  expect(screen.getByText(HOST)).toBeTruthy();
  await enter(" 0x4AAA ");
  expect(vi.mocked(solveTurnstile).mock.calls[0]![0]).toEqual({
    ...{ siteKey: "0x4AAA", action: "act" },
  });
  expect(save).toHaveBeenCalledExactlyOnceWith(
    { siteKey: "0x4AAA", secret: "geheim-1", token: "token" },
    "1",
  );
  expect(secret().value).toBe("");
  rerender(keysOf(KEPT, "2"));
  expect(screen.queryByLabelText("Geheimer Schlüssel")).toBeNull();
  expect(container.innerHTML).toContain("0x4AAA");
  expect(container.innerHTML).not.toContain("geheim-1");
  expect(screen.getByRole("status").textContent).toBe(SAVED.message);
  expect(document.activeElement).toBe(container.firstElementChild);
  expect(screen.queryByText(/Testschlüssel/)).toBeNull();
  rerender(keysOf({ ...KEPT, isTest: true }, "2"));
  expect(screen.getByText(/Testschlüssel/)).toBeTruthy();
});

it.each<[WidgetProblem, RegExp]>([
  ["blocked", /Werbeblocker/],
  ["silent", /antwortet deinem Browser nicht/],
  ["site_key", /kennt den Websiteschlüssel nicht/],
  ["hostname", new RegExp(HOST)],
  ["failed", /nicht bestätigt/],
])("says what is wrong when the widget is %s", async (problem, said) => {
  vi.mocked(solveTurnstile).mockRejectedValue(new WidgetError(problem));
  render(keysOf(null));
  await enter();
  expect(screen.getByRole("alert").textContent).toMatch(said);
  expect(save).not.toHaveBeenCalled();
  expect([site().value, secret().value]).toEqual(["0x4AAA", "geheim-1"]);
});

it.each<[WrongTurnstileKeys["status"], RegExp]>([
  ["wrong_secret", /kennt den geheimen Schlüssel nicht/],
  ["mismatch", /nicht zum selben Widget/],
  ["expired_token", /zu lange gedauert/],
  ["unavailable", /keine Antwort/],
  ["invalid", /keine Schlüssel von Cloudflare/],
])("says what is wrong when the server finds %s", async (status, said) => {
  save.mockResolvedValue(wrongKeys(status, HOST));
  render(keysOf(null));
  await enter();
  expect(screen.getByRole("alert").textContent).toMatch(said);
  expect(secret().value).toBe("geheim-1");
  save.mockRejectedValue(new Error("offline"));
  await enter();
  expect(screen.getByRole("alert").textContent).toMatch(/Keine Antwort/);
});

it("replaces keys only on purpose, and not those of somebody else unnoticed", async () => {
  const { rerender } = render(keysOf(KEPT, "3"));
  await press("Ersetzen");
  await press("Abbrechen");
  expect(button("Ersetzen")).toBeTruthy();
  await press("Ersetzen");
  // Somebody else is faster, which the page shows by itself.
  rerender(keysOf({ siteKey: "0x4BBB", isTest: false }, "4"));
  save.mockResolvedValueOnce(conflictOf("4"));
  await enter("0x4CCC");
  expect(save.mock.lastCall![1]).toBe("3");
  expect(screen.getByRole("alert").textContent).toMatch(/inzwischen geändert/);
  expect(site().value).toBe("0x4CCC");
  await enter("0x4CCC");
  expect(save.mock.lastCall![1]).toBe("4");
});

it("keeps what is entered as the first keys when others appear", async () => {
  const { rerender } = render(keysOf(null, "1"));
  fireEvent.input(site(), { target: { value: "0x4CCC" } });
  rerender(keysOf(KEPT, "2"));
  expect(site().value).toBe("0x4CCC");
  await enter("0x4CCC");
  expect(save.mock.lastCall![1]).toBe("1");
});

it("asks before it removes them", async () => {
  render(keysOf(KEPT, "3"));
  await press("Entfernen");
  const asked = within(
    screen.getByRole("dialog", { name: "Schlüssel entfernen?" }),
  );
  expect(asked.getByText(/Ab sofort schützt Qatlas One selbst/)).toBeTruthy();
  expect(remove).not.toHaveBeenCalled();
  await act(async () =>
    fireEvent.click(asked.getByRole("button", { name: "Entfernen" })),
  );
  expect(remove).toHaveBeenCalledExactlyOnceWith("3");
  expect(screen.getByText(REMOVED.message)).toBeTruthy();
});

it("ends the widget with the page and when it is called off", async () => {
  let signal: AbortSignal;
  let ask: (isAsking: boolean) => void;
  vi.mocked(solveTurnstile).mockImplementation(
    (_keys, _box, options) =>
      new Promise((_, reject) => {
        ({ signal, onAsk: ask } = options);
        signal.addEventListener("abort", () => reject(signal.reason));
      }),
  );
  const { unmount } = render(keysOf(KEPT));
  await press("Ersetzen");
  await enter();
  expect(button("Wird geprüft …").getAttribute("aria-busy")).toBe("true");
  act(() => ask(true));
  expect(
    screen.getByRole("group", { name: "Prüfung von Cloudflare" }),
  ).toBeTruthy();
  await press("Abbrechen");
  expect(signal!.aborted).toBe(true);
  expect(screen.queryByRole("alert")).toBeNull();
  await press("Ersetzen");
  await enter();
  expect(signal!.aborted).toBe(false);
  unmount();
  expect(signal!.aborted).toBe(true);
  expect(save).not.toHaveBeenCalled();
});

it("takes nothing before the page has its own document", () => {
  vi.mocked(useOwnDocument).mockReturnValue(false);
  render(keysOf(null));
  expect(site().readOnly && secret().readOnly).toBe(true);
  expect((button("Prüfen und speichern") as HTMLButtonElement).disabled).toBe(
    true,
  );
});
