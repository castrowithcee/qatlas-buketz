// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PageShare } from "@/lib/shares";
import {
  changeShareAction,
  endShareAction,
  loadSharesAction,
  sharePageAction,
  type ShareAnswer,
  type ShareList,
} from "./share-actions";
import { finderOf, pickPerson, WithPeople } from "./people-test";
import { ShareSheet } from "./share-sheet";
import { selectOf } from "@/app/_ui/select-test";

// Has its own test.
vi.mock("./public-share-section", () => ({ PublicShareSection: () => null }));

const address = (name: string) => `${name}@qatlas-one.test`;

vi.mock("./share-actions", () => ({
  changeShareAction: vi.fn(),
  endShareAction: vi.fn(),
  loadSharesAction: vi.fn(),
  sharePageAction: vi.fn(),
}));

const roles = [
  { id: "read", name: "Leser" },
  { id: "comment", name: "Kommentator" },
  { id: "edit", name: "Bearbeiter" },
];
const page = { id: "s", title: "Angebot" };
const share = (
  id: string,
  holder: PageShare["holder"],
  more: Partial<PageShare> = {},
): PageShare => ({
  id,
  version: 1,
  page,
  holder,
  role: roles[2]!,
  subpages: true,
  ...more,
});
const anna = share("1", {
  kind: "account",
  id: "a",
  name: "Anna",
  email: address("anna"),
  external: true,
});
const team = share("2", {
  kind: "group",
  id: "g",
  name: "Vertrieb",
  memberCount: 2,
});
const invited = share("3", {
  kind: "invitation",
  email: address("neu"),
  expiresAt: "2026-01-02T00:00:00.000Z",
  expired: true,
});
const above = share(
  "4",
  { kind: "group", id: "h", name: null, memberCount: null },
  { page: { id: "up", title: "Kunden" } },
);
const listOf = (shares: PageShare[], more?: Partial<ShareList>): ShareList => ({
  shares,
  roles,
  takesGroups: true,
  canInvite: true,
  groups: [{ id: "tech", name: "Technik" }],
  ...more,
});
const answer = (
  list: ShareAnswer["list"],
  message = "",
  tone: ShareAnswer["tone"] = "info",
): ShareAnswer => ({ tone, message, list });

const settle = () => act(async () => {});
async function show(
  list: ShareList | null,
  kind: "teamspace" | "personal" = "teamspace",
) {
  vi.mocked(loadSharesAction).mockResolvedValue(
    answer(list, list ? "" : "Weg.", list ? "info" : "error"),
  );
  const onClose = vi.fn();
  render(
    <WithPeople find={finderOf([{ id: "a", name: "Anna" }])}>
      <ShareSheet
        workspaceId="w"
        place={{ kind, id: "t" }}
        placeName="Handbuch"
        page={page}
        onClose={onClose}
      />
    </WithPeople>,
  );
  await settle();
  return onClose;
}
const rows = () =>
  within(screen.getByRole("list", { name: "Zugriff" })).getAllByRole(
    "listitem",
  );
const who = () =>
  screen.getByRole("combobox", { name: /^Person( oder Gruppe)?$/ });
async function submit() {
  fireEvent.submit(who().closest("form")!);
  await settle();
}

beforeEach(() => vi.clearAllMocks());
afterEach(cleanup);

