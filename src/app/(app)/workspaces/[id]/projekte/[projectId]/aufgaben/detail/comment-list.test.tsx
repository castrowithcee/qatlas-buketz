// @vitest-environment happy-dom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  act,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { dropUnsent } from "@/app/_ui/use-save";
import type { CommentItem } from "./comment-data";
import { CommentList } from "./comment-list";
import { useOlder } from "@/app/_ui/use-older";
import { renderHook } from "@testing-library/react";

vi.mock("../comment-actions", () => ({
  addCommentAction: vi.fn(async () => ({
    status: "refused",
    message: "Nein.",
    entered: { body: "x", draft: "d" },
  })),
  changeCommentAction: vi.fn(),
  deleteCommentAction: vi.fn(),
  olderCommentsAction: vi.fn(),
  mentionableAction: vi.fn(async () => []),
}));
vi.mock("@/app/(app)/hinweise/actions", () => ({ markReadAction: vi.fn() }));

afterEach(() => {
  cleanup();
  dropUnsent();
});

const item: CommentItem = {
  id: "c1",
  author: {
    type: "agent",
    tokenName: "Bot",
    account: { id: "a", name: "Ada" },
  },
  body: "<script>alert(1)</script>\n\n[x](javascript:alert(1)) ![i](https://e.test/p.png) **fett**",
  mentions: {},
  time: "1.1.27",
  createdAt: "2027-01-01T00:00:00.000Z",
  edited: true,
  version: 2,
  editable: false,
  deletable: false,
};
const show = (canComment: boolean) =>
  render(
    <CommentList
      accountId="a"
      target={{ workspaceId: "w", projectId: "p", taskId: "t" }}
      first={{ items: [item], next: null }}
      canComment={canComment}
      draft="d0"
    />,
  );
const field = () =>
  screen.getByLabelText<HTMLTextAreaElement>(/Neuer Kommentar/);

describe("CommentList", () => {
  it("names token and account, cleans the Markdown and offers a reader no input", () => {
    const { container } = show(false);
    expect(screen.getByText("Agent ‚Bot‘ für Ada")).toBeTruthy();
    expect(screen.getByText("bearbeitet")).toBeTruthy();
    expect(container.querySelector("script, img, textarea, form")).toBeNull();
    expect(container.innerHTML).not.toContain("javascript:");
    expect(container.querySelector("strong")?.textContent).toBe("fett");
  });

  it("keeps an unsent comment after closing and after a refusal", async () => {
    const first = show(true);
    fireEvent.change(field(), { target: { value: "Entwurf" } });
    first.unmount();
    show(true);
    expect(field().value).toBe("Entwurf");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Kommentieren" }));
    });
    expect(field().value).toBe("Entwurf");
    expect(screen.getByText("Nein.")).toBeTruthy();
  });
});

describe("useOlder", () => {
  it("keeps older items across a newer first page without doubles", async () => {
    const page = (ids: string[], next: string | null) => ({
      items: ids.map((id) => ({ id })),
      next,
    });
    const load = vi.fn(async () => page(["b", "a"], null));
    const { result, rerender } = renderHook((first) => useOlder(first, load), {
      initialProps: page(["d", "c"], "c"),
    });
    await act(() => result.current.loadOlder());
    expect(load).toHaveBeenCalledWith("c");
    rerender(page(["e", "d"], "d"));
    expect(result.current.items.map(({ id }) => id).join("")).toBe("edcba");
    expect(result.current.more).toBe(false);
  });
});
