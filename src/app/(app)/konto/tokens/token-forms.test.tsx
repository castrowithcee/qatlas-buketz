// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { selectOf } from "@/app/_ui/select-test";
import { renderWithTexts } from "@/i18n/test-texts";
import { createAgent, deleteAgent, changeAgent } from "@/lib/agents";
import {
  changeConnection,
  endConnection,
  renameConnection,
} from "@/lib/assistants";
import { actorLabel } from "@/lib/tasks/actor-label";
import { changeApiToken, createApiToken, revokeApiToken } from "@/lib/tokens";
import { listSetUpByToken } from "@/lib/tokens/set-up";
import { AgentMenu, NewAgentButton } from "./agent-forms";
import {
  CreateTokenForm,
  EditTokenForm,
  type TokenSettings,
} from "./token-forms";
import { TokenTable } from "./token-table";
import { accessText, gainText } from "./words";

vi.mock("next/cache", () => ({ refresh: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/tokens", () => ({
  changeApiToken: vi.fn(),
  createApiToken: vi.fn(),
  revokeApiToken: vi.fn(),
}));

vi.mock("@/lib/tokens/set-up", () => ({ listSetUpByToken: vi.fn() }));
vi.mock("@/lib/assistants", () => ({
  changeConnection: vi.fn(),
  endConnection: vi.fn(),
  renameConnection: vi.fn(),
}));

vi.mock("@/lib/agents", () => ({
  createAgent: vi.fn(),
  changeAgent: vi.fn(),
  deleteAgent: vi.fn(),
}));

// happy-dom knows no popovers.
HTMLElement.prototype.showPopover = () => {};
HTMLElement.prototype.hidePopover = () => {};
afterEach(cleanup);

/** Of a token for everything. */
const settings: TokenSettings = {
  ...{ id: "a", name: "Nachtlauf", version: 4 },
  ...{ readOnly: false, excludesPersonal: false, scope: null },
  levels: { projects: "manage", knowledge: "manage", bases: "manage" },
  chat: "none",
  rights: { delete: true, export: true, import: true, automate: false },
  limits: { requests: null, changes: null, concurrent: null },
  end: null,
};
const input = (role: "textbox" | "spinbutton" | "checkbox", name: RegExp) =>
  screen.getByRole<HTMLInputElement>(role, { name, hidden: true });
const level = (area: string) =>
  selectOf(screen.getByRole("combobox", { name: area, hidden: true }));
const choose = (area: string, value: string) =>
  act(async () => void fireEvent.change(level(area), { target: { value } }));
const levels = () => ["Projekte", "Wissen", "Bases"].map((a) => level(a).value);
const switches = () =>
  [/^Löschen/, /^Exportieren/, /^Importieren/, /^Webhooks und Regeln/].map(
    (name) => input("checkbox", name).checked,
  );
const click = (element: HTMLElement) =>
  act(async () => void fireEvent.click(element));
const submit = () =>
  act(async () => {
    fireEvent.submit(document.querySelector("form")!);
  });

