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

class FakeRequest {
  static sent: FakeRequest[] = [];
  upload = {};
  onloadend?: () => void;
  status = 0;
  responseText = "";
  url = "";
  open(_method: string, url: string) {
    this.url = url;
  }
  setRequestHeader() {}
  send() {
    FakeRequest.sent.push(this);
  }
  abort() {}
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("fetch", fetched);
  vi.stubGlobal("XMLHttpRequest", FakeRequest);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
const wait = () => act(() => vi.advanceTimersByTimeAsync(500));

describe("FilePicker", () => {
  it("chooses a listed, a found and an uploaded file of the place", async () => {
    const onPick = vi.fn();
    render(
      <FilePicker
        accountId="a"
        place={{ kind: "teamspace", id: "t" }}
        maxBytes={10}
        onPick={onPick}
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

    fireEvent.change(screen.getByLabelText("Dateien zum Hochladen"), {
      target: { files: [new File(["x"], "neu.png")] },
    });
    const [sent] = FakeRequest.sent;
    expect(sent!.url).toBe("/api/v1/teamspaces/t/files?name=neu.png");
    sent!.status = 201;
    sent!.responseText = JSON.stringify({
      ...entry("f4", "neu.png", "pending"),
      size: 1,
    });
    act(() => sent!.onloadend!());
    expect(onPick).toHaveBeenLastCalledWith(entry("f4", "neu.png", "pending"));
    expect(screen.queryByRole("list", { name: "Uploads" })).toBeNull();
  });
});
