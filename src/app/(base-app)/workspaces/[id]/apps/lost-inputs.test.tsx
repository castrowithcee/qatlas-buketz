// @vitest-environment happy-dom
import {
  act,
  cleanup,
  render,
  renderHook,
  screen,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { pageInputsKey } from "@/app/_ui/apps/inputs";
import { dropUnsent, useSave } from "@/app/_ui/use-save";
import { LostAppInputs } from "./lost-inputs";

vi.mock("next/navigation", () => ({
  usePathname: () => "/workspaces/w/apps/a/page",
}));
afterEach(() => {
  cleanup();
  dropUnsent();
  vi.unstubAllGlobals();
});

const enter = (blockId: string, text: string) => {
  const { result, unmount } = renderHook(() =>
    useSave<Record<string, string[]>>({
      key: `${pageInputsKey("me", "a", "page")}${blockId}:entry:field.f`,
      value: { f: ["Vorher"] },
      version: 0,
      send: () => new Promise<never>(() => {}),
    }),
  );
  act(() => result.current.edit({ f: [text] }));
  unmount();
};
const open = async (accountId: string, status: number) => {
  const fetched = vi.fn(async () => ({ status }));
  vi.stubGlobal("fetch", fetched);
  await act(async () => void render(<LostAppInputs accountId={accountId} />));
  return {
    fetched,
    texts: screen
      .queryAllByRole<HTMLTextAreaElement>("textbox")
      .map(({ value }) => value),
  };
};

it("offers what was entered in an app once that is lost, to the same account alone", async () => {
  enter("", "Eins");
  enter("block", "Zwei");
  expect((await open("other", 404)).texts).toEqual([]);
  cleanup();
  // The app is still there, only this page of it is not.
  const { fetched, texts } = await open("me", 200);
  expect(fetched).toHaveBeenCalledWith("/api/v1/apps/a");
  expect(texts).toEqual([]);
  cleanup();
  expect((await open("me", 404)).texts).toEqual(["Eins", "Zwei"]);
  cleanup();
  expect((await open("me", 404)).texts).toEqual([]);
});
