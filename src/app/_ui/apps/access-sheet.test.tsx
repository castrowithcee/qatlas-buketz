// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AppGrant } from "@/lib/apps";
import {
  changeAppAccessAction,
  changeAppAddressAction,
  endAppAccessAction,
  giveAppAccessAction,
  loadAppAccessAction,
  type AppAccessAnswer,
  type AppAccessList,
} from "./access-actions";
import { AppAccessSheet } from "./access-sheet";

vi.mock("./access-actions", () => ({
  changeAppAccessAction: vi.fn(),
  changeAppAddressAction: vi.fn(),
  endAppAccessAction: vi.fn(),
  giveAppAccessAction: vi.fn(),
  loadAppAccessAction: vi.fn(),
}));

const anna: AppGrant = {
  id: "1",
  version: 3,
  level: "edit",
  holder: {
    kind: "account",
    id: "a",
    name: "Anna",
    email: "anna@example.test",
    external: true,
  },
};
const team: AppGrant = {
  id: "2",
  version: 1,
  level: "view",
  holder: { kind: "group", id: "g", name: "Lager", memberCount: 2 },
};
const invited: AppGrant = {
  id: "3",
  version: 1,
  level: "edit",
  holder: {
    kind: "invitation",
    email: "neu@example.test",
    expiresAt: "2026-01-02T12:00:00.000Z",
    expired: false,
  },
};
const expired: AppGrant = {
  ...invited,
  id: "4",
  holder: { ...invited.holder, email: "alt@example.test", expired: true },
} as AppGrant;

const listOf = (
  grants: AppGrant[],
  more: Partial<AppAccessList> = {},
): AppAccessList => ({
  address: "bestand",
  showsAtSignIn: true,
  version: 7,
  grants,
  hasMore: false,
  isPublished: true,
  isArchived: false,
  takesGroups: true,
  groups: ["Vertrieb"],
  canInvite: true,
  ...more,
});
const answer = (
  list: AppAccessAnswer["list"],
  message = "",
  tone: AppAccessAnswer["tone"] = "info",
): AppAccessAnswer => ({ tone, message, list });

const settle = () => act(async () => {});
async function show(list: AppAccessList | null) {
  vi.mocked(loadAppAccessAction).mockResolvedValue(
    list ? answer(list) : answer(null, "Weg.", "error"),
  );
  render(
    <AppAccessSheet
      baseId="b"
      app={{ id: "app", name: "Bestand" }}
      onClose={() => {}}
    />,
  );
  await settle();
}
const target = { baseId: "b", appId: "app", limit: 100 };
const rows = () =>
  within(screen.getByRole("list", { name: "Zugang" })).getAllByRole("listitem");
const who = () =>
  screen.getByRole<HTMLInputElement>("combobox", { name: /E-/ });
const levelOf = (name: string) =>
  screen.getByRole<HTMLSelectElement>("combobox", {
    name: `Zugang von ${name}`,
  });
async function confirm(title: string) {
  const asked = within(screen.getByRole("dialog", { name: title }));
  fireEvent.click(asked.getByRole("button", { name: title }));
  await settle();
}

beforeEach(() => vi.clearAllMocks());
afterEach(cleanup);

it("names people, groups and invitations with what they may", async () => {
  await show(listOf([anna, team, invited, expired]));
  expect(
    screen.getByRole("dialog", { name: "Zugang zu „Bestand“" }),
  ).toBeTruthy();
  const [everybody, person, group, open, over] = rows();
  expect(everybody!.textContent).toContain("Alle, die die Base sehen");
  expect(person!.textContent).toContain("anna@example.test, Gast, extern");
  expect(levelOf("Anna").value).toBe("edit");
  expect(group!.textContent).toContain("2 Personen");
  expect(levelOf("Lager").value).toBe("view");
  expect(open!.textContent).toContain("Eingeladen, Link gilt bis 02.01.2026");
  expect(within(open!).queryByRole("button", { name: /Erneut/ })).toBeNull();
  expect(over!.textContent).toContain("Einladung abgelaufen");
  // Those who manage the base learn why they cannot change anything in the app.
  expect(
    screen.getByText(/Auch wer die Base verwaltet.*Füge dich dafür selbst/),
  ).toBeTruthy();
  expect(screen.queryByText(/noch nicht veröffentlicht/)).toBeNull();

  vi.mocked(giveAppAccessAction).mockResolvedValue(answer(listOf([expired])));
  fireEvent.click(within(over!).getByRole("button", { name: /Erneut/ }));
  await settle();
  expect(giveAppAccessAction).toHaveBeenCalledWith({
    ...target,
    who: "alt@example.test",
    level: "edit",
  });
});

