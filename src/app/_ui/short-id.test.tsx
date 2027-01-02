// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ShortId, ShortIdCodes, ShortIdProject } from "./short-id";
import { offerUndo, UndoHost } from "./undo";

afterEach(() => {
  cleanup();
  offerUndo(null);
});

const clipboard = (writeText: () => Promise<void>) =>
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText },
  });

describe("ShortId", () => {
  it("copies the id and says so as a message", async () => {
    const writeText = vi.fn(async () => {});
    clipboard(writeText);
    render(
      <>
        <ShortId copy id="WEB-12" />
        <UndoHost />
      </>,
    );
    await act(async () => {
      fireEvent.click(
        screen.getByRole("button", { name: "Nummer WEB-12 kopieren" }),
      );
    });
    expect(writeText).toHaveBeenCalledWith("WEB-12");
    expect(screen.getByRole("status").textContent).toBe(
      "Kurz-ID WEB-12 kopiert.",
    );
  });

  it("names the id when it cannot be copied, until closed", async () => {
    clipboard(async () => Promise.reject(new Error("denied")));
    render(
      <>
        <ShortId copy id="WEB-12" />
        <UndoHost />
      </>,
    );
    await act(async () => {
      fireEvent.click(
        screen.getByRole("button", { name: "Nummer WEB-12 kopieren" }),
      );
    });
    expect(screen.getByRole("alert").textContent).toContain("WEB-12");
  });

  it("is text alone without copy", () => {
    render(<ShortId id="WEB-12" />);
    expect(screen.getByText("WEB-12")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("follows the project it is seen in, elsewhere that of its code", () => {
    render(
      <ShortIdCodes hidden={["KAT"]}>
        <ShortId id="KAT-1" />
        <ShortId id="WEB-1" />
        <ShortIdProject hidden={false}>
          <ShortId id="KAT-2" />
        </ShortIdProject>
        <ShortIdProject hidden>
          <ShortId id="WEB-2" />
        </ShortIdProject>
      </ShortIdCodes>,
    );
    expect(screen.queryByText("KAT-1")).toBeNull();
    expect(screen.queryByText("WEB-2")).toBeNull();
    expect(screen.getByText("WEB-1")).toBeTruthy();
    expect(screen.getByText("KAT-2")).toBeTruthy();
  });
});
