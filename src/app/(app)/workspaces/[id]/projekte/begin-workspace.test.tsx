// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BeginWorkspace } from "./begin-workspace";

const actions = vi.hoisted(() => ({
  beginWorkspaceAction: vi.fn(),
  isBeginOverAction: vi.fn(),
}));
vi.mock("./begin-actions", () => actions);

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.resetAllMocks();
});

const radio = (name: RegExp) =>
  screen.getByRole<HTMLInputElement>("radio", { name });

describe("BeginWorkspace", () => {
  it("offers three sets and nothing, and sends the choice once", async () => {
    let answer: (refusal: string | null) => void = () => {};
    actions.beginWorkspaceAction.mockReturnValue(
      new Promise((resolve) => (answer = resolve)),
    );
    render(<BeginWorkspace workspaceId="w" begin={{ status: "open" }} />);
    expect(screen.getByRole("group", { name: "Womit beginnen?" })).toBeTruthy();
    expect(screen.getAllByRole("radio")).toHaveLength(4);
    expect(radio(/^Unternehmen/).checked).toBe(true);
    fireEvent.click(radio(/^Team/));
    const send = screen.getByRole("button", { name: "Beginnen" });
    fireEvent.click(send);
    fireEvent.click(send);
    expect(actions.beginWorkspaceAction.mock.calls).toEqual([["w", "team"]]);
    await act(async () => answer("Das kann nur ein Owner auswählen."));
    expect(screen.getByRole("alert").textContent).toContain("nur ein Owner");
    expect(radio(/^Team/).checked).toBe(true);
  });

  it("closes with nothing", async () => {
    actions.beginWorkspaceAction.mockResolvedValue(null);
    render(<BeginWorkspace workspaceId="w" begin={{ status: "open" }} />);
    fireEvent.click(radio(/^Leer/));
    fireEvent.click(screen.getByRole("button", { name: "Beginnen" }));
    await waitFor(() =>
      expect(actions.beginWorkspaceAction).toHaveBeenCalledWith("w", null),
    );
  });

  it("says that it is being made, keeps the focus and asks until it is over", async () => {
    vi.useFakeTimers();
    actions.beginWorkspaceAction.mockResolvedValue(null);
    actions.isBeginOverAction
      .mockResolvedValueOnce(false)
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValue(true);
    const { rerender } = render(
      <BeginWorkspace workspaceId="w" begin={{ status: "open" }} />,
    );
    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name: "Beginnen" })),
    );
    rerender(
      <BeginWorkspace
        workspaceId="w"
        begin={{ status: "pending", set: "company" }}
      />,
    );
    expect(screen.queryByRole("radio")).toBeNull();
    expect(screen.getByRole("status").textContent).toContain("eingerichtet");
    expect(document.activeElement?.textContent).toContain(
      "„Unternehmen“ entsteht gerade",
    );
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(actions.isBeginOverAction).toHaveBeenCalledTimes(3);
  });

  it("lets a failed one be tried again", () => {
    actions.beginWorkspaceAction.mockResolvedValue(null);
    render(
      <BeginWorkspace
        workspaceId="w"
        begin={{ status: "failed", set: "private", reason: "internal" }}
      />,
    );
    expect(screen.getByRole("alert").textContent).toContain(
      "„Privat“ wurde nicht angelegt.",
    );
    expect(radio(/^Privat/).checked).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Erneut versuchen" }));
    expect(actions.beginWorkspaceAction).toHaveBeenCalledWith("w", "private");
  });
});