it("keeps the restrictions of a token after a refusal and names a wrong limit", async () => {
  renderWithTexts(
    <AgentMenu
      agent={{ id: "g", name: "Martina", description: "" }}
      onNotice={() => {}}
      offered={{
        accountId: "u",
        today: "2026-01-01",
        lastWorkspaceId: null,
        accountName: "Miriam",
        workspaces: [
          {
            id: "w",
            name: "W",
            projects: [],
            teamspaces: [],
            bases: [],
            personal: [],
          },
        ],
        most: { requests: 600, changes: 6000, concurrent: 10 },
      }}
    />,
  );
  const open = async () => {
    await click(screen.getByRole("button", { name: "Aktionen für Martina" }));
    await click(
      screen.getByRole("menuitem", { name: "Token anlegen…", hidden: true }),
    );
  };
  await open();
  fireEvent.input(input("textbox", /^Wo läuft/), {
    target: { value: "Agent" },
  });
  expect(levels()).toEqual(["edit", "edit", "edit"]);
  expect(switches()).toEqual([true, false, false, false]);
  // Nobody gets it without choosing it.
  expect(level("Chat").value).toBe("none");
  await choose("Wissen", "none");
  await choose("Chat", "write");
  fireEvent.click(input("checkbox", /^Exportieren/));
  // The only workspace is preset.
  expect(input("checkbox", /^Workspace W/).checked).toBe(true);
  fireEvent.input(input("spinbutton", /^Anfragen/), { target: { value: "0" } });

  vi.mocked(createApiToken).mockResolvedValue({
    status: "invalid_limits",
    limits: ["requests"],
  });
  await submit();
  expect(createApiToken).toHaveBeenLastCalledWith(
    expect.anything(),
    expect.objectContaining({
      agentId: "g",
      levels: { projects: "edit", knowledge: "none", bases: "edit" },
      chat: "write",
      rights: { delete: true, export: true, import: false, automate: false },
      allWorkspaces: false,
      workspaceIds: ["w"],
      limits: { requests: 0, changes: null, concurrent: null },
    }),
  );
  expect(input("textbox", /^Wo läuft/).value).toBe("Agent");
  expect(levels()).toEqual(["edit", "none", "edit"]);
  expect(level("Chat").value).toBe("write");
  expect(switches()).toEqual([true, true, false, false]);
  expect(input("checkbox", /^Workspace W/).checked).toBe(true);
  const requests = input("spinbutton", /^Anfragen/);
  expect(requests.value).toBe("0");
  expect(requests.getAttribute("aria-invalid")).toBe("true");
  expect(requests.closest("details")!.open).toBe(true);
  expect(
    input("spinbutton", /^Gleichzeitige/).getAttribute("aria-invalid"),
  ).toBeNull();

  vi.mocked(createApiToken).mockResolvedValue({
    status: "created",
    token: "bkt_new",
    summary: { name: "Agent" } as never,
  });
  await submit();
  expect(screen.getByTestId("new-token").textContent).toBe("bkt_new");
  expect(screen.queryByRole("textbox", { hidden: true })).toBeNull();
  expect(document.activeElement?.textContent).toBe("Token kopieren");

  // It goes with the sheet, and the next one begins empty.
  fireEvent.click(screen.getByRole("button", { name: "Fertig" }));
  expect(document.documentElement.outerHTML).not.toContain("bkt_new");
  await open();
  expect(document.documentElement.outerHTML).not.toContain("bkt_new");
  expect(input("textbox", /^Wo läuft/).value).toBe("");
  expect(levels()).toEqual(["edit", "edit", "edit"]);
  expect(switches()).toEqual([true, false, false, false]);
  expect(input("spinbutton", /^Anfragen/).value).toBe("");
});

it("asks before it revokes a token, and offers nothing for a revoked one", async () => {
  const token = {
    agent: { id: "g", name: "Martina" },
    prefix: "bkt_abc…",
    scope: "Workspace W",
    rights: "Nur lesen",
    limits: null,
    created: "1. Jan. 2026",
    used: "nie",
    settings,
  };
  renderWithTexts(
    <TokenTable
      agents={[{ id: "g", name: "Martina", description: "Redaktion" }]}
      offered={null}
      tokens={[
        { ...token, id: "a", name: "Nachtlauf", revoked: null },
        {
          ...token,
          id: "b",
          name: "Alt",
          agent: { id: "x", name: "Gelöscht" },
          revoked: "2. Jan. 2026",
        },
      ]}
    />,
  );
  expect(
    screen.getByRole("list", { name: "Agent Martina" }).textContent,
  ).toContain("Nachtlauf");
  expect(
    screen.getByRole("list", { name: "Widerrufene Tokens" }).textContent,
  ).toContain("Agent „Gelöscht“");
  expect(
    screen.queryByRole("button", { name: "Aktionen für Token Alt" }),
  ).toBeNull();
  await click(
    screen.getByRole("button", { name: "Aktionen für Token Nachtlauf" }),
  );
  await click(
    screen.getByRole("menuitem", { name: "Widerrufen…", hidden: true }),
  );
  expect(revokeApiToken).not.toHaveBeenCalled();

  vi.mocked(revokeApiToken).mockResolvedValue({ status: "revoked" });
  await click(screen.getByRole("button", { name: "Jetzt widerrufen" }));
  expect(revokeApiToken).toHaveBeenCalledWith(expect.anything(), "a");
  expect(screen.getByRole("status").textContent).toBe(
    "Das Token ist widerrufen.",
  );
});

it("offers own projects and bases apart from those of the team", () => {
  const project = { archived: false, personal: false };
  renderWithTexts(
    <CreateTokenForm
      agent={{ id: "g", name: "Martina" }}
      accountId="u"
      today="2026-01-01"
      lastWorkspaceId={null}
      accountName="Miriam"
      onDone={() => {}}
      workspaces={[
        {
          id: "w",
          name: "W",
          projects: [
            { ...project, id: "o", name: "Garten", personal: true },
            { ...project, id: "t", name: "Zaun" },
          ],
          teamspaces: [],
          bases: [
            { ...project, id: "x", name: "Lesestoff", personal: true },
            { ...project, id: "y", name: "Lager" },
            { ...project, id: "z", name: "Alt", archived: true },
          ],
          personal: [],
        },
      ]}
      most={{ requests: 600, changes: 6000, concurrent: 10 }}
    />,
  );
  expect(
    screen
      .getAllByRole("checkbox", { name: /Projekt / })
      .map((box) => box.closest("label")!.textContent),
  ).toEqual(["Projekt Zaun", "Persönliches Projekt Garten"]);
  expect(
    screen
      .getAllByRole("checkbox", { name: /Base / })
      .map((box) => box.closest("label")!.textContent),
  ).toEqual([
    "Base Lager",
    "Base Alt (archiviert)",
    "Persönliche Base Lesestoff",
  ]);
});

