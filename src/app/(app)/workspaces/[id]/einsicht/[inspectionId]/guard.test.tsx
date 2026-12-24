// @vitest-environment happy-dom
import { act, cleanup, render, screen } from "@testing-library/react";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CHECK_MS, InspectionGuard, IsOver } from "./guard";

const router = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));

let state: { open: boolean } | number | null = { open: true };
const ask = vi.fn(async () => {
  if (state === null) throw new TypeError("offline");
  return typeof state === "number"
    ? new Response("{}", { status: state })
    : Response.json(state);
});

beforeEach(() => {
  state = { open: true };
  vi.useFakeTimers();
  vi.stubGlobal("fetch", ask);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const SECRET = "Geheimtext";
const show = ({
  id = randomUUID() as string,
  answer = randomUUID() as string,
  endsAt = null as string | null,
  children = <p>{SECRET}</p>,
} = {}) => {
  render(
    <InspectionGuard
      workspaceId="w"
      inspectionId={id}
      places={[]}
      endsAt={endsAt}
      answer={answer}
      home={{ href: "/home", back: "Zu den Mitgliedern" }}
    >
      {children}
    </InspectionGuard>,
  );
  return { id, answer };
};
const isShown = () => screen.queryByText(SECRET) !== null;
const saysOver = () =>
  screen.queryByRole("heading", { name: "Dieser Bereich ist nicht offen" }) !==
  null;
const pass = (ms: number) =>
  act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const comeBack = () =>
  act(async () => void window.dispatchEvent(new Event("focus")));

it("asks now and then, and takes the content away once the inspection is over", async () => {
  const { id } = show();
  expect(isShown()).toBe(true);
  expect(ask).not.toHaveBeenCalled();
  await pass(CHECK_MS);
  expect(ask).toHaveBeenCalledWith(
    `/api/inspections/${id}?workspace=w`,
    expect.objectContaining({ cache: "no-store" }),
  );
  expect(isShown()).toBe(true);
  expect(router.refresh).not.toHaveBeenCalled();

  state = { open: false };
  await pass(CHECK_MS);
  expect(isShown()).toBe(false);
  expect(saysOver()).toBe(true);
  // What the router kept goes with it.
  expect(router.refresh).toHaveBeenCalledTimes(1);
});

it("asks when its tab is looked at again", async () => {
  show();
  state = { open: false };
  await comeBack();
  expect(isShown()).toBe(false);
});

it("never shows a kept page again after the end", async () => {
  const shown = show();
  state = { open: false };
  await comeBack();
  cleanup();
  show(shown);
  expect(isShown()).toBe(false);
  expect(saysOver()).toBe(true);
});

it("shows a page that was kept only after asking", async () => {
  const shown = show();
  cleanup();
  let answer = () => {};
  ask.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        answer = () => resolve(Response.json({ open: true }));
      }),
  );
  show(shown);
  expect(isShown()).toBe(false);
  await act(async () => answer());
  expect(isShown()).toBe(true);
});

it("counts a lost session or right as the end, and no answer at all only after the time is up", async () => {
  show();
  state = 401;
  await comeBack();
  expect(isShown()).toBe(false);
  cleanup();

  show({ endsAt: new Date(Date.now() + 1.5 * CHECK_MS).toISOString() });
  state = null;
  await pass(CHECK_MS);
  expect(isShown()).toBe(true);
  await pass(CHECK_MS);
  expect(isShown()).toBe(false);
});

it("ends with a page that found the inspection over", async () => {
  show({ children: <IsOver /> });
  await pass(0);
  expect(saysOver()).toBe(true);
});
