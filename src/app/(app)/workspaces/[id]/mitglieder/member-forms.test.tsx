// @vitest-environment happy-dom
import {
  within,
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ComponentProps } from "react";
import {
  approversAction,
  startInspectionAction,
} from "@/app/_ui/inspection/actions";
import { dropUnsent } from "@/app/_ui/use-save";
import {
  addMemberAction,
  changeRoleAction,
  deletionDayAction,
  removeMemberAction,
  resendInvitationAction,
  revokeInvitationAction,
} from "./actions";
import { AddMemberForm, MemberTable } from "./member-forms";
import { dateInputOf } from "@/app/_ui/date-test";
import { selectOf } from "@/app/_ui/select-test";

const push = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));
vi.mock("@/app/_ui/inspection/actions", () => ({
  approversAction: vi.fn(),
  startInspectionAction: vi.fn(),
}));
vi.mock("./actions", () => ({
  addMemberAction: vi.fn(),
  changeRoleAction: vi.fn(),
  deletionDayAction: vi.fn(async () => ({ day: null })),
  removeMemberAction: vi.fn(),
  resendInvitationAction: vi.fn(),
  revokeInvitationAction: vi.fn(),
}));

// The test environment has no popovers.
HTMLElement.prototype.hidePopover ??= () => {};

afterEach(() => {
  cleanup();
  dropUnsent();
  vi.clearAllMocks();
});

const roles = [
  {
    id: "member",
    name: "Mitglied",
    permissions: ["projects.create"],
    isOwner: false,
  },
  {
    id: "admin",
    name: "Admin",
    permissions: ["projects.create", "members.manage"],
    isOwner: false,
  },
  {
    id: "owner",
    name: "Owner",
    permissions: ["projects.create", "members.manage", "places.manage"],
    isOwner: true,
  },
];
const person = (userId: string, roleId: string, canChange = true) => ({
  id: userId,
  userId,
  name: userId,
  email: `${userId}@example.org`,
  roleId,
  roleName: roles.find((role) => role.id === roleId)!.name,
  isOwner: roleId === "owner",
  canChange,
  groups: userId === "Ben" ? [{ id: "g", name: "Vertrieb" }] : [],
});

const table = (
  assignable = roles,
  canChangeOwner = true,
  opening: ComponentProps<typeof MemberTable>["opening"] = null,
) =>
  render(
    <MemberTable
      opening={opening}
      accountId="Anna"
      workspaceId="w"
      readAt={1}
      roles={assignable}
      members={[
        person("Anna", "admin"),
        person("Ben", "member"),
        person("Cleo", "owner", canChangeOwner),
      ]}
      invitations={[
        {
          id: "i",
          email: "neu@example.org",
          roleName: "Mitglied",
          validity: "abgelaufen",
          canChange: true,
        },
      ]}
    />,
  );
const role = (name: string) =>
  selectOf(screen.getByLabelText(`Rolle von ${name}`));
const choose = (name: string, value: string) =>
  act(async () => fireEvent.change(role(name), { target: { value } }));
const press = (name: string | RegExp) =>
  act(async () =>
    fireEvent.click(screen.getByRole("button", { name, hidden: true })),
  );
const pick = (item: string) =>
  act(async () =>
    fireEvent.click(screen.getByRole("menuitem", { name: item, hidden: true })),
  );
const saved = (value: string) =>
  ({ status: "saved", value, version: 2 }) as const;