it("previews the name of the agent as the history will show it", () => {
  renderWithTexts(
    <CreateTokenForm
      agent={{ id: "g", name: "Martina" }}
      accountId="u"
      today="2026-01-01"
      lastWorkspaceId={null}
      accountName="Miriam Vogt"
      workspaces={[]}
      most={{ requests: 600, changes: 6000, concurrent: 10 }}
      onDone={() => {}}
    />,
  );
  expect(screen.getByText(/^Erscheint als/).textContent).toBe(
    `Erscheint als ${actorLabel({ type: "agent", tokenName: "Martina", account: { name: "Miriam Vogt" } })}`,
  );
});

const place = (id: string) => ({
  id,
  name: id.toUpperCase(),
  projects: [],
  teamspaces: [],
  bases: [],
  personal: [],
});

it("presets the workspace somebody comes from and keeps a choice after a refusal", async () => {
  const open = (last: string | null, chosen: string | null = null) => {
    cleanup();
    sessionStorage.clear();
    if (last) sessionStorage.setItem("qatlas-one-last-work:u", last);
    renderWithTexts(
      <CreateTokenForm
        agent={{ id: "g", name: "Martina" }}
        accountId="u"
        today="2026-01-01"
        lastWorkspaceId={chosen}
        accountName="Miriam"
        workspaces={[place("a"), place("b")]}
        most={{ requests: 600, changes: 6000, concurrent: 10 }}
        onDone={() => {}}
      />,
    );
  };
  const boxes = () =>
    ["A", "B"].map(
      (name) => input("checkbox", new RegExp(`^Workspace ${name}`)).checked,
    );
  for (const last of [null, "/hinweise", "/workspaces/fremd/projekte"]) {
    open(last);
    expect(boxes(), String(last)).toEqual([false, false]);
  }
  open("/workspaces/b?x=1");
  expect(boxes()).toEqual([false, true]);
  open("/workspaces/b", "a");
  expect(boxes()).toEqual([false, true]);
  open("/hinweise", "fremd");
  expect(boxes()).toEqual([false, false]);
  open("/hinweise", "b");
  expect(boxes()).toEqual([false, true]);

  fireEvent.click(input("checkbox", /^Workspace B/));
  vi.mocked(createApiToken).mockResolvedValue({ status: "empty_scope" });
  await submit();
  expect(boxes()).toEqual([false, false]);
  const some = screen.getByRole("radio", { name: /^Einzelne/ });
  expect(some.getAttribute("aria-invalid")).toBe("true");
  expect(some.getAttribute("aria-describedby")).toBe("token-scope-error");
  expect(document.getElementById("token-scope-error")!.textContent).toContain(
    "mindestens einen",
  );

  // Behind "all" the ticked boxes do not count.
  fireEvent.click(input("checkbox", /^Workspace A/));
  fireEvent.click(screen.getByRole("radio", { name: /^Alle Workspaces/ }));
  await submit();
  expect(createApiToken).toHaveBeenLastCalledWith(
    expect.anything(),
    expect.objectContaining({ allWorkspaces: true, workspaceIds: [] }),
  );
});

it("marks a token for all workspaces in the list", () => {
  renderWithTexts(
    <TokenTable
      agents={[{ id: "g", name: "Martina", description: "" }]}
      offered={null}
      tokens={[
        {
          id: "a",
          name: "Nachtlauf",
          agent: { id: "g", name: "Martina" },
          prefix: "bkt_abc…",
          scope: null,
          rights: "Nur lesen",
          limits: null,
          created: "1. Jan. 2026",
          used: "nie",
          revoked: null,
          settings,
        },
      ]}
    />,
  );
  expect(screen.getByText("Alle Workspaces, auch künftige").tagName).toBe("B");
});

