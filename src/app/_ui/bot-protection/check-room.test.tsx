// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { CheckRoom } from "@/lib/bot-protection/check";
import { BotCheckRoom } from "./check-room";

afterEach(cleanup);

it("shows what there is to do, and a way without it", () => {
  let isAsking = false;
  let tell = () => {};
  const room = {
    ...{ place: vi.fn(), skip: vi.fn(), isAsking: () => isAsking },
    subscribe: (listener: () => void) => {
      tell = listener;
      return () => {};
    },
  } satisfies CheckRoom;
  const ask = (next: boolean) =>
    act(() => {
      isAsking = next;
      tell();
    });
  const { rerender, unmount } = render(<BotCheckRoom room={room} />);
  // There before anything happens, so that a screen reader follows it.
  const status = screen.getByRole("status");
  expect(status.textContent).toBe("");
  expect(screen.queryByRole("group")).toBeNull();
  expect(screen.queryByRole("button")).toBeNull();

  ask(true);
  expect(status.textContent).toContain("bestätige");
  const group = screen.getByRole("group", { name: "Schutz vor Bots" });
  const without = screen.getByRole("button", { name: /Ohne Cloudflare/ });
  without.focus();
  fireEvent.click(without);
  expect(room.skip).toHaveBeenCalledOnce();
  ask(false);
  expect(document.activeElement).toBe(group);
  expect(status.textContent).toBe("");
  rerender(<BotCheckRoom room={room} isWaiting />);
  expect(status.textContent).toContain("Einen Moment");

  // The element stays the same all the time, or the widget would go with it.
  expect(room.place).toHaveBeenCalledOnce();
  unmount();
  expect(room.place.mock.lastCall![0]).toBeNull();
});
