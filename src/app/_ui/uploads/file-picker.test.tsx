// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FilePicker } from "./file-picker";

const entry = (id: string, name: string, scanStatus = "clean") => ({
  id,
  name,
  contentType: "image/png",
  scanStatus,
});
const fetched = vi.fn(async (url: string) =>
  Response.json({
    data: url.includes("/search")
      ? [entry("f2", "Plan.png")]
      : [entry("f1", "a.png"), entry("f3", "virus.png", "blocked")],
    nextCursor: null,
  }),
);

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("fetch", fetched);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
const wait = () => act(() => vi.advanceTimersByTimeAsync(500));

describe("FilePicker", () => {
  it("chooses a listed and a found file of the place, and hands new ones over", async () => {
    const onPick = vi.fn();
    const onFiles = vi.fn();
    render(
      <FilePicker
        place={{ kind: "teamspace", id: "t" }}
        onPick={onPick}
        onFiles={onFiles}
      />,
    );
    await wait();
    expect(fetched.mock.lastCall![0]).toBe("/api/v1/teamspaces/t/files?");
    expect(
      screen.getByRole<HTMLButtonElement>("button", { name: /gesperrt/ })
        .disabled,
    ).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "a.png" }));
    expect(onPick).toHaveBeenLastCalledWith(entry("f1", "a.png"));

    fireEvent.change(screen.getByRole("searchbox"), {
      target: { value: "pl%" },
    });
    await wait();
    expect(fetched.mock.lastCall![0]).toBe(
      "/api/v1/teamspaces/t/files/search?name=pl%25",
    );
    fireEvent.click(screen.getByRole("button", { name: "Plan.png" }));
    expect(onPick).toHaveBeenLastCalledWith(entry("f2", "Plan.png"));

    const file = new File(["x"], "neu.png");
    fireEvent.change(screen.getByLabelText("Dateien zum Hochladen"), {
      target: { files: [file] },
    });
    expect(onFiles).toHaveBeenLastCalledWith([file]);
  });
});