it("changes a token from what it is, and asks before it gets more", async () => {
  const project = {
    ...{ id: "p", name: "Zaun", archived: false, personal: false },
  };
  const gone = { name: null, workspaceId: null, workspaceName: null };
  renderWithTexts(
    <TokenTable
      agents={[{ id: "g", name: "Martina", description: "" }]}
      offered={{
        ...{ accountId: "u", accountName: "Miriam", lastWorkspaceId: "b" },
        today: "2026-01-01",
        workspaces: [{ ...place("a"), projects: [project] }, place("b")],
        most: { requests: 600, changes: 6000, concurrent: 10 },
      }}
      tokens={[
        {
          ...{ id: "a", name: "Nachtlauf", prefix: "bkt_abc…" },
          agent: { id: "g", name: "Martina" },
          ...{ scope: "Projekt Zaun", rights: "Nur lesen", limits: null },
          ...{ created: "1. Jan. 2026", used: "nie", revoked: null },
          settings: {
            ...{ ...settings, readOnly: true },
            rights: {
              delete: false,
              export: true,
              import: false,
              automate: false,
            },
            scope: {
              workspaces: [],
              projects: [
                {
                  ...{ id: "p", name: "Zaun" },
                  ...{ workspaceId: "a", workspaceName: "A" },
                },
                { id: "x", ...gone },
              ],
              ...{ teamspaces: [], bases: [], personal: [] },
            },
            // More than the instance allows by now.
            limits: { requests: 900, changes: null, concurrent: null },
          },
        },
      ]}
    />,
  );
  await click(
    screen.getByRole("button", { name: "Aktionen für Token Nachtlauf" }),
  );
  // That of the agent has one as well.
  const menu = screen.getByRole("menu", {
    name: "Aktionen für Token Nachtlauf",
    hidden: true,
  });
  await click(
    within(menu).getByRole("menuitem", { name: "Bearbeiten…", hidden: true }),
  );
  expect(input("textbox", /^Wo läuft/).value).toBe("Nachtlauf");
  const radio = (name: RegExp) =>
    screen.getByRole<HTMLInputElement>("radio", { name, hidden: true });
  expect(radio(/^Nur lesen wie bisher/).checked).toBe(true);
  // What "choose levels" starts from, so that it widens nothing.
  expect(levels()).toEqual(["read", "read", "read"]);
  // Saving other things keeps the state exactly. The chat is apart from it.
  await choose("Chat", "read");
  vi.mocked(changeApiToken).mockResolvedValue({ status: "invalid_name" });
  await submit();
  const unchanged = vi.mocked(changeApiToken).mock.lastCall![2];
  expect(unchanged.readOnly).toBe(true);
  expect(unchanged.levels).toBeUndefined();
  expect(unchanged.chat).toBe("read");
  await choose("Chat", "none");
  expect(unchanged.rights).toBeUndefined();
  vi.mocked(changeApiToken).mockClear();
  // No preset of the workspace that somebody comes from.
  expect(input("checkbox", /^Workspace B/).checked).toBe(false);
  expect(input("checkbox", /^Projekt Zaun/).checked).toBe(true);
  expect(input("checkbox", /^Projekt nicht mehr erreichbar/).checked).toBe(
    true,
  );
  const requests = input("spinbutton", /^Anfragen/);
  expect([requests.value, requests.max]).toEqual(["900", "900"]);

  await click(radio(/^Stufen wählen/));
  await choose("Bases", "edit");
  vi.mocked(changeApiToken).mockResolvedValue({
    status: "needs_confirmation",
    gains: [
      { kind: "write" },
      { kind: "workspace", id: "b", name: "B", personal: false },
      {
        ...{ kind: "place", place: "project", id: "p", name: "Garten" },
        ...{ personal: true, workspaceName: "A" },
      },
      { kind: "limit", limit: "requests", from: 5, to: null },
    ],
  });
  await submit();
  const sent = {
    ...{ version: 4, projectIds: ["p", "x"] },
    levels: { projects: "read", knowledge: "read", bases: "edit" },
    rights: { delete: false, export: true, import: false, automate: false },
    ...{ allWorkspaces: false, workspaceIds: [] },
    limits: { requests: 900, changes: null, concurrent: null },
  };
  expect(changeApiToken).toHaveBeenLastCalledWith(
    expect.anything(),
    "a",
    expect.objectContaining({ ...sent, confirmed: [] }),
  );
  const question = () =>
    screen.queryByRole("dialog", { name: "Mehr Rechte geben", hidden: true });
  expect(
    within(question()!)
      .getAllByRole("listitem", { hidden: true })
      .map((item) => item.textContent),
  ).toEqual([
    "Schreiben, bisher nur lesen",
    "Der ganze Workspace B, auch spätere Orte darin, ohne persönliche Bereiche",
    "Persönliches Projekt Garten (Workspace A)",
    "Anfragen je Minute: nur noch die Grenze dieser Instanz, bisher höchstens 5",
  ]);
  // Taken back, the form is as it was.
  await click(within(question()!).getByRole("button", { name: "Abbrechen" }));
  expect(question()).toBeNull();
  expect(radio(/^Stufen wählen/).checked).toBe(true);
  expect(levels()).toEqual(["read", "read", "edit"]);
  expect(changeApiToken).toHaveBeenCalledTimes(1);

  await submit();
  vi.mocked(changeApiToken).mockResolvedValue({ status: "version_conflict" });
  const confirm = () =>
    click(screen.getByRole("button", { name: "Rechte erweitern" }));
  await confirm();
  expect(changeApiToken).toHaveBeenLastCalledWith(
    expect.anything(),
    "a",
    expect.objectContaining({
      ...sent,
      confirmed: [
        "write",
        "workspace:b:team",
        "place:p",
        "limit:requests:none",
      ],
    }),
  );
  expect(question()).toBeNull();
  expect(screen.getByRole("alert", { hidden: true }).textContent).toContain(
    "inzwischen geändert",
  );

  vi.mocked(changeApiToken).mockResolvedValue({
    status: "changed",
    summary: {} as never,
  });
  await submit();
  expect(screen.queryByRole("textbox", { hidden: true })).toBeNull();
  expect(screen.getByRole("status").textContent).toContain("ist geändert");
});