describe("the member table", () => {
  it("saves a stronger role at once", async () => {
    vi.mocked(changeRoleAction).mockResolvedValue(saved("admin"));
    table();
    await choose("Ben", "admin");
    const sent = vi.mocked(changeRoleAction).mock.calls[0]![1];
    expect(Object.fromEntries(sent)).toEqual({
      workspaceId: "w",
      userId: "Ben",
      roleId: "admin",
      base: "member",
    });
  });

  it.each([
    ["a weaker role", "Anna", "member", "darf im Workspace dann weniger"],
    ["giving the owner role", "Ben", "owner", "verwaltet dann jedes Projekt"],
    ["taking the owner role", "Cleo", "admin", "ist dann kein Owner mehr"],
  ])("asks before %s", async (_case, name, next, consequence) => {
    vi.mocked(changeRoleAction).mockResolvedValue(saved(next));
    table();
    await choose(name, next);
    expect(changeRoleAction).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog").textContent).toContain(consequence);
    await press("Rolle ändern");
    expect(changeRoleAction).toHaveBeenCalledTimes(1);
  });

  it("shows the refusal for the last owner at the row", async () => {
    vi.mocked(changeRoleAction).mockResolvedValue({
      status: "refused",
      message: "Der letzte aktive Owner bleibt Mitglied.",
      entered: "admin",
    });
    table();
    await choose("Cleo", "admin");
    await press("Rolle ändern");
    const row = role("Cleo").closest("tr")!;
    expect(row.textContent).toContain("Der letzte aktive Owner");
  });

  it("offers an admin no change of an owner", () => {
    table(roles.slice(0, 2), false);
    expect(screen.queryByLabelText("Rolle von Cleo")).toBeNull();
    const menu = screen.getByRole("menu", {
      name: "Aktionen für Cleo",
      hidden: true,
    });
    expect(menu.textContent).toContain("Zugriffe zeigen");
    expect(menu.textContent).not.toContain("Entfernen");
    expect(screen.getByText("Nur ein Owner kann das ändern")).toBeTruthy();
  });

  it("asks before removing a member", async () => {
    vi.mocked(removeMemberAction).mockResolvedValue({
      tone: "info",
      message: "Mitglied entfernt.",
    });
    table();
    await press("Aktionen für Ben");
    // Every row has its own menu; the one of Ben comes second.
    await act(async () =>
      fireEvent.click(
        screen.getAllByRole("menuitem", {
          name: "Entfernen…",
          hidden: true,
        })[1]!,
      ),
    );
    expect(removeMemberAction).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog").textContent).toContain(
      "Zuständigkeit für Aufgaben",
    );
    await press("Entfernen");
    const sent = vi.mocked(removeMemberAction).mock.calls[0]![1];
    expect(sent.get("userId")).toBe("Ben");
  });

  /** Every row has its own menu; this takes the one of the row at that place. */
  const askRemoval = async (name: string, at: number) => {
    await press(`Aktionen für ${name}`);
    await act(async () =>
      fireEvent.click(
        screen.getAllByRole("menuitem", { name: "Entfernen…", hidden: true })[
          at
        ]!,
      ),
    );
  };

  it("says before a removal when the personal area goes", async () => {
    vi.mocked(deletionDayAction).mockResolvedValue({ day: "23. Januar 2027" });
    table();
    await askRemoval("Ben", 1);
    expect(deletionDayAction).toHaveBeenCalledWith("w", "Ben");
    expect(screen.getByRole("dialog").textContent).toContain(
      "wird am 23. Januar 2027 gelöscht. Kommt Ben vorher zurück",
    );
    await press("Abbrechen");
    await askRemoval("Anna", 0);
    expect(screen.getByRole("dialog").textContent).toContain("exportieren");
  });

  it("says that the day could not be loaded", async () => {
    vi.mocked(deletionDayAction).mockRejectedValue(new Error("down"));
    table();
    await askRemoval("Ben", 1);
    expect(screen.getByRole("alert").textContent).toContain(
      "ließ sich nicht laden",
    );
  });

  it("sends an invitation again at once and asks before withdrawing it", async () => {
    vi.mocked(resendInvitationAction).mockResolvedValue({
      tone: "info",
      message: "Einladung verschickt.",
    });
    vi.mocked(revokeInvitationAction).mockResolvedValue({
      tone: "info",
      message: "Einladung zurückgezogen.",
    });
    table();
    await pick("Einladung erneut senden");
    expect(resendInvitationAction).toHaveBeenCalledTimes(1);
    await pick("Einladung zurückziehen…");
    expect(revokeInvitationAction).not.toHaveBeenCalled();
    await press("Zurückziehen");
    const sent = vi.mocked(revokeInvitationAction).mock.calls[0]![1];
    expect(sent.get("invitationId")).toBe("i");
  });
});

