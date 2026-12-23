// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import type { PlaceMember } from "@/lib/places";
import { PlaceMemberList } from "./place-member-list";

afterEach(cleanup);

const roles = [
  { id: "viewer", name: "Leser" },
  { id: "editor", name: "Bearbeiter" },
];
const member = (userId: string, ownRoleId: string | null): PlaceMember => ({
  userId,
  name: userId,
  email: "",
  roleId: "editor",
  roleName: "Bearbeiter",
  ownRoleId,
  groups: [
    {
      id: "g",
      name: "Marketing",
      roleId: "editor",
      roleName: "Bearbeiter",
      leads: false,
    },
  ],
  external: false,
});

it("names the groups and the role that counts", () => {
  render(
    <PlaceMemberList
      members={[member("anna", "viewer")]}
      roles={roles}
      selfId="x"
    />,
  );
  const origin = screen.getByRole("list", {
    name: "Herkunft des Zugriffs von anna",
  });
  expect(origin.textContent).toBe(
    "Insgesamt gilt: BearbeiterEinzeln: LeserÜber Gruppe „Marketing“: Bearbeiter",
  );
});

it("gives controls for a membership of its own only", () => {
  render(
    <PlaceMemberList
      members={[member("anna", "viewer"), member("ben", null)]}
      roles={roles}
      selfId="x"
      controls={(of, ownRoleId) => (
        <button>
          {of.userId} {ownRoleId}
        </button>
      )}
    />,
  );
  expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual([
    "anna viewer",
  ]);
});

it("says who manages as the lead of the responsible group", () => {
  const lead = member("cleo", null);
  lead.groups[0]!.leads = true;
  render(
    <PlaceMemberList
      members={[lead, member("ben", null)]}
      roles={roles}
      selfId="x"
    />,
  );
  const origin = (name: string) =>
    screen.getByRole("list", { name: `Herkunft des Zugriffs von ${name}` })
      .textContent;
  expect(origin("cleo")).toContain("verantwortliche Gruppe");
  expect(origin("ben")).not.toContain("verantwortliche Gruppe");
});