it("creates an agent and keeps the input after a refusal", async () => {
  renderWithTexts(<NewAgentButton />);
  await click(screen.getByRole("button", { name: "Agent" }));
  fireEvent.input(input("textbox", /^Name/), { target: { value: "Martina" } });
  fireEvent.input(input("textbox", /^Rolle/), { target: { value: "Text" } });
  vi.mocked(createAgent).mockResolvedValue({ status: "name_taken" });
  await submit();
  expect(screen.getByRole("alert", { hidden: true }).textContent).toContain(
    "schon einen Agent",
  );
  expect(input("textbox", /^Name/).value).toBe("Martina");

  vi.mocked(createAgent).mockResolvedValue({
    status: "created",
    agent: {} as never,
  });
  await submit();
  expect(createAgent).toHaveBeenLastCalledWith(expect.anything(), {
    name: "Martina",
    description: "Text",
  });
  expect(screen.queryByRole("textbox", { hidden: true })).toBeNull();
});

it("renames an agent and asks before it deletes one", async () => {
  const onNotice = vi.fn();
  renderWithTexts(
    <AgentMenu
      agent={{ id: "g", name: "Martina", description: "Redaktion" }}
      offered={null}
      onNotice={onNotice}
    />,
  );
  const choose = async (item: string) => {
    await click(screen.getByRole("button", { name: "Aktionen für Martina" }));
    await click(screen.getByRole("menuitem", { name: item, hidden: true }));
  };
  await choose("Bearbeiten…");
  fireEvent.input(input("textbox", /^Name/), { target: { value: "Marta" } });
  vi.mocked(changeAgent).mockResolvedValue({
    status: "changed",
    agent: {} as never,
  });
  await submit();
  expect(changeAgent).toHaveBeenCalledWith(expect.anything(), "g", {
    name: "Marta",
    description: "Redaktion",
  });

  await choose("Löschen…");
  const asked = screen.getByRole("dialog", { hidden: true }).textContent;
  expect(asked).toContain("widerrufen");
  expect(asked).toContain("behalten seinen Namen");
  expect(deleteAgent).not.toHaveBeenCalled();
  vi.mocked(deleteAgent).mockResolvedValue({ status: "deleted" });
  await click(screen.getByRole("button", { name: "Jetzt löschen" }));
  expect(deleteAgent).toHaveBeenCalledWith(expect.anything(), "g");
  expect(onNotice).toHaveBeenLastCalledWith(
    expect.objectContaining({ tone: "info" }),
  );
});

it("says at the levels that a token needs access somewhere, and offers reading only from before to nobody", async () => {
  renderWithTexts(
    <CreateTokenForm
      agent={{ id: "g", name: "Martina" }}
      accountId="u"
      today="2026-01-01"
      lastWorkspaceId={null}
      accountName="Miriam"
      workspaces={[]}
      most={{ requests: 600, changes: 6000, concurrent: 10 }}
      onDone={() => {}}
    />,
  );
  expect(screen.queryByRole("radio", { name: /^Nur lesen/ })).toBeNull();
  for (const area of ["Projekte", "Wissen", "Bases"]) {
    await choose(area, "none");
  }
  vi.mocked(createApiToken).mockResolvedValue({ status: "no_access" });
  await submit();
  expect(screen.getByRole("alert", { hidden: true }).textContent).toContain(
    "mindestens einem Bereich",
  );
  expect(
    screen
      .getByRole("combobox", { name: "Wissen", hidden: true })
      .getAttribute("aria-describedby"),
  ).toContain("token-levels-error");
  expect(levels()).toEqual(["none", "none", "none"]);
});