it("keeps what was entered for an existing address after a refusal only", async () => {
  const entered = { email: "a@example.org", name: "Anna", roleId: "admin" };
  vi.mocked(addMemberAction).mockResolvedValueOnce({
    tone: "error",
    message: "Die Person ist schon Mitglied.",
    entered,
  });
  render(<AddMemberForm workspaceId="w" roles={roles} />);
  const select = () => selectOf(screen.getByRole("combobox"));
  const input = (name: RegExp) =>
    screen.getByRole<HTMLInputElement>("textbox", { name });
  const shown = () => ({
    email: input(/E-Mail/).value,
    name: input(/Name/).value,
    roleId: select().value,
  });
  fireEvent.change(input(/E-Mail/), { target: { value: entered.email } });
  fireEvent.change(input(/Name/), { target: { value: entered.name } });
  fireEvent.change(select(), { target: { value: entered.roleId } });
  const send = () =>
    act(async () =>
      fireEvent.click(screen.getByRole("button", { name: "Einladen" })),
    );
  await send();
  expect(shown()).toEqual(entered);
  expect(screen.getByRole("alert").textContent).toContain("schon Mitglied");

  vi.mocked(addMemberAction).mockResolvedValueOnce({
    tone: "info",
    message: "Einladung verschickt.",
  });
  await send();
  const sent = vi.mocked(addMemberAction).mock.calls[1]![1];
  expect(Object.fromEntries(sent)).toEqual({ workspaceId: "w", ...entered });
  expect(shown()).toEqual({ email: "", name: "", roleId: "member" });
});

describe("opening a personal area", () => {
  const opening = {
    workspaceId: "w",
    today: "2026-12-24",
    asksSecondPerson: false,
    tellsAfterEnd: false,
    open: {},
  };
  const item = "Persönlichen Bereich öffnen";
  const offers = (name: string) =>
    screen
      .getByRole("menu", { name: `Aktionen für ${name}`, hidden: true })
      .textContent.includes(item);
  const openFor = (name: string) =>
    act(async () =>
      fireEvent.click(
        within(
          screen.getByRole("menu", {
            name: `Aktionen für ${name}`,
            hidden: true,
          }),
        ).getByRole("menuitem", {
          name: "Persönlichen Bereich öffnen",
          hidden: true,
        }),
      ),
    );
  const send = () =>
    act(async () => fireEvent.submit(document.querySelector("dialog form")!));

  it("is offered for others, also for an owner nobody may change, and only with the right", () => {
    table(roles, false, opening);
    expect(["Anna", "Ben", "Cleo"].map(offers)).toEqual([false, true, true]);
    cleanup();
    table();
    expect(offers("Ben")).toBe(false);
  });

  it("asks for a reason and the last day, a week from today, and then leads there", async () => {
    vi.mocked(startInspectionAction).mockResolvedValue({ href: "/there" });
    table(roles, true, opening);
    await openFor("Ben");
    const reason = screen.getByLabelText<HTMLTextAreaElement>("Begründung");
    expect(reason.required).toBe(true);
    expect(dateInputOf(screen.getByLabelText("Enddatum")).value).toBe(
      "2026-12-31",
    );
    expect(document.querySelector("dialog")!.textContent).toContain(
      "Ben bekommt sofort einen Hinweis",
    );
    fireEvent.change(reason, { target: { value: "krank" } });
    await send();
    expect(startInspectionAction).toHaveBeenCalledWith("w", {
      memberId: "Ben",
      reason: "krank",
      lastDay: "2026-12-31",
      approverId: null,
    });
    expect(push).toHaveBeenCalledWith("/there");
  });

  it("names whom to ask, and shows what was refused in the form", async () => {
    vi.mocked(approversAction).mockResolvedValue([{ id: "c", name: "Cleo" }]);
    vi.mocked(startInspectionAction).mockResolvedValue({
      tone: "error",
      message: "Diese Person hat keinen persönlichen Bereich.",
    });
    table(roles, true, { ...opening, asksSecondPerson: true });
    await openFor("Ben");
    expect(selectOf(screen.getByLabelText("Zustimmung von")).value).toBe("c");
    fireEvent.click(screen.getByLabelText("Bis auf Widerruf"));
    await send();
    expect(startInspectionAction).toHaveBeenCalledWith(
      "w",
      expect.objectContaining({ lastDay: null, approverId: "c" }),
    );
    expect(screen.getByRole("alert").textContent).toContain(
      "keinen persönlichen Bereich",
    );
  });

  it("leads to the own one that is open already", async () => {
    table(roles, true, { ...opening, open: { Ben: "i" } });
    await openFor("Ben");
    expect(push).toHaveBeenCalledWith("/workspaces/w/einsicht/i");
  });
});
