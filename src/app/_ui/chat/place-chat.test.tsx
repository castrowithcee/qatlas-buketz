// @vitest-environment happy-dom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PlaceChatSetting } from "./place-chat-setting";

const router = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));
const switchPlace = vi.hoisted(() => vi.fn(() => Promise.resolve()));
vi.mock("./api", async (original) => ({
  ...(await original<typeof import("./api")>()),
  chatApi: () => ({ switchPlace }),
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const place = { kind: "project" as const, id: "p" };
const setting = (props: { on: boolean; archived?: boolean }) =>
  render(
    <PlaceChatSetting
      workspaceId="w"
      place={place}
      archived={false}
      wasOn={false}
      {...props}
    />,
  );

describe("the chat in the settings of a place", () => {
  it("is switched on and off with one click", async () => {
    setting({ on: false });
    expect(screen.getByText(/Der Chat ist aus/).textContent).toContain(
      "auch Gäste",
    );
    fireEvent.click(screen.getByRole("button", { name: "Chat einschalten" }));
    await waitFor(() => expect(router.refresh).toHaveBeenCalled());
    expect(switchPlace).toHaveBeenCalledWith(place, true);
    cleanup();
    setting({ on: true });
    expect(screen.getByText(/Der Chat ist an/).textContent).toContain(
      "geht nichts verloren",
    );
    fireEvent.click(screen.getByRole("button", { name: "Chat ausschalten" }));
    await waitFor(() =>
      expect(switchPlace).toHaveBeenLastCalledWith(place, false),
    );
  });

  it("is not offered for an archived place", () => {
    const { container } = setting({ on: false, archived: true });
    expect(container.textContent).toBe("");
  });
});