it("words what a token may do in the list", () => {
  const all = { delete: true, export: true, import: true, automate: false };
  const managing = {
    projects: "manage",
    knowledge: "manage",
    bases: "manage",
  } as const;
  const chat = "none";
  expect(
    accessText({ ...{ readOnly: true, levels: managing, chat }, rights: all }),
  ).toBe("Nur lesen wie bisher · Zusatzrechte: Exportieren");
  // In the chat it can delete what it wrote, but changes nothing else.
  expect(
    accessText({
      ...{ readOnly: true, levels: managing, chat: "write", rights: all },
    }),
  ).toBe(
    "Nur lesen wie bisher, Chat: Schreiben · Zusatzrechte: Löschen, Exportieren",
  );
  expect(
    accessText({
      readOnly: false,
      levels: { projects: "read", knowledge: "none", bases: "edit" },
      chat,
      rights: { delete: false, export: false, import: false, automate: false },
    }),
  ).toBe(
    "Projekte: Lesen, Wissen: kein Zugriff, Bases: Bearbeiten · Zusatzrechte: keine",
  );
});

const connection = {
  id: "c",
  agent: { id: "g", name: "Claude" },
  name: "Claude",
  assistant: "Claude",
  scope: "Workspace W",
  rights: "Projekte: Bearbeiten",
  created: "1. Jan. 2026",
  used: "nie",
  revoked: null,
  settings: { ...settings, id: "c", name: "Claude", excludesPersonal: true },
};

it("shows a connection at its agent, without anything of a token, and ends it after asking", async () => {
  renderWithTexts(
    <TokenTable
      agents={[{ id: "g", name: "Claude", description: "" }]}
      tokens={[]}
      connections={[connection]}
      offered={{
        accountId: "u",
        lastWorkspaceId: null,
        accountName: "Miriam",
        today: "2026-01-01",
        workspaces: [],
        most: { requests: 600, changes: 100, concurrent: 10 },
      }}
    />,
  );
  const list = screen.getByRole("list", {
    name: "Verbindungen von Agent Claude",
  });
  expect(list.textContent).toContain("Zuletzt genutzt: nie");
  expect(list.textContent).not.toContain("Noch kein Token");
  await click(screen.getByRole("button", { name: "Aktionen für Claude" }));
  expect(
    screen.queryByRole("menuitem", { name: "Token anlegen…", hidden: true }),
  ).toBeNull();

  await click(
    screen.getByRole("button", {
      name: "Aktionen für die Verbindung „Claude“",
    }),
  );
  await click(
    screen.getByRole("menuitem", {
      name: "Verbindung trennen…",
      hidden: true,
    }),
  );
  expect(document.body.textContent).toContain(
    "Claude verliert über diese Verbindung sofort den Zugang. Was er geschrieben hat, bleibt.",
  );
  expect(endConnection).not.toHaveBeenCalled();
  vi.mocked(endConnection).mockResolvedValue({ status: "revoked" });
  await click(screen.getByRole("button", { name: "Trennen" }));
  expect(endConnection).toHaveBeenCalledWith(expect.anything(), "c");
});

it("changes a connection with its rights and personal areas said, and asks before it gets more", async () => {
  vi.mocked(changeConnection).mockResolvedValue({
    status: "needs_confirmation",
    gains: [{ kind: "right", right: "delete" }],
  });
  renderWithTexts(
    <TokenTable
      agents={[{ id: "g", name: "Claude", description: "" }]}
      tokens={[]}
      connections={[connection]}
      offered={{
        accountId: "u",
        lastWorkspaceId: null,
        accountName: "Miriam",
        today: "2026-01-01",
        workspaces: [],
        most: { requests: 600, changes: 100, concurrent: 10 },
      }}
    />,
  );
  await click(
    screen.getByRole("button", {
      name: "Aktionen für die Verbindung „Claude“",
    }),
  );
  await click(
    within(
      screen.getByRole("menu", {
        name: "Aktionen für die Verbindung „Claude“",
        hidden: true,
      }),
    ).getByRole("menuitem", { name: "Bearbeiten…", hidden: true }),
  );
  expect(screen.queryByRole("textbox", { hidden: true })).toBeNull();
  expect(
    screen.queryByRole("checkbox", { name: /^Webhooks/, hidden: true }),
  ).toBeNull();
  await submit();
  expect(changeConnection).toHaveBeenCalledWith(
    expect.anything(),
    "c",
    expect.objectContaining({
      version: 4,
      excludesPersonal: true,
      rights: { delete: true, export: true, import: true, automate: false },
    }),
  );
  expect(document.body.textContent).toContain(
    "Die Verbindung „Claude“ darf dann zusätzlich:",
  );
});