it("gives access and keeps what was entered when that is refused", async () => {
  await show(listOf([]));
  fireEvent.change(who(), { target: { value: "anna@example.test" } });
  fireEvent.change(screen.getByRole("combobox", { name: "Zugang" }), {
    target: { value: "edit" },
  });
  const submit = async () => {
    fireEvent.submit(who().closest("form")!);
    await settle();
  };
  vi.mocked(giveAppAccessAction).mockResolvedValueOnce(
    answer(listOf([]), "Nein.", "error"),
  );
  await submit();
  expect(screen.getByRole("alert").textContent).toBe("Nein.");
  expect(who().value).toBe("anna@example.test");
  vi.mocked(giveAppAccessAction).mockResolvedValueOnce(
    answer(listOf([anna]), "Anna hat jetzt Zugang."),
  );
  await submit();
  expect(giveAppAccessAction).toHaveBeenLastCalledWith({
    ...target,
    who: "anna@example.test",
    level: "edit",
  });
  expect(who().value).toBe("");
  expect(rows()).toHaveLength(2);
});

it("asks before it takes something away, and not before it gives more", async () => {
  await show(listOf([anna, team]));
  vi.mocked(changeAppAccessAction).mockResolvedValue(
    answer(listOf([anna, team])),
  );
  fireEvent.change(levelOf("Lager"), { target: { value: "edit" } });
  await settle();
  expect(changeAppAccessAction).toHaveBeenLastCalledWith({
    ...target,
    grantId: "2",
    version: 1,
    level: "edit",
  });
  fireEvent.change(levelOf("Anna"), { target: { value: "view" } });
  expect(changeAppAccessAction).toHaveBeenCalledTimes(1);
  await confirm("Zugang ändern");
  expect(changeAppAccessAction).toHaveBeenLastCalledWith({
    ...target,
    grantId: "1",
    version: 3,
    level: "view",
  });

  vi.mocked(endAppAccessAction).mockResolvedValue(
    answer(listOf([team]), "Zugriff entzogen."),
  );
  fireEvent.click(
    screen.getByRole("button", { name: "Anna den Zugriff entziehen" }),
  );
  expect(endAppAccessAction).not.toHaveBeenCalled();
  await confirm("Zugriff entziehen");
  expect(endAppAccessAction).toHaveBeenCalledWith({
    ...target,
    grantId: "1",
    version: 3,
  });
  expect(document.activeElement?.textContent).toBe("Zugriff entzogen.");
});

it("says that access waits for the app to be published", async () => {
  await show(listOf([anna], { isPublished: false }));
  expect(
    screen.getByText(/noch nicht veröffentlicht. Der Zugang wirkt erst/),
  ).toBeTruthy();
  // The address would lead nowhere.
  expect(screen.queryByRole("button", { name: "Link kopieren" })).toBeNull();
});

it("neither offers nor names groups over a personal base", async () => {
  await show(listOf([anna], { takesGroups: false, groups: [] }));
  expect(who().placeholder).toBe("E-Mail-Adresse");
  fireEvent.click(
    screen.getByRole("button", { name: "Anna den Zugriff entziehen" }),
  );
  expect(document.body.textContent).not.toMatch(/Gruppe/);
});

it("only takes access away in an archived base", async () => {
  await show(listOf([anna, expired], { isArchived: true }));
  expect(screen.getByText(/Die Base ist archiviert/)).toBeTruthy();
  expect(screen.queryByRole("combobox")).toBeNull();
  expect(rows()[1]!.textContent).toContain("Bearbeiten");
  expect(screen.queryByRole("button", { name: /Erneut/ })).toBeNull();
  expect(
    screen.getByRole("button", { name: "Anna den Zugriff entziehen" }),
  ).toBeTruthy();
});

