// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { createAgent, deleteAgent, changeAgent } from "@/lib/agents";
import { actorLabel } from "@/lib/tasks/actor-label";
import { createApiToken, revokeApiToken } from "@/lib/tokens";
import { AgentMenu, NewAgentButton } from "./agent-forms";
import { CreateTokenForm } from "./token-forms";
import { TokenTable } from "./token-table";

vi.mock("next/cache", () => ({ refresh: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/tokens", () => ({
  createApiToken: vi.fn(),
  revokeApiToken: vi.fn(),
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

const input = (role: "textbox" | "spinbutton" | "checkbox", name: RegExp) =>
  screen.getByRole<HTMLInputElement>(role, { name, hidden: true });
const click = (element: HTMLElement) =>
  act(async () => void fireEvent.click(element));
const submit = () =>
  act(async () => {
    fireEvent.submit(document.querySelector("form")!);
  });

it("keeps the restrictions of a token after a refusal and names a wrong limit", async () => {
  render(
    <AgentMenu
      agent={{ id: "g", name: "Martina", description: "" }}
      onNotice={() => {}}
      offered={{
        accountId: "u",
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
  fireEvent.click(input("checkbox", /^Nur lesen/));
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
      readOnly: true,
      allWorkspaces: false,
      workspaceIds: ["w"],
      limits: { requests: 0, changes: null, concurrent: null },
    }),
  );
  expect(input("textbox", /^Wo läuft/).value).toBe("Agent");
  expect(input("checkbox", /^Nur lesen/).checked).toBe(true);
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
  expect(input("checkbox", /^Nur lesen/).checked).toBe(false);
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
  };
  render(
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
  render(
    <CreateTokenForm
      agent={{ id: "g", name: "Martina" }}
      accountId="u"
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
  render(
    <CreateTokenForm
      agent={{ id: "g", name: "Martina" }}
      accountId="u"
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
    if (last) sessionStorage.setItem("buketz-last-work:u", last);
    render(
      <CreateTokenForm
        agent={{ id: "g", name: "Martina" }}
        accountId="u"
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
  render(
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
        },
      ]}
    />,
  );
  expect(screen.getByText("Alle Workspaces, auch künftige").tagName).toBe("B");
});

it("creates an agent and keeps the input after a refusal", async () => {
  render(<NewAgentButton />);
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
  render(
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