it("tells the connections of one assistant apart by their names, and renames one", async () => {
  const named = ["Notebook Büro", "Notebook Küche"].map((name, i) => ({
    ...connection,
    id: `c${i}`,
    name,
    agent: { id: `g${i}`, name: i ? "Claude (2)" : "Claude" },
  }));
  renderWithTexts(
    <TokenTable
      agents={named.map(({ agent }) => ({ ...agent, description: "" }))}
      tokens={[]}
      connections={named}
      offered={null}
    />,
  );
  expect(screen.getByText("Notebook Büro")).toBeDefined();
  expect(screen.getByText("Notebook Küche")).toBeDefined();
  // Neither of the agents has a place among the tokens.
  expect(screen.queryByRole("list", { name: /^Agent / })).toBeNull();

  const actions = "Aktionen für die Verbindung „Notebook Büro“";
  await click(screen.getByRole("button", { name: actions }));
  await click(
    within(screen.getByRole("menu", { name: actions, hidden: true })).getByRole(
      "menuitem",
      { name: "Umbenennen…", hidden: true },
    ),
  );
  fireEvent.change(
    screen.getByRole("textbox", { name: /^Name/, hidden: true }),
    { target: { value: "Rechner" } },
  );
  vi.mocked(renameConnection).mockResolvedValue({ status: "renamed" });
  await submit();
  expect(renameConnection).toHaveBeenCalledWith(
    expect.anything(),
    "c0",
    "Rechner",
  );
});

const EXPIRY = { name: "Gültig", hidden: true } as const;
const expiry = () => selectOf(screen.getByRole("combobox", EXPIRY));
const chooseExpiry = (value: string) =>
  act(async () => void fireEvent.change(expiry(), { target: { value } }));
const until = () =>
  document.querySelector<HTMLInputElement>('input[name="until"]')!;
const offeredEnds = () => [...expiry().options].map((option) => option.text);
const sentExpiry = (input: unknown) => (input as { expiry?: unknown }).expiry;

it("offers every end for a new token, 90 days to begin with, and an own date from today", async () => {
  renderWithTexts(
    <CreateTokenForm
      agent={{ id: "g", name: "Martina" }}
      accountId="u"
      today="2026-01-01"
      lastWorkspaceId={null}
      accountName="Miriam"
      workspaces={[]}
      most={{ requests: 600, changes: 6000, concurrent: 10 }}
      onDone={() => {}}
    />,
  );
  expect(offeredEnds()).toEqual([
    ...["7 Tage", "30 Tage", "90 Tage", "6 Monate", "12 Monate"],
    ...["Eigenes Datum", "Unbegrenzt"],
  ]);
  expect(expiry().value).toBe("90d");
  const sent = () => sentExpiry(vi.mocked(createApiToken).mock.lastCall![1]);
  vi.mocked(createApiToken).mockResolvedValue({ status: "invalid_expiry" });
  await submit();
  expect(sent()).toBe("90d");
  await chooseExpiry("never");
  await submit();
  expect(sent()).toBe("never");

  await chooseExpiry("date");
  expect(until().min).toBe("2026-01-01");
  // A day that is over does not hold back another choice.
  fireEvent.change(until(), { target: { value: "2025-01-01" } });
  await chooseExpiry("7d");
  await submit();
  expect(sent()).toBe("7d");

  await chooseExpiry("date");
  fireEvent.change(until(), { target: { value: "2026-03-01" } });
  await submit();
  expect(sent()).toEqual({ until: "2026-03-01" });
  expect([expiry().value, until().value]).toEqual(["date", "2026-03-01"]);
  expect(document.getElementById("token-expiry-error")!.textContent).toContain(
    "Ablaufdatum",
  );
  expect(screen.getAllByRole("alert", { hidden: true })).toHaveLength(1);
});

