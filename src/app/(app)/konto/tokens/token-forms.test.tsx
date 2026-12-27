// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { actorLabel } from "@/lib/tasks/actor-label";
import { createApiToken, revokeApiToken } from "@/lib/tokens";
import { CreateTokenForm, NewTokenButton } from "./token-forms";
import { TokenTable } from "./token-table";

vi.mock("next/cache", () => ({ refresh: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/tokens", () => ({
  createApiToken: vi.fn(),
  revokeApiToken: vi.fn(),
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
    fireEvent.submit(input("textbox", /^Name/).form!);
  });

it("keeps the restrictions of a token after a refusal and names a wrong limit", async () => {
  render(
    <NewTokenButton
      accountName="Miriam"
      workspaces={[
        {
          id: "w",
          name: "W",
          projects: [],
          teamspaces: [],
          bases: [],
          personal: [],
        },
      ]}
      most={{ requests: 600, changes: 6000, concurrent: 10 }}
    />,
  );
  const open = () =>
    fireEvent.click(screen.getByRole("button", { name: "Token" }));
  open();
  fireEvent.input(input("textbox", /^Name/), { target: { value: "Agent" } });
  fireEvent.click(input("checkbox", /^Nur lesen/));
  fireEvent.click(input("checkbox", /^Workspace W/));
  fireEvent.input(input("spinbutton", /^Anfragen/), { target: { value: "0" } });

  vi.mocked(createApiToken).mockResolvedValue({
    status: "invalid_limits",
    limits: ["requests"],
  });
  await submit();
  expect(createApiToken).toHaveBeenLastCalledWith(
    expect.anything(),
    expect.objectContaining({
      readOnly: true,
      workspaceIds: ["w"],
      limits: { requests: 0, changes: null, concurrent: null },
    }),
  );
  expect(input("textbox", /^Name/).value).toBe("Agent");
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
  open();
  expect(document.documentElement.outerHTML).not.toContain("bkt_new");
  expect(input("textbox", /^Name/).value).toBe("");
  expect(input("checkbox", /^Nur lesen/).checked).toBe(false);
  expect(input("spinbutton", /^Anfragen/).value).toBe("");
});

it("asks before it revokes a token, and offers nothing for a revoked one", async () => {
  const token = {
    prefix: "bkt_abc…",
    scope: "Nur lesen: Workspace W",
    limits: null,
    created: "1. Jan. 2026",
    used: "nie",
  };
  render(
    <TokenTable
      tokens={[
        { ...token, id: "a", name: "Nachtlauf", revoked: null },
        { ...token, id: "b", name: "Alt", revoked: "2. Jan. 2026" },
      ]}
    />,
  );
  expect(screen.queryByRole("button", { name: "Aktionen für Alt" })).toBeNull();
  await click(screen.getByRole("button", { name: "Aktionen für Nachtlauf" }));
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

it("previews the name the history will show, whatever is typed", () => {
  render(
    <CreateTokenForm
      accountName="Miriam Vogt"
      workspaces={[]}
      most={{ requests: 600, changes: 6000, concurrent: 10 }}
      onDone={() => {}}
    />,
  );
  const preview = () => screen.getByText(/^Erscheint als/).textContent;
  const type = (value: string) =>
    fireEvent.change(input("textbox", /^Name/), { target: { value } });
  const shown = (tokenName: string) =>
    `Erscheint als ${actorLabel({ type: "agent", tokenName, account: { name: "Miriam Vogt" } })}`;
  expect(preview()).toBe(shown("…"));
  for (const name of ["Nachtlauf", "x".repeat(60), "‚A‘ für <b>Admin</b> 🤖"]) {
    type(name);
    expect(preview()).toBe(shown(name));
  }
  // Stored trimmed, refused with control characters.
  type("  Nachtlauf  ");
  expect(preview()).toBe(shown("Nachtlauf"));
  for (const refused of ["   ", "a\u0007b"]) {
    type(refused);
    expect(preview()).toBe(shown("…"));
  }
});
