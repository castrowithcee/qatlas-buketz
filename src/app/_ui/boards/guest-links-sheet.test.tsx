// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { GUEST_LIMITS } from "@/lib/boards/guest-rules";
import { deleteBoardAction } from "../board-actions";
import {
  changeGuestLinkAction,
  createGuestLinkAction,
  endGuestLinkAction,
  loadGuestLinksAction,
  type GuestLinkState,
} from "../guest-link-actions";
import { dateInputOf } from "../date-test";
import { BoardMenu } from "./board-menu";
import { GuestLinksSheet } from "./guest-links-sheet";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/",
}));
vi.mock("../board-actions", () => ({ deleteBoardAction: vi.fn() }));
vi.mock("../guest-link-actions", () => ({
  changeGuestLinkAction: vi.fn(),
  createGuestLinkAction: vi.fn(),
  endGuestLinkAction: vi.fn(),
  loadGuestLinksAction: vi.fn(),
}));

beforeAll(() => {
  // happy-dom has no popover API.
  HTMLElement.prototype.hidePopover ??= () => {};
  HTMLElement.prototype.showPopover ??= () => {};
});
beforeEach(() => vi.clearAllMocks());
afterEach(cleanup);

const board = { id: "b", name: "Workshop", version: 2 };
const link = (id: string, change = {}) => ({
  id,
  version: 1,
  board: { id: "b", name: "Workshop" },
  canDraw: true,
  isUsedUp: false,
  expiresAt: "2030-05-04T12:00:00.000Z",
  isExpired: false,
  createdOn: "2030-04-30",
  ...change,
});
const answer = (state: Partial<GuestLinkState>, message = "") => ({
  tone: "info" as const,
  message,
  state: { links: [], refused: null, ...state },
});
async function show(state: Partial<GuestLinkState>) {
  vi.mocked(loadGuestLinksAction).mockResolvedValue(answer(state));
  await act(async () => {
    render(
      <GuestLinksSheet board={board} isReadOnly={false} onClose={() => {}} />,
    );
  });
}
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const press = (name: string | RegExp) =>
  act(async () => void fireEvent.click(button(name)));

it("gives the address of a new link once, for seven days unless told otherwise", async () => {
  await show({});
  const until = dateInputOf(screen.getByLabelText(/^Gilt bis/));
  const days = (value: string) =>
    Math.round((Date.parse(value) - Date.now()) / 86_400_000);
  expect(Math.abs(days(until.value) - GUEST_LIMITS.linkDays)).toBeLessThan(2);
  expect(Math.abs(days(until.max) - GUEST_LIMITS.linkMaxDays)).toBeLessThan(2);
  const url = "https://qatlas-one.test/g/x#geheim";
  vi.mocked(createGuestLinkAction).mockResolvedValue({
    ...answer({ links: [link("x")] }, "Link angelegt."),
    url,
  });
  fireEvent.click(screen.getByRole("radio", { name: "Mitzeichnen" }));
  await press("Link anlegen");
  const [sent] = vi.mocked(createGuestLinkAction).mock.calls[0]!;
  expect(sent).toMatchObject({ boardId: "b", canDraw: true });
  const end = new Date(sent.expiresAt);
  expect([end.getHours(), end.getMinutes()]).toEqual([23, 59]);
  screen.getByText(url);
  screen.getByText(/Sie lässt sich danach nicht mehr abrufen/);
  expect(document.activeElement).toBe(button("Link für Gäste kopieren"));
});

