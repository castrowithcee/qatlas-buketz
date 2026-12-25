// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { GuestPage } from "./guest-page";

let shown: {
  guest: { name: string };
  onEnd: () => void;
  onLeave: () => Promise<boolean>;
};
vi.mock("./open-guest-board", () => ({
  OpenGuestBoard: (props: typeof shown) => {
    shown = props;
    return <h1>Workshop</h1>;
  },
}));

const LINK = "0b0c9a52-6f0e-4f0a-8f5b-3f1c2a7d9e10";
const SECRET = "geheim";
const state = {
  name: "Nora",
  canDraw: true,
  board: { id: "b", name: "Workshop", look: {} },
};
const ask = vi.fn<(path: string, init?: RequestInit) => Promise<Response>>();
const ENDED = "Dieser Link öffnet kein Board";

beforeEach(() => vi.stubGlobal("fetch", ask.mockReset()));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const json = (status: number, body: object, headers = {}) =>
  Response.json(body, { status, headers });
const nobody = () => json(404, { error: "not_found" });

async function visit(hash = `#${SECRET}`, linkId = LINK) {
  window.history.replaceState(null, "", `/g/${linkId}${hash}`);
  await act(async () => void render(<GuestPage linkId={linkId} />));
}
const title = () => screen.getByRole("heading", { level: 1 }).textContent;
const field = () => screen.getByLabelText<HTMLInputElement>("Dein Name");
async function enter(name: string) {
  fireEvent.change(field(), { target: { value: name } });
  await act(async () => void fireEvent.submit(field().form!));
}
const press = (name: string) =>
  act(async () => void fireEvent.click(screen.getByRole("button", { name })));

it("takes the secret out of the address and keeps it nowhere else", async () => {
  ask.mockResolvedValueOnce(nobody());
  await visit();
  expect(window.location.href).toMatch(new RegExp(`/g/${LINK}$`));
  expect(document.activeElement).toBe(field());

  await enter("  ");
  screen.getByText(/^Gib einen Namen ein/);
  await enter("x".repeat(61));
  screen.getByText(/höchstens 60 Zeichen/);
  expect(ask).toHaveBeenCalledOnce();

  ask.mockResolvedValueOnce(json(200, state));
  await enter(" Nora ");
  expect(ask.mock.lastCall![0]).toBe(`/g/${LINK}/beitritt`);
  expect(JSON.parse(String(ask.mock.lastCall![1]!.body))).toEqual({
    secret: SECRET,
    name: "Nora",
  });
  expect(title()).toBe("Workshop");
  expect(localStorage.length + sessionStorage.length).toBe(0);

  // The session is over, the link may not be.
  await act(async () => shown.onEnd());
  expect(title()).toBe(ENDED);
  await press("Noch einmal beitreten");
  expect(field().value).toBe("Nora");
  ask.mockResolvedValueOnce(nobody());
  await enter("Nora");
  expect(title()).toBe(ENDED);
  expect(screen.queryByRole("button")).toBeNull();
});

it("goes on without a question in the same session", async () => {
  ask.mockResolvedValueOnce(json(200, state));
  await visit("");
  expect(title()).toBe("Workshop");
  ask.mockRejectedValueOnce(new Error());
  await act(async () => void (await shown.onLeave()));
  expect(title()).toBe("Workshop");
  ask.mockResolvedValueOnce(new Response(null, { status: 204 }));
  await act(async () => void (await shown.onLeave()));
  expect(title()).toBe("Du hast das Board verlassen");
});

it("shows one page for every link that opens nothing", async () => {
  ask.mockResolvedValue(nobody());
  await visit("");
  expect(title()).toBe(ENDED);
  // Opened once more, now in full, without loading the page.
  window.history.replaceState(null, "", `#${SECRET}`);
  await act(async () => void window.dispatchEvent(new Event("hashchange")));
  expect(window.location.hash).toBe("");
  field();
  cleanup();
  ask.mockClear();
  await visit("#x", "keine-id");
  expect(title()).toBe(ENDED);
  expect(ask).not.toHaveBeenCalled();
});

it("says what to do when it is too much or without an answer", async () => {
  ask.mockRejectedValueOnce(new Error());
  await visit();
  screen.getByText(/keine Antwort/);
  ask.mockResolvedValueOnce(nobody());
  await press("Erneut versuchen");
  ask.mockResolvedValueOnce(
    json(429, { error: "rate_limited" }, { "Retry-After": "600" }),
  );
  await enter("Nora");
  screen.getByText(/zu viele Versuche.*in 10 Minuten/);
  ask.mockResolvedValueOnce(json(429, { error: "busy" }));
  await enter("Nora");
  screen.getByText(/sehr viele Gäste/);
});