it("marks an expired token apart from a revoked one and keeps its end unless it is changed", async () => {
  const token = {
    ...{ agent: { id: "g", name: "Martina" }, prefix: "bkt_abc…" },
    ...{ scope: null, rights: "Nur lesen", limits: null },
    ...{ created: "1. Jan. 2026", used: "nie", revoked: null },
  };
  renderWithTexts(
    <TokenTable
      agents={[{ id: "g", name: "Martina", description: "" }]}
      offered={{
        ...{ accountId: "u", accountName: "Miriam", lastWorkspaceId: null },
        today: "2026-03-01",
        workspaces: [],
        most: { requests: 600, changes: 6000, concurrent: 10 },
      }}
      tokens={[
        {
          ...{ ...token, id: "a", name: "Nachtlauf" },
          settings: {
            ...settings,
            end: { date: "2. Feb. 2026", isOver: true },
          },
        },
      ]}
    />,
  );
  const list = screen.getByRole("list", { name: "Agent Martina" });
  expect(list.textContent).toContain("Abgelaufen am 2. Feb. 2026");
  expect(list.textContent).toContain("Kein gültiges Token");
  expect(screen.queryByRole("list", { name: "Widerrufene Tokens" })).toBeNull();

  await click(
    screen.getByRole("button", { name: "Aktionen für Token Nachtlauf" }),
  );
  const menu = screen.getByRole("menu", {
    name: "Aktionen für Token Nachtlauf",
    hidden: true,
  });
  expect(
    within(menu).getByRole("menuitem", { name: "Widerrufen…", hidden: true }),
  ).toBeDefined();
  await click(
    within(menu).getByRole("menuitem", { name: "Bearbeiten…", hidden: true }),
  );
  expect(expiry().value).toBe("keep");
  expect(offeredEnds()[0]).toBe("Bleibt abgelaufen (2. Feb. 2026)");
  const sent = () => sentExpiry(vi.mocked(changeApiToken).mock.lastCall![2]);
  vi.mocked(changeApiToken).mockResolvedValue({ status: "invalid_name" });
  await submit();
  expect(sent()).toBeUndefined();

  await chooseExpiry("30d");
  vi.mocked(changeApiToken).mockResolvedValue({ status: "limit_reached" });
  await submit();
  expect(sent()).toBe("30d");
  expect(expiry().getAttribute("value") ?? expiry().value).toBe("30d");
  expect(document.getElementById("token-expiry-error")!.textContent).toContain(
    "zu viele aktive Tokens",
  );
});

it("says what turning on webhooks and rules means", () => {
  renderWithTexts(
    <EditTokenForm
      token={settings}
      workspaces={[]}
      most={{ requests: 600, changes: 6000, concurrent: 10 }}
      today="2026-01-01"
      onDone={() => {}}
      onSaved={() => {}}
    />,
  );
  const hint = input("checkbox", /^Webhooks und Regeln/).getAttribute(
    "aria-describedby",
  )!;
  expect(document.getElementById(hint)!.textContent).toMatch(
    /laufen weiter.*widerrufen.*fremden Server/,
  );
  expect(gainText({ kind: "right", right: "automate" })).toMatch(
    /^Webhooks und Regeln einrichten.*laufen weiter/,
  );
});

it("names at revoking what the token has set up, and revokes also if that fails", async () => {
  const row = {
    ...{ id: "a", name: "Nachtlauf", prefix: "bk_…", scope: null },
    agent: { id: "g", name: "Martina" },
    ...{ rights: "", limits: null, created: "", used: "nie", revoked: null },
    settings,
  };
  const ask = async () => {
    cleanup();
    renderWithTexts(
      <TokenTable
        agents={[{ id: "g", name: "Martina", description: "" }]}
        tokens={[row]}
        offered={null}
      />,
    );
    await click(
      screen.getByRole("button", { name: "Aktionen für Token Nachtlauf" }),
    );
    await click(
      screen.getByRole("menuitem", { name: "Widerrufen…", hidden: true }),
    );
  };
  const place = { id: "p", name: "Web", workspaceId: "w", inTrash: false };

  vi.mocked(listSetUpByToken).mockResolvedValue({
    status: "ok",
    items: [
      {
        ...{ kind: "webhook", id: "h", active: true, trigger: null },
        ...{ action: null, url: "https://example.test/in" },
        place: { ...place, kind: "project" },
      },
      {
        ...{ kind: "automation", id: "r", active: false, url: null },
        ...{ trigger: "entry.created", action: "notify" },
        place: { ...place, kind: "base" },
      },
    ],
  });
  await ask();
  expect(
    screen
      .getByRole("link", {
        name: "Webhook an https://example.test/in",
        hidden: true,
      })
      .getAttribute("href"),
  ).toBe("/workspaces/w/projekte/p/einstellungen/webhooks");
  expect(
    screen
      .getByRole("link", { name: /^Regel: Neuer Eintrag/, hidden: true })
      .getAttribute("href"),
  ).toBe("/workspaces/w/bases/p/regeln");
  expect(document.body.textContent).toContain(
    "laufen nach dem Widerruf weiter",
  );

  vi.mocked(listSetUpByToken).mockResolvedValue({ status: "ok", items: [] });
  await ask();
  expect(document.body.textContent).not.toContain("Webhooks und Regeln");

  vi.mocked(listSetUpByToken).mockRejectedValue(new Error("offline"));
  vi.mocked(revokeApiToken).mockResolvedValue({ status: "revoked" });
  await ask();
  expect(screen.getByRole("alert", { hidden: true }).textContent).toContain(
    "nicht geladen",
  );
  await click(
    screen.getByRole("button", { name: "Jetzt widerrufen", hidden: true }),
  );
  expect(revokeApiToken).toHaveBeenCalledWith(expect.anything(), "a");
});