it("only promises to invite an unknown address to who may", async () => {
  await show(listOf([expired], { canInvite: false }));
  expect(screen.queryByText(/wird als Gast eingeladen/)).toBeNull();
  expect(screen.getByText(/lädt ein Owner oder Admin/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: /Erneut/ })).toBeNull();
});

it("shows more of a long list and changes it from there on as it is", async () => {
  await show(listOf([anna], { hasMore: true }));
  vi.mocked(loadAppAccessAction).mockResolvedValue(
    answer(listOf([anna, team])),
  );
  fireEvent.click(screen.getByRole("button", { name: "Weitere anzeigen" }));
  await settle();
  expect(loadAppAccessAction).toHaveBeenLastCalledWith({
    ...target,
    limit: 200,
  });
  expect(rows()).toHaveLength(3);
  vi.mocked(changeAppAccessAction).mockResolvedValue(answer(listOf([])));
  fireEvent.change(levelOf("Lager"), { target: { value: "edit" } });
  await settle();
  expect(changeAppAccessAction).toHaveBeenLastCalledWith(
    expect.objectContaining({ limit: 200 }),
  );
});

it("shows nothing but why to who may not manage it any more", async () => {
  await show(null);
  expect(screen.getByRole("alert").textContent).toBe("Weg.");
  expect(screen.queryByRole("list")).toBeNull();
  expect(screen.queryByRole("button", { name: "Einladen" })).toBeNull();
});

const name = () =>
  screen.getByRole<HTMLInputElement>("textbox", { name: "Kurzname" });
const shows = () =>
  screen.queryByRole<HTMLInputElement>("checkbox", {
    name: "Anmeldeseite zeigt Name, Symbol und Gestaltung",
  });

it("changes the address, and keeps what was entered when that is refused", async () => {
  await show(listOf([]));
  expect(name().value).toBe("bestand");
  const save = async (entered: string) => {
    fireEvent.change(name(), { target: { value: entered } });
    fireEvent.submit(name().closest("form")!);
    await settle();
  };
  vi.mocked(changeAppAddressAction).mockResolvedValueOnce(
    answer(listOf([]), "Vergeben.", "error"),
  );
  await save("lager");
  expect(screen.getByRole("alert").textContent).toBe("Vergeben.");
  expect(name().value).toBe("lager");
  vi.mocked(changeAppAddressAction).mockResolvedValueOnce(
    answer(listOf([], { address: "keller", version: 8 }), "Gespeichert."),
  );
  await save("Keller");
  expect(changeAppAddressAction).toHaveBeenLastCalledWith({
    ...target,
    version: 7,
    address: "Keller",
  });
  expect(name().value).toBe("keller");
  expect(changeAppAddressAction).toHaveBeenCalledTimes(2);

  const write = vi.fn();
  vi.stubGlobal("navigator", { clipboard: { writeText: write } });
  fireEvent.click(screen.getByRole("button", { name: "Link kopieren" }));
  await settle();
  vi.unstubAllGlobals();
  expect(write).toHaveBeenCalledWith(expect.stringMatching(/\/a\/keller$/));
});

it("switches off what the sign-in shows, where it can show something", async () => {
  await show(listOf([]));
  expect(shows()!.checked).toBe(true);
  vi.mocked(changeAppAddressAction).mockResolvedValue(
    answer(listOf([], { showsAtSignIn: false })),
  );
  fireEvent.click(shows()!);
  await settle();
  expect(changeAppAddressAction).toHaveBeenCalledWith({
    ...target,
    version: 7,
    showsAtSignIn: false,
  });
  expect(shows()!.checked).toBe(false);
  cleanup();
  await show(listOf([], { takesGroups: false }));
  expect(name()).toBeTruthy();
  expect(shows()).toBeNull();
  cleanup();
  await show(listOf([], { isArchived: true }));
  expect(screen.queryByRole("textbox")).toBeNull();
});
