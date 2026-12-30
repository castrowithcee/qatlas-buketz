import { refresh } from "next/cache";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  changeAppAccess,
  changeAppBotProtection,
  changeBaseApp,
  changePublicAppEditLinks,
  changePublicAppLimits,
  endAppAccess,
  endPublicApp,
  getAppAccessChoices,
  getAppBotProtection,
  getBaseApp,
  getPublicAppState,
  giveAppAccess,
  listAppGrants,
  makeAppPublic,
  prepareAppGuest,
  previewPublicApp,
  type AppGrant,
  type BaseApp,
} from "@/lib/apps";
import { getSessionActor } from "@/lib/auth/access";
import { getBase, type Base } from "@/lib/bases";
import { checkPeople } from "@/lib/people";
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
} from "./access-actions";

vi.mock("next/cache", () => ({ refresh: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/auth/access", () => ({ getSessionActor: vi.fn() }));
vi.mock("@/lib/people", () => ({ checkPeople: vi.fn() }));
vi.mock("@/lib/bases", () => ({ getBase: vi.fn() }));
vi.mock("@/lib/invitations", () => ({ INVITATION_DAYS: 7 }));
vi.mock("@/lib/apps", () => ({
  changeAppAccess: vi.fn(),
  changeAppBotProtection: vi.fn(),
  changeBaseApp: vi.fn(),
  changePublicAppEditLinks: vi.fn(),
  changePublicAppLimits: vi.fn(),
  endAppAccess: vi.fn(),
  endPublicApp: vi.fn(),
  getAppAccessChoices: vi.fn(),
  getAppBotProtection: vi.fn(),
  getBaseApp: vi.fn(),
  getPublicAppState: vi.fn(),
  makeAppPublic: vi.fn(),
  previewPublicApp: vi.fn(),
  giveAppAccess: vi.fn(),
  listAppGrants: vi.fn(),
  prepareAppGuest: vi.fn(),
}));

const id = (n: number) => `0197a000-0000-7000-8000-00000000000${n}`;
const app = { baseId: id(1), appId: id(2), limit: 100 };
const grantOf = (holder: AppGrant["holder"]): AppGrant => ({
  id: id(3),
  version: 1,
  level: "view",
  holder,
});
const guest = "gast@example.test";
const invitation = (expired = false) =>
  grantOf({
    kind: "invitation",
    email: guest,
    expiresAt: "2026-01-02T12:00:00.000Z",
    expired,
  });
const give = (who: string) =>
  giveAppAccessAction({ ...app, who, level: "edit" });

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(getSessionActor).mockResolvedValue({ accountId: "a" });
  vi.mocked(getBase).mockResolvedValue({ archived: false } as Base);
  vi.mocked(getBaseApp).mockResolvedValue({
    publishedAt: null,
    address: "lager",
    management: { version: 4, showsAtSignIn: true },
  } as BaseApp);
  vi.mocked(listAppGrants).mockResolvedValue({
    status: "ok",
    items: [invitation()],
    next: null,
  });
  vi.mocked(getAppAccessChoices).mockResolvedValue({
    status: "ok",
    takesGroups: true,
    groups: [
      { id: id(5), name: "Lager" },
      { id: id(6), name: "Doppelt" },
      { id: id(7), name: "doppelt" },
    ],
    canInvite: true,
  });
  vi.mocked(getPublicAppState).mockResolvedValue({
    ...{ status: "ok", isPublic: false, refused: null, limits: null },
    editLinks: null,
  });
  vi.mocked(getAppBotProtection).mockResolvedValue({
    ...{ status: "ok", protection: "workspace", alwaysAtSignIn: false },
    workspace: { protection: "turnstile", hasKeys: true },
  });
});

describe("giving access to an app", () => {
  it("finds a group by its name", async () => {
    vi.mocked(giveAppAccess).mockResolvedValue({
      status: "granted",
      grant: grantOf({
        kind: "group",
        id: id(5),
        name: "Lager",
        memberCount: 1,
      }),
    });
    expect(await give(" lager ")).toMatchObject({
      tone: "info",
      message: "Die Gruppe „Lager“ hat jetzt Zugang.",
      list: {
        isPublished: false,
        groups: [{ name: "Lager" }, { name: "Doppelt" }, { name: "doppelt" }],
      },
    });
    expect(giveAppAccess).toHaveBeenCalledWith(
      { accountId: "a" },
      app.baseId,
      app.appId,
      { holder: { groupId: id(5) }, level: "edit" },
    );
    expect(prepareAppGuest).not.toHaveBeenCalled();
    expect(refresh).toHaveBeenCalledOnce();
  });

  it("takes a group that was chosen even if another has its name", async () => {
    vi.mocked(giveAppAccess).mockResolvedValue({
      status: "granted",
      grant: grantOf({
        kind: "group",
        id: id(7),
        name: "doppelt",
        memberCount: 1,
      }),
    });
    expect((await give(`group:${id(7)}`)).tone).toBe("info");
    expect(vi.mocked(giveAppAccess).mock.calls[0]![3].holder).toEqual({
      groupId: id(7),
    });
    expect(await give(`group:${id(9)}`)).toMatchObject({
      tone: "error",
      message: expect.stringContaining("nicht mehr hinzufügen"),
    });
  });

  it("takes a person only if a search finds them there", async () => {
    vi.mocked(giveAppAccess).mockResolvedValue({
      status: "granted",
      grant: grantOf({
        ...{ kind: "account", id: id(4), name: "Anna" },
        ...{ email: "anna@example.test", external: false },
      }),
    });
    vi.mocked(checkPeople).mockResolvedValueOnce([]);
    expect(await give(id(4))).toMatchObject({
      tone: "error",
      message: expect.stringContaining("nicht mehr hinzufügen"),
    });
    expect(giveAppAccess).not.toHaveBeenCalled();
    vi.mocked(checkPeople).mockResolvedValueOnce([
      { id: id(4), name: "Anna", email: null, groups: [], external: false },
    ]);
    expect((await give(id(4))).message).toBe("Anna hat jetzt Zugang.");
    expect(checkPeople).toHaveBeenLastCalledWith(
      { accountId: "a" },
      { kind: "app_access", baseId: app.baseId, appId: app.appId },
      [id(4)],
    );
    expect(vi.mocked(giveAppAccess).mock.calls[0]![3].holder).toEqual({
      accountId: id(4),
    });
  });

  it("invites an unknown address, and says when no mail was sent", async () => {
    const prepared = (open: boolean) =>
      vi.mocked(prepareAppGuest).mockResolvedValue({
        status: "prepared",
        guest: {
          email: guest,
          previous: { id: id(8), only_shares: true, open },
        },
      });
    vi.mocked(giveAppAccess).mockResolvedValue({
      status: "granted",
      grant: invitation(),
    });
    prepared(false);
    expect((await give(guest)).message).toBe(
      `Einladung an ${guest} verschickt. Der Link gilt 7 Tage.`,
    );
    prepared(true);
    expect((await give(guest)).message).toContain("ist schon eingeladen");
  });

  it.each([
    ["totp_required", /Zwei-Faktor-Anmeldung/],
    ["may_not_invite", /lädt ein Owner oder Admin/],
    ["not_workspace_member", /gerade angenommen oder zurückgezogen/],
    ["invalid_email", /gültige E-Mail-Adresse/],
    ["archived", /Base ist archiviert/],
    ["mail_failed", /konnte nicht verschickt werden/],
    ["not_found", /gibt es hier nicht mehr/],
  ] as const)("explains %s before anything is given", async (status, said) => {
    vi.mocked(prepareAppGuest).mockResolvedValue({ status });
    const answer = await give(guest);
    expect(answer.tone).toBe("error");
    expect(answer.message).toMatch(said);
    expect(giveAppAccess).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
  });

  it("says how long to wait after too many invitations", async () => {
    vi.mocked(prepareAppGuest).mockResolvedValue({
      status: "limited",
      retryAfter: 3600,
    });
    expect((await give(guest)).message).toMatch(/Einladungen/);
  });

  it.each([
    ["already_granted", /besteht schon ein Zugang/],
    ["not_workspace_member", /Versuche es erneut/],
    ["archived", /Base ist archiviert/],
  ] as const)("explains %s", async (status, said) => {
    vi.mocked(prepareAppGuest).mockResolvedValue({
      status: "prepared",
      guest: { accountId: "b" },
    });
    vi.mocked(giveAppAccess).mockResolvedValue({ status });
    const answer = await give(guest);
    expect(answer).toMatchObject({ tone: "error", list: {} });
    expect(answer.message).toMatch(said);
    expect(refresh).not.toHaveBeenCalled();
  });

  it("takes neither a name for two groups nor one for none", async () => {
    expect((await give("Doppelt")).message).toMatch(/Mehrere Gruppen/);
    expect((await give("Fremd")).message).toMatch(/Gruppe mit diesem Namen/);
    vi.mocked(getAppAccessChoices).mockResolvedValue({
      status: "ok",
      takesGroups: false,
      groups: [],
      canInvite: true,
    });
    // Over a personal base there is no word of groups.
    expect((await give("Lager")).message).toBe(
      "Gib eine gültige E-Mail-Adresse an.",
    );
    expect(giveAppAccess).not.toHaveBeenCalled();
  });
});

describe("a grant that is there", () => {
  const known = { ...app, grantId: id(3), version: 1 };
  it("is changed and taken as it was seen", async () => {
    vi.mocked(changeAppAccess).mockResolvedValueOnce({
      status: "changed",
      grant: invitation(),
    });
    expect(
      (await changeAppAccessAction({ ...known, level: "view" })).message,
    ).toBe("Zugang geändert.");
    vi.mocked(endAppAccess).mockResolvedValueOnce({ status: "ended" });
    expect((await endAppAccessAction(known)).message).toBe("Zugriff entzogen.");
    expect(refresh).toHaveBeenCalledTimes(2);

    const conflict = {
      status: "version_conflict",
      currentVersion: 2,
    } as const;
    vi.mocked(changeAppAccess).mockResolvedValueOnce(conflict);
    vi.mocked(endAppAccess).mockResolvedValueOnce(conflict);
    for (const answer of [
      await changeAppAccessAction({ ...known, level: "view" }),
      await endAppAccessAction(known),
    ]) {
      expect(answer).toMatchObject({ tone: "error", list: {} });
      expect(answer.message).toMatch(/inzwischen geändert/);
    }
  });
});

it("tells nothing to who does not manage the base, whatever the app", async () => {
  vi.mocked(getBaseApp).mockResolvedValue(null);
  const answers = [];
  for (const status of ["forbidden", "not_found"] as const) {
    vi.mocked(getAppAccessChoices).mockResolvedValue({ status });
    vi.mocked(listAppGrants).mockResolvedValue({ status });
    vi.mocked(changeAppAccess).mockResolvedValue({ status });
    vi.mocked(endAppAccess).mockResolvedValue({ status });
    vi.mocked(getPublicAppState).mockResolvedValue({ status });
    vi.mocked(previewPublicApp).mockResolvedValue({ status });
    vi.mocked(makeAppPublic).mockResolvedValue({ status });
    vi.mocked(endPublicApp).mockResolvedValue({ status });
    const known = { ...app, grantId: id(3), version: 1 };
    answers.push(
      await loadAppAccessAction(app),
      await give(guest),
      await changeAppAccessAction({ ...known, level: "edit" }),
      await endAppAccessAction(known),
      await previewPublicAppAction(app),
      await makeAppPublicAction({ ...app, token: "t" }),
      await endPublicAppAction(app),
    );
  }
  expect(prepareAppGuest).not.toHaveBeenCalled();
  expect(new Set(answers.map((it) => JSON.stringify(it))).size).toBe(1);
  expect(answers[0]!.list).toBeNull();
});

it("needs a session", async () => {
  vi.mocked(getSessionActor).mockResolvedValue(null);
  expect((await loadAppAccessAction(app)).message).toMatch(/angemeldet/);
  expect(listAppGrants).not.toHaveBeenCalled();
});

describe("opening an app to everybody", () => {
  const preview = {
    ...{ pages: [], forms: [], visible: [], entries: [], token: "t2" },
  };
  const make = () => makeAppPublicAction({ ...app, token: "t1" });

  it("happens only with what was seen", async () => {
    vi.mocked(previewPublicApp).mockResolvedValue({ status: "ok", preview });
    expect(await previewPublicAppAction(app)).toMatchObject({
      ...{ tone: "info", preview, list: { opening: { isPublic: false } } },
    });
    vi.mocked(makeAppPublic).mockResolvedValueOnce({
      ...{ status: "changed", preview },
    });
    const changed = await make();
    expect(changed).toMatchObject({ tone: "error", preview });
    expect(changed.message).toContain("noch nicht öffentlich");
    expect(refresh).not.toHaveBeenCalled();
    vi.mocked(makeAppPublic).mockResolvedValueOnce({ status: "public" });
    expect((await make()).preview).toBeUndefined();
    expect(makeAppPublic).toHaveBeenLastCalledWith(
      ...[{ accountId: "a" }, app.baseId, app.appId, { token: "t1" }],
    );
    expect(refresh).toHaveBeenCalledOnce();
  });

  it.each([
    ["personal_area", /persönlichen Base/],
    ["archived", /archiviert/],
    ["unpublished", /nicht veröffentlicht/],
    ["switched_off", /Owner/],
    ["already_public", /schon öffentlich/],
  ] as const)("explains %s", async (status, said) => {
    vi.mocked(previewPublicApp).mockResolvedValue({ status });
    vi.mocked(makeAppPublic).mockResolvedValue({ status });
    for (const answer of [await previewPublicAppAction(app), await make()]) {
      expect(answer.message).toMatch(said);
      expect(answer.preview).toBeUndefined();
    }
  });

  it("ends", async () => {
    vi.mocked(endPublicApp).mockResolvedValue({ status: "ended" });
    expect((await endPublicAppAction(app)).tone).toBe("info");
    expect(refresh).toHaveBeenCalledOnce();
  });
});

describe("links to change what was sent", () => {
  const change = (more: object = {}) =>
    changePublicEditLinksAction({ ...app, isOn: true, days: 30, ...more });

  it("are given for a number of days", async () => {
    vi.mocked(changePublicAppEditLinks).mockResolvedValue({
      status: "changed",
    });
    expect((await change()).message).toContain("30 Tage");
    expect(changePublicAppEditLinks).toHaveBeenCalledExactlyOnceWith(
      ...[{ accountId: "a" }, app.baseId, app.appId, { isOn: true, days: 30 }],
    );
    for (const wrong of [{ days: 0 }, { days: 91 }, { days: 1.5 }]) {
      expect((await change(wrong)).tone).toBe("error");
    }
    expect(changePublicAppEditLinks).toHaveBeenCalledOnce();
    expect((await change({ isOn: false })).tone).toBe("info");
  });

  it.each([
    ["not_public", /nicht mehr öffentlich/],
    ["archived", /archiviert/],
    ["forbidden", /nicht mehr verwalten/],
  ] as const)("say why not: %s", async (status, said) => {
    vi.mocked(changePublicAppEditLinks).mockResolvedValue({ status });
    expect((await change()).message).toMatch(said);
  });
});

describe("the limits of a public app", () => {
  const limits = { dailyEntries: 50, addressEntries: 200 };
  const change = (more: object = {}) =>
    changePublicLimitsAction({ ...app, ...limits, ...more });

  it("changes them within their bounds", async () => {
    vi.mocked(changePublicAppLimits).mockResolvedValue({ status: "changed" });
    expect((await change()).tone).toBe("info");
    expect(changePublicAppLimits).toHaveBeenCalledExactlyOnceWith(
      ...[{ accountId: "a" }, app.baseId, app.appId, limits],
    );
    for (const wrong of [
      ...[{ dailyEntries: 0 }, { dailyEntries: 10_001 }],
      ...[{ addressEntries: 1.5 }, { addressEntries: 1_001 }],
    ]) {
      expect((await change(wrong)).tone).toBe("error");
    }
    expect(changePublicAppLimits).toHaveBeenCalledOnce();
  });

  it("says when the app is not public any more", async () => {
    vi.mocked(changePublicAppLimits).mockResolvedValue({
      status: "not_public",
    });
    expect((await change()).message).toMatch(/nicht mehr öffentlich/);
  });
});

describe("the protection of an app against bots", () => {
  const chosen = { protection: "turnstile", alwaysAtSignIn: true } as const;

  it("changes it, and shows what counts then", async () => {
    vi.mocked(changeAppBotProtection).mockResolvedValue({ status: "changed" });
    expect(await changeAppBotsAction({ ...app, ...chosen })).toMatchObject({
      tone: "info",
      list: {
        bots: {
          ...{ protection: "workspace", alwaysAtSignIn: false },
          workspace: { protection: "turnstile", hasKeys: true },
        },
      },
    });
    expect(changeAppBotProtection).toHaveBeenCalledExactlyOnceWith(
      ...[{ accountId: "a" }, app.baseId, app.appId, chosen],
    );
    const wrong = { ...app, ...chosen, protection: "none" as never };
    expect((await changeAppBotsAction(wrong)).tone).toBe("error");
    expect(changeAppBotProtection).toHaveBeenCalledOnce();
  });

  it.each([
    ["forbidden", /nicht mehr verwalten/],
    ["archived", /archiviert/],
  ] as const)("explains %s", async (status, said) => {
    vi.mocked(changeAppBotProtection).mockResolvedValue({ status });
    const answer = await changeAppBotsAction({ ...app, ...chosen });
    expect(answer.tone).toBe("error");
    expect(answer.message).toMatch(said);
  });
});

describe("the address of an app", () => {
  const known = { ...app, version: 4 };
  const changed = { status: "changed", app: {} as BaseApp } as const;

  it("changes the name and what the sign-in shows apart from each other", async () => {
    vi.mocked(changeBaseApp).mockResolvedValue(changed);
    const said = async (change: object) => {
      const { tone } = await changeAppAddressAction({ ...known, ...change });
      expect(tone).toBe("info");
      return vi.mocked(changeBaseApp).mock.lastCall![3];
    };
    expect(await said({ address: " Lager " })).toEqual({
      version: 4,
      address: "Lager",
      showsAtSignIn: undefined,
    });
    expect(await said({ address: " " })).toMatchObject({ address: null });
    expect(await said({ showsAtSignIn: false })).toEqual({
      version: 4,
      address: undefined,
      showsAtSignIn: false,
    });
    expect(refresh).toHaveBeenCalledTimes(3);
  });

  it.each([
    ["invalid_address", /2 bis 50 Zeichen/],
    ["reserved_address", /braucht Qatlas One selbst/],
    ["address_taken", /schon vergeben/],
    ["archived", /archiviert/],
    ["not_found", /gibt es hier nicht mehr/],
  ] as const)("explains %s and shows what counts", async (status, said) => {
    vi.mocked(changeBaseApp).mockResolvedValue({ status });
    const answer = await changeAppAddressAction({ ...known, address: "x" });
    expect(answer).toMatchObject({
      tone: "error",
      list: { address: "lager", version: 4 },
    });
    expect(answer.message).toMatch(said);
    expect(refresh).not.toHaveBeenCalled();
  });
});