describe("the shares of a page", () => {
  it("names everybody who sees it, and where an inherited share is changed", async () => {
    const onClose = await show(listOf([anna, team, invited, above]));
    expect(
      screen.getByRole("dialog", { name: "„Angebot“ teilen" }),
    ).toBeDefined();
    const [all, person, group, invitation, inherited] = rows();
    expect(all!.textContent).toBe("Alle mit Zugriff auf HandbuchÜbernommen");
    expect(person!.textContent).toContain(`${address("anna")}, Gast, extern`);
    expect(group!.textContent).toContain("2 Personen");
    expect(invitation!.textContent).toContain("Einladung abgelaufen");
    expect(inherited!.textContent).toContain("Gruppe, die du nicht siehst");
    expect(inherited!.textContent).toContain(
      "Bearbeiter, übernommen von „Kunden“",
    );
    expect(within(inherited!).queryByRole("combobox")).toBeNull();
    const link = within(inherited!).getByRole("link", { name: /Kunden/ });
    expect(link.getAttribute("href")).toBe("/workspaces/w/wissen/t/seiten/up");
    fireEvent.click(link);
    expect(onClose).toHaveBeenCalled();
  });

  it("shares with who was chosen and is ready for the next one", async () => {
    await show(listOf([]));
    await pickPerson(who(), "Anna");
    fireEvent.change(
      selectOf(screen.getByRole("combobox", { name: "Rolle" })),
      {
        target: { value: "edit" },
      },
    );
    fireEvent.click(screen.getByRole("checkbox"));
    vi.mocked(sharePageAction).mockResolvedValueOnce(
      answer(listOf([]), "Nein.", "error"),
    );
    await submit();
    expect(screen.getByRole("alert").textContent).toBe("Nein.");
    expect(selectOf(who()).value).toBe("a");
    vi.mocked(sharePageAction).mockResolvedValueOnce(
      answer(listOf([anna]), "Anna findet die Seite jetzt."),
    );
    await submit();
    expect(sharePageAction).toHaveBeenLastCalledWith({
      pageId: "s",
      who: "a",
      roleId: "edit",
      subpages: true,
    });
    expect(screen.getByRole("status").textContent).toContain("Anna");
    expect(selectOf(who()).value).toBe("");
    expect(rows()).toHaveLength(2);
  });

  it("takes a group and an address that nobody has", async () => {
    vi.mocked(sharePageAction).mockResolvedValue(answer(listOf([])));
    await show(listOf([]));
    await pickPerson(who(), "Technik", "tech");
    await submit();
    await pickPerson(who(), address("neu"), address("neu"));
    expect(who().textContent).toContain(address("neu"));
    await submit();
    expect(
      vi.mocked(sharePageAction).mock.calls.map(([{ who }]) => who),
    ).toEqual(["group:tech", address("neu")]);
  });

  it("asks before access is taken away, and not before more is given", async () => {
    const reader = { ...anna, role: roles[0]!, subpages: false };
    await show(listOf([reader]));
    const role = () =>
      selectOf(
        screen.getByRole("combobox", {
          name: "Rolle von Anna",
        }),
      );
    vi.mocked(changeShareAction).mockResolvedValue(answer(listOf([anna])));
    fireEvent.change(role(), { target: { value: "edit" } });
    await settle();
    expect(changeShareAction).toHaveBeenLastCalledWith({
      pageId: "s",
      shareId: "1",
      version: 1,
      roleId: "edit",
    });

    const confirm = async (dialog: string, button: string) => {
      const asked = within(screen.getByRole("dialog", { name: dialog }));
      fireEvent.click(asked.getByRole("button", { name: button }));
      await settle();
    };
    fireEvent.change(role(), { target: { value: "read" } });
    expect(role().value).toBe("edit");
    expect(changeShareAction).toHaveBeenCalledTimes(1);
    await confirm("Rolle ändern", "Rolle ändern");
    expect(changeShareAction).toHaveBeenCalledTimes(2);

    fireEvent.click(
      screen.getByRole("checkbox", { name: "Mit Unterseiten für Anna" }),
    );
    await confirm("Ohne Unterseiten teilen", "Abbrechen");
    expect(changeShareAction).toHaveBeenCalledTimes(2);

    vi.mocked(endShareAction).mockResolvedValue(
      answer(listOf([]), "Zugriff entzogen."),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Anna den Zugriff entziehen" }),
    );
    expect(endShareAction).not.toHaveBeenCalled();
    await confirm("Zugriff entziehen", "Zugriff entziehen");
    expect(endShareAction).toHaveBeenCalledWith({
      pageId: "s",
      shareId: "1",
      version: 1,
    });
    expect(rows()).toHaveLength(1);
    // The button that had the focus is gone with its row.
    expect(document.activeElement?.textContent).toBe("Zugriff entzogen.");
  });

  it("invites again after the invitation has expired", async () => {
    await show(listOf([invited]));
    vi.mocked(sharePageAction).mockResolvedValue(answer(listOf([invited])));
    fireEvent.click(screen.getByRole("button", { name: "Erneut einladen" }));
    await settle();
    expect(sharePageAction).toHaveBeenCalledWith({
      pageId: "s",
      who: address("neu"),
      roleId: "edit",
      subpages: true,
    });
  });

  it("only promises to invite an unknown address to who may", async () => {
    const promise = /Eine unbekannte E-Mail wird als Gast eingeladen/;
    await show(listOf([invited]));
    expect(screen.getByText(promise)).toBeDefined();
    cleanup();
    await show(listOf([invited], { canInvite: false }));
    expect(screen.queryByText(promise)).toBeNull();
    expect(screen.getByText(/lädt ein Owner oder Admin/)).toBeDefined();
    expect(
      screen.queryByRole("button", { name: "Erneut einladen" }),
    ).toBeNull();
  });

  it("offers no groups in a personal area", async () => {
    await show(listOf([], { takesGroups: false, groups: [] }), "personal");
    expect(who().textContent).toBe("Person suchen");
    expect(rows()[0]!.textContent).toContain("deinen persönlichen Bereich");
  });

  it("shows nothing but why to who may not share it any more", async () => {
    await show(null);
    expect(screen.getByRole("alert").textContent).toBe("Weg.");
    expect(screen.queryByRole("list")).toBeNull();
    expect(screen.queryByRole("button", { name: "Einladen" })).toBeNull();
  });

  it("copies the address for those it is shared with", async () => {
    const writeText = vi.fn<(text: string) => Promise<void>>(async () => {});
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    await show(listOf([]));
    fireEvent.click(screen.getByRole("button", { name: "Link kopieren" }));
    await settle();
    expect(writeText.mock.calls[0]![0]).toMatch(/\/workspaces\/w\/geteilt\/s$/);
    vi.unstubAllGlobals();
  });
});
