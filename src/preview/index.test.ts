import { beforeEach, expect, it, vi } from "vitest";
import { startPreview } from ".";

const { createPreview, listen, log } = vi.hoisted(() => {
  const listen = vi.fn();
  const server = { on: vi.fn(() => server), listen };
  return { createPreview: vi.fn(() => server), listen, log: vi.fn() };
});
vi.mock("./server", () => ({ createPreview }));
vi.mock("@/lib/log", () => ({ log, errorFields: () => ({}) }));
const exit = vi.spyOn(process, "exit").mockImplementation((() => {
  throw new Error("exit");
}) as never);

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("PUBLIC_URL", "https://app.example.com");
  vi.stubEnv("BETTER_AUTH_SECRET", "x".repeat(32));
});

it("listens only where there is a second domain", () => {
  vi.stubEnv("HTML_PREVIEW_URL", "");
  startPreview();
  expect(createPreview).not.toHaveBeenCalled();
  vi.stubEnv("HTML_PREVIEW_URL", "https://html.example");
  startPreview();
  expect(listen.mock.calls[0]![0]).toBe(3002);
  expect(exit).not.toHaveBeenCalled();
});

it("ends the app with the reason when the second domain is none", () => {
  vi.stubEnv("HTML_PREVIEW_URL", "https://html.example.com");
  expect(() => startPreview()).toThrow("exit");
  expect(exit).toHaveBeenCalledWith(1);
  expect(createPreview).not.toHaveBeenCalled();
  expect(log).toHaveBeenCalledWith("error", "app not started", {
    reason: expect.stringContaining("entirely different domain"),
  });
});
