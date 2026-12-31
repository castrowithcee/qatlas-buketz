// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Actor } from "@/lib/auth/actor";
import { listChatBacklinks, type ChatBacklink } from "@/lib/chat";
import { loadChatBacklinksAction } from "./backlink-actions";
import { BacklinkList } from "./backlink-list";
import { toBacklinkRows } from "./backlink-rows";
import { ChatBacklinkSection } from "./backlink-section";
import { fakeChat } from "./test-chat";

vi.mock("@/lib/chat", () => ({ listChatBacklinks: vi.fn() }));
vi.mock("@/lib/auth/config", () => ({
  readAuthEnv: () => ({ publicUrl: new URL("https://qatlas-one.test") }),
}));
vi.mock("./backlink-actions", () => ({ loadChatBacklinksAction: vi.fn() }));

afterEach(cleanup);

const TASK = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1";
const PLACE = "33333333-3333-4333-8333-333333333333";
const channel = {
  ...{ id: "c", name: "einkauf", kind: "private" as const, archived: false },
};
const server = fakeChat();
const said = (id: string, body: string): ChatBacklink => ({
  id,
  channel,
  message: { ...server.write("Anna", body, id), seq: 1 },
});
const rows = (items: ChatBacklink[], hasMore = false) =>
  toBacklinkRows(
    "w",
    { items, next: hasMore ? { key: "17", id: items.at(-1)!.id } : null },
    "https://qatlas-one.test",
  );
const list = (first: ReturnType<typeof rows>) =>
  render(<BacklinkList workspaceId="w" kind="task" id="t" first={first} />);

describe("the messages that name an object", () => {
  it("lead to their place, in the channel or a thread", () => {
    const address = `https://qatlas-one.test/workspaces/${PLACE}/projekte/${PLACE}/aufgaben/${TASK}`;
    const first = said("m1", `Siehe ${address}`);
    const { message } = said("r1", "Im Thread");
    const reply = {
      ...{ id: "r1", channel },
      message: { ...message, threadId: "m1" },
    };
    list(rows([reply, first]));
    const links = screen.getAllByRole("link");
    expect(links.map((link) => link.getAttribute("href"))).toEqual([
      "/workspaces/w/chat/c?thread=m1&nachricht=r1",
      "/workspaces/w/chat/c?nachricht=m1",
    ]);
    expect(links[1]!.textContent).toMatch(
      /^einkauf·Anna·.*01:00Siehe \[Aufgabe\]$/,
    );
  });

  it("come in pages, and without one there is nothing", async () => {
    vi.mocked(loadChatBacklinksAction).mockResolvedValue(
      rows([said("m2", "Älter")]),
    );
    list(rows([said("m3", "Neuer")], true));
    fireEvent.click(screen.getByRole("button", { name: "Weitere anzeigen" }));
    expect(await screen.findByText("Älter")).toBeTruthy();
    expect(loadChatBacklinksAction).toHaveBeenCalledWith(
      ...["w", "task", "t", "17:m3"],
    );
    expect(screen.queryByRole("button")).toBeNull();
    cleanup();
    expect(list(rows([])).container.innerHTML).toBe("");
  });

  it("leave the rest alone when they cannot be read", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const section = () =>
      ChatBacklinkSection({
        actor: {} as Actor,
        ...{ workspaceId: "w", kind: "page", id: "p" },
      });
    vi.mocked(listChatBacklinks).mockRejectedValueOnce(new Error("down"));
    expect(await section()).toBeNull();
    vi.mocked(listChatBacklinks).mockResolvedValueOnce({
      items: [said("m4", "Da")],
      next: null,
    });
    expect(renderToStaticMarkup(await section())).toContain("Da</span>");
  });
});