it("changes a link and asks before it ends one", async () => {
  await show({
    links: [link("x"), link("y", { canDraw: false, isExpired: true })],
  });
  const rows = within(
    screen.getByRole("list", { name: "Links für Gäste" }),
  ).getAllByRole("listitem");
  expect(rows[0]!.textContent).toContain("MitzeichnenGilt bis 04.05.2030");
  expect(rows[1]!.textContent).toContain("AnsehenAbgelaufen am");

  vi.mocked(changeGuestLinkAction).mockResolvedValue(
    answer({ links: [link("x", { version: 2, canDraw: false })] }, "Gut."),
  );
  await act(async () =>
    fireEvent.click(within(rows[0]!).getByRole("button", { name: /^Ändern/ })),
  );
  fireEvent.click(within(rows[0]!).getByRole("radio", { name: "Ansehen" }));
  await press("Speichern");
  expect(changeGuestLinkAction).toHaveBeenCalledWith(
    expect.objectContaining({ linkId: "x", version: 1, canDraw: false }),
  );

  vi.mocked(endGuestLinkAction).mockResolvedValue(answer({}, "Beendet."));
  await press(/^Beenden/);
  expect(endGuestLinkAction).not.toHaveBeenCalled();
  await press("Link beenden");
  expect(endGuestLinkAction).toHaveBeenCalledWith({
    boardId: "b",
    linkId: "x",
    version: 2,
  });
  screen.getByText("Beendet.");
});

it("says of a link that is used up that its guests only look", async () => {
  const used = { isUsedUp: true };
  await show({
    links: [
      link("x", used),
      link("y", { ...used, canDraw: false }),
      link("z", { ...used, isExpired: true }),
      link("w"),
    ],
  });
  const rows = screen
    .getAllByRole("listitem")
    .map(({ textContent }) => textContent);
  expect(rows[0]).toMatch(
    /^Mitzeichnen aufgebraucht.*nur noch ansehen.*neuen Link/,
  );
  for (const row of rows.slice(1)) expect(row).not.toContain("aufgebraucht");
});

it("says why there can be no link, or no other one", async () => {
  await show({ refused: "personal_area" });
  screen.getByText(/persönlichen Bereich/);
  expect(screen.queryByText("Neuer Link für Gäste")).toBeNull();
  cleanup();
  await show({ refused: "switched_off", links: [link("x")] });
  screen.getByText(/Der Owner hat/);
  screen.getByText(/^Ruht, gilt bis/);
  expect(screen.queryByText("Neuer Link für Gäste")).toBeNull();
  cleanup();
  await show({
    links: Array.from({ length: GUEST_LIMITS.linksPerBoard }, (_, n) =>
      link(`${n}`),
    ),
  });
  screen.getByText(/^Mehr als 10 Links/);
  expect(screen.queryByRole("button", { name: "Link anlegen" })).toBeNull();
});

it("tells before a board is deleted that its links end", async () => {
  vi.mocked(deleteBoardAction).mockResolvedValue({
    status: "refused",
    message: "Nein.",
  });
  const menu = (canShare: boolean) =>
    render(
      <BoardMenu
        workspaceId="w"
        place={{ kind: "project", id: "p" }}
        board={board}
        canEdit
        canShare={canShare}
        onRename={() => {}}
        tell={() => {}}
      />,
    );
  const remove = async () => {
    await press("Aktionen für Workshop");
    const entry = screen.getByRole("menuitem", {
      name: "Löschen",
      hidden: true,
    });
    await act(async () => void fireEvent.click(entry));
  };
  vi.mocked(loadGuestLinksAction).mockResolvedValue(
    answer({ links: [link("x"), link("y")] }),
  );
  menu(true);
  await remove();
  expect(deleteBoardAction).not.toHaveBeenCalled();
  screen.getByText(/^2 Links für Gäste enden/);
  await act(async () =>
    fireEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: "Löschen",
      }),
    ),
  );
  expect(deleteBoardAction).toHaveBeenCalledOnce();
  cleanup();

  // Who does not manage the place knows of none and is asked nothing.
  vi.mocked(loadGuestLinksAction).mockClear();
  menu(false);
  expect(
    screen.queryByRole("menuitem", { name: "Teilen", hidden: true }),
  ).toBeNull();
  await remove();
  expect(loadGuestLinksAction).not.toHaveBeenCalled();
  expect(deleteBoardAction).toHaveBeenCalledTimes(2);
});
