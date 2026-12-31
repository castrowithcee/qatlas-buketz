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
import type { AppGrant } from "@/lib/apps";
import {
  changeAppAccessAction,
  changeAppAddressAction,
  changeAppBotsAction,
  changePublicEditLinksAction,
  changePublicLimitsAction,
  endAppAccessAction,
  endPublicAppAction,
  giveAppAccessAction,
  loadAppAccessAction,
  makeAppPublicAction,
  previewPublicAppAction,
  type AppAccessAnswer,
  type AppAccessList,
} from "./access-actions";
import { AppAccessSheet } from "./access-sheet";
import { selectOf } from "@/app/_ui/select-test";
import { finderOf, pickPerson, WithPeople } from "../people-test";

vi.mock("./access-actions", () => ({
  changeAppAccessAction: vi.fn(),
  changeAppAddressAction: vi.fn(),
  changeAppBotsAction: vi.fn(),
  changePublicEditLinksAction: vi.fn(),
  changePublicLimitsAction: vi.fn(),
  endAppAccessAction: vi.fn(),
  endPublicAppAction: vi.fn(),
  makeAppPublicAction: vi.fn(),
  previewPublicAppAction: vi.fn(),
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
  groups: [{ id: "sales", name: "Vertrieb" }],
  canInvite: true,
  opening: { isPublic: false, refused: null, limits: null, editLinks: null },
  bots: {
    ...{ protection: "workspace", alwaysAtSignIn: false },
    workspace: { protection: "altcha", hasKeys: false },
  },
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
    <WithPeople find={finderOf([{ id: "a", name: "Anna" }])}>
      <AppAccessSheet
        baseId="b"
        app={{ id: "app", name: "Bestand" }}
        onClose={() => {}}
      />
    </WithPeople>,
  );
  await settle();
}
const target = { baseId: "b", appId: "app", limit: 100 };
const rows = () =>
  within(screen.getByRole("list", { name: "Zugang" })).getAllByRole("listitem");
const who = () =>
  screen.getByRole("combobox", { name: /^Person( oder Gruppe)?$/ });
const levelOf = (name: string) =>
  selectOf(
    screen.getByRole("combobox", {
      name: `Zugang von ${name}`,
    }),
  );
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

it("gives access and keeps who was chosen when that is refused", async () => {
  await show(listOf([]));
  await pickPerson(who(), "Anna");
  fireEvent.change(selectOf(screen.getByRole("combobox", { name: "Zugang" })), {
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
  expect(selectOf(who()).value).toBe("a");
  vi.mocked(giveAppAccessAction).mockResolvedValueOnce(
    answer(listOf([anna]), "Anna hat jetzt Zugang."),
  );
  await submit();
  expect(giveAppAccessAction).toHaveBeenLastCalledWith({
    ...target,
    who: "a",
    level: "edit",
  });
  expect(selectOf(who()).value).toBe("");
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
  expect(who().textContent).toBe("Person suchen");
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

describe("the protection against bots", () => {
  const PROTECTION = "Schutz vor Bots";
  const MOMENT = "Prüfung bei der Anmeldung";
  const choice = (name: string) => screen.getByRole("combobox", { name });
  const protection = () => selectOf(choice(PROTECTION));
  const moment = () => selectOf(choice(MOMENT));
  const hintOf = (name: string) =>
    document.getElementById(choice(name).getAttribute("aria-describedby") ?? "")
      ?.textContent ?? "";
  const botsOf = (
    protection: AppAccessList["bots"]["protection"],
    workspace: AppAccessList["bots"]["workspace"],
    alwaysAtSignIn = false,
  ) => ({ bots: { protection, workspace, alwaysAtSignIn } });
  const none = { protection: "turnstile", hasKeys: false } as const;
  const kept = { protection: "turnstile", hasKeys: true } as const;

  it("is saved at once, each choice with the other one as it is", async () => {
    await show(listOf([], botsOf("workspace", kept, true)));
    expect([protection().value, moment().value]).toEqual([
      ...["workspace", "always"],
    ]);
    vi.mocked(changeAppBotsAction).mockResolvedValue(
      answer(listOf([], botsOf("altcha", kept, true)), "Gespeichert."),
    );
    fireEvent.change(protection(), { target: { value: "altcha" } });
    await settle();
    expect(changeAppBotsAction).toHaveBeenLastCalledWith({
      ...{ ...target, protection: "altcha", alwaysAtSignIn: true },
    });
    expect(protection().value).toBe("altcha");
    expect(screen.getByText("Gespeichert.")).toBeTruthy();
    fireEvent.change(moment(), { target: { value: "failures" } });
    await settle();
    expect(changeAppBotsAction).toHaveBeenLastCalledWith({
      ...{ ...target, protection: "altcha", alwaysAtSignIn: false },
    });
  });

  it.each([
    ["altcha", kept, /ohne fremden Dienst/],
    ["turnstile", kept, /Skript von Cloudflare/],
    ["workspace", kept, /^Im Workspace gilt Cloudflare Turnstile\. .*Skript/],
    ["turnstile", none, /^Es fehlen.*deshalb schützt Qatlas One\. Ein Admin/],
    ["workspace", none, /^Im Workspace gilt.*Es fehlen.*„Schutz vor Bots“/],
  ] as const)("says who protects for %s with %o", async (own, around, said) => {
    await show(listOf([], botsOf(own, around)));
    expect(hintOf(PROTECTION)).toMatch(said);
    if (own !== "altcha") {
      expect(hintOf(PROTECTION)).not.toContain("ohne fremden Dienst");
    }
  });

  it("says where the sign-in never asks from the beginning", async () => {
    await show(listOf([]));
    expect(hintOf(MOMENT)).toBe("");
    for (const more of [
      { showsAtSignIn: false },
      { takesGroups: false },
      { isPublished: false },
    ]) {
      cleanup();
      await show(listOf([], more));
      expect(hintOf(MOMENT)).toMatch(/„Immer“ wirkt dort deshalb nicht/);
    }
    cleanup();
    await show(listOf([], { isArchived: true }));
    expect(screen.queryByRole("combobox")).toBeNull();
  });
});

describe("who comes in", () => {
  const radio = (name: RegExp) =>
    screen.getByRole<HTMLInputElement>("radio", { name });
  const INVITED = /^Nur Eingeladene/;
  const PUBLIC = /^Öffentlich/;
  const limits = { dailyEntries: 1_000, addressEntries: 20, entriesToday: 7 };
  const editLinks = { isOn: false, days: 14 };
  const open = listOf([], {
    opening: { isPublic: true, refused: null, limits, editLinks },
  });
  const preview = {
    token: "t1",
    pages: [
      { id: "p", name: "Weine" },
      { id: "q", name: "Übersicht" },
    ],
    forms: [
      { pageId: "p", blockId: "f", title: "Weinprobe" },
      { pageId: "q", blockId: "g", title: null },
    ],
    visible: [
      {
        ...{ tableId: "t", name: "Weinkarte" },
        fields: [
          {
            ...{ fieldId: "f", name: "Rebsorte", audience: "all" as const },
            ...{ ways: [{ kind: "value" as const }], hiddenSources: false },
          },
        ],
      },
    ],
    entries: ["a", "b"].map((blockId) => ({
      ...{ tableId: "t", tableName: "Weinkarte", pageId: "q", blockId },
      ...{ pageName: "Übersicht", reason: "table" as const },
      audience: "all" as const,
    })),
  };
  const choose = async (name: RegExp) => {
    fireEvent.click(radio(name));
    await settle();
  };
  const press = async (name: string) => {
    fireEvent.click(screen.getByRole("button", { name }));
    await settle();
  };

  it("shows everything before the app becomes public, also when that has changed", async () => {
    await show(listOf([]));
    expect(radio(INVITED).checked).toBe(true);
    vi.mocked(previewPublicAppAction).mockResolvedValue({
      ...answer(listOf([])),
      preview,
    });
    await choose(PUBLIC);
    const asked = screen.getByRole("group", { name: /^Für alle im Internet/ });
    expect(asked.textContent).toContain("2 SeitenWeine, Übersicht");
    expect(asked.textContent).toContain("Rebsorte");
    // Once for both of the blocks.
    expect(
      within(asked).getAllByText("„Weinkarte“ auf der Seite „Übersicht“"),
    ).toHaveLength(1);
    expect(
      within(asked)
        .getAllByRole("listitem")
        .map((one) => one.textContent),
    ).toEqual(
      expect.arrayContaining([
        "„Weinprobe“ auf der Seite „Weine“",
        "Formular ohne Titel auf der Seite „Übersicht“",
      ]),
    );
    expect(asked.textContent).toContain("nur Formulare absenden");
    expect(makeAppPublicAction).not.toHaveBeenCalled();

    await press("Abbrechen");
    expect(radio(INVITED).checked).toBe(true);
    expect(document.activeElement).toBe(radio(INVITED));
    await choose(PUBLIC);
    vi.mocked(makeAppPublicAction).mockResolvedValueOnce({
      ...answer(listOf([]), "Geändert.", "error"),
      preview: { ...preview, token: "t2", pages: [] },
    });
    await press("Öffentlich machen");
    expect(screen.getByRole("alert").textContent).toBe("Geändert.");
    vi.mocked(makeAppPublicAction).mockResolvedValueOnce(
      answer(open, "Die App ist jetzt öffentlich."),
    );
    await press("Öffentlich machen");
    expect(makeAppPublicAction).toHaveBeenLastCalledWith({
      ...{ ...target, token: "t2" },
    });
    expect(screen.queryByRole("group", { name: /Internet/ })).toBeNull();
    expect(radio(PUBLIC).checked).toBe(true);
    expect(
      screen.getByText(/^Im Internet sichtbar\. .*nur Formulare absenden/),
    ).toBeTruthy();
  });

  it("limits what everybody sends, within bounds", async () => {
    await show(open);
    const daily = () =>
      screen.getByRole<HTMLInputElement>("spinbutton", { name: /pro Tag/ });
    const address = screen.getByRole<HTMLInputElement>("spinbutton", {
      name: /je Internetadresse/,
    });
    expect([daily().value, address.value]).toEqual(["1000", "20"]);
    expect(screen.getByText("Heute: 7 von 1.000.")).toBeTruthy();
    expect(screen.getByText(/ist immer eingeschaltet/)).toBeTruthy();
    fireEvent.change(address, { target: { value: "0" } });
    await press("Grenzen speichern");
    expect(document.activeElement).toBe(address);
    expect(address.getAttribute("aria-invalid")).toBe("true");
    expect(screen.getByRole("alert").textContent).toBe(
      "Gib eine ganze Zahl von 1 bis 1.000 ein.",
    );
    expect(changePublicLimitsAction).not.toHaveBeenCalled();

    vi.mocked(changePublicLimitsAction).mockResolvedValue(
      answer(open, "Grenzen gespeichert."),
    );
    fireEvent.change(address, { target: { value: "200" } });
    fireEvent.change(daily(), { target: { value: "50" } });
    await press("Grenzen speichern");
    expect(changePublicLimitsAction).toHaveBeenCalledWith({
      ...{ ...target, dailyEntries: 50, addressEntries: 200 },
    });
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByText("Grenzen gespeichert.")).toBeTruthy();
    cleanup();
    await show({ ...open, isArchived: true });
    expect(screen.queryByRole("spinbutton")).toBeNull();
    cleanup();
    await show(listOf([]));
    expect(screen.queryByRole("spinbutton")).toBeNull();
  });

  it("lets whoever sends something change it again, for so many days", async () => {
    await show(open);
    const box = () =>
      screen.getByRole<HTMLInputElement>("checkbox", {
        name: /^Wer etwas absendet/,
      });
    const days = () =>
      screen.getByRole<HTMLInputElement>("spinbutton", {
        name: "Frist in Tagen",
      });
    expect(box().checked).toBe(false);
    expect(
      screen.queryByRole("spinbutton", { name: "Frist in Tagen" }),
    ).toBeNull();
    expect(screen.getByText(/man nur Formulare absenden/)).toBeTruthy();
    const on = {
      ...open,
      opening: { ...open.opening, editLinks: { isOn: true, days: 14 } },
    };
    vi.mocked(changePublicEditLinksAction).mockResolvedValue(answer(on));
    fireEvent.click(box());
    await settle();
    expect(changePublicEditLinksAction).toHaveBeenLastCalledWith({
      ...{ ...target, isOn: true, days: 14 },
    });
    expect(box().checked).toBe(true);
    expect(screen.getByText(/die eigenen Angaben darin noch/)).toBeTruthy();
    for (const wrong of ["", "0", "91", "1.5"]) {
      fireEvent.change(days(), { target: { value: wrong } });
      await press("Frist speichern");
      expect(days().getAttribute("aria-invalid"), wrong).toBe("true");
      expect(document.activeElement).toBe(days());
    }
    expect(changePublicEditLinksAction).toHaveBeenCalledOnce();
    fireEvent.change(days(), { target: { value: "30" } });
    await press("Frist speichern");
    expect(changePublicEditLinksAction).toHaveBeenLastCalledWith({
      ...{ ...target, isOn: true, days: 30 },
    });
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("says when nothing more is taken today", async () => {
    await show({
      ...open,
      opening: { ...open.opening, limits: { ...limits, entriesToday: 1_001 } },
    });
    expect(screen.getByText(/^Heute: 1\.001 von 1\.000/).textContent).toContain(
      "Bis morgen",
    );
  });

  it("asks before only those who were invited come in again", async () => {
    await show(open);
    await choose(INVITED);
    expect(radio(PUBLIC).checked).toBe(true);
    expect(endPublicAppAction).not.toHaveBeenCalled();
    vi.mocked(endPublicAppAction).mockResolvedValue(answer(listOf([])));
    const asked = screen.getByRole("dialog", { name: "Nur noch Eingeladene?" });
    fireEvent.click(
      within(asked).getByRole("button", { name: "Zurückstellen" }),
    );
    await settle();
    expect(endPublicAppAction).toHaveBeenCalledWith(target);
    expect(radio(INVITED).checked).toBe(true);
  });

  it.each([
    ["personal_area", /persönlichen Base/],
    ["archived", /archiviert/],
    ["unpublished", /Veröffentliche die App zuerst/],
    ["switched_off", /Der Owner hat öffentliche Apps/],
  ] as const)("says why it cannot be public: %s", async (refused, said) => {
    await show(
      listOf([], {
        opening: { isPublic: false, refused, limits: null, editLinks: null },
      }),
    );
    expect(radio(PUBLIC).disabled).toBe(true);
    expect(radio(PUBLIC).closest("label")!.textContent).toMatch(said);
  });

  it("can be ended while it rests", async () => {
    await show(
      listOf([], {
        opening: {
          ...{ isPublic: true, refused: "switched_off", limits, editLinks },
        },
      }),
    );
    expect(screen.getByText(/kommen nur Eingeladene hinein/)).toBeTruthy();
    expect(radio(INVITED).disabled).toBe(false);
  });
});
