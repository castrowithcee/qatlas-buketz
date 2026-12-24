"use client";

import Link from "next/link";
import { startTransition, useEffect, useRef, useState } from "react";
import { Avatar } from "@/app/_ui/actor";
import { Button } from "@/app/_ui/button";
import { ConfirmSheet } from "@/app/_ui/confirm-sheet";
import { DataTable } from "@/app/_ui/data-table";
import { Notice } from "@/app/_ui/form";
import { Icon } from "@/app/_ui/icons";
import { Menu } from "@/app/_ui/menu";
import { Sheet } from "@/app/_ui/sheet";
import { Sign, type SignKind } from "@/app/_ui/symbol";
import {
  changeGroupLeadAction,
  removeGroupMemberAction,
  type GroupState,
} from "./actions";
import {
  AddGroupMemberForm,
  ChangeGroupForm,
  CreateGroupForm,
  DeleteGroupSheet,
} from "./group-forms";

/** The main action of the list. */
export function NewGroupButton({ workspaceId }: { workspaceId: string }) {
  const [open, setOpen] = useState(false);
  return (
    <span className="noscript:hidden">
      <Button look="primary" icon="plus" compact onClick={() => setOpen(true)}>
        Neue Gruppe
      </Button>
      {open && (
        <Sheet title="Neue Gruppe" footer={null} onClose={() => setOpen(false)}>
          <CreateGroupForm workspaceId={workspaceId} />
        </Sheet>
      )}
    </span>
  );
}

export type GroupRow = {
  id: string;
  name: string;
  description: string;
  version: number;
  leads: string[];
  members: number;
  places: number;
  href: string;
};

const count = (n: number, one: string, many: string) =>
  `${n} ${n === 1 ? one : many}`;

export function GroupTable({
  workspaceId,
  canManage,
  groups,
}: {
  workspaceId: string;
  canManage: boolean;
  groups: GroupRow[];
}) {
  const [deleting, setDeleting] = useState<GroupRow | null>(null);
  return (
    <>
      <DataTable<GroupRow>
        label="Gruppen"
        rows={groups}
        name={(group) => group.name}
        href={(group) => group.href}
        icon={() => <Icon name="users" />}
        renderName={(group, usual) =>
          group.description ? (
            <span className="flex flex-col pb-1">
              {usual}
              <span className="pl-6 text-[0.8125rem] wrap-anywhere">
                {group.description}
              </span>
            </span>
          ) : (
            usual
          )
        }
        subline={(group) =>
          [
            count(group.members, "Mitglied", "Mitglieder"),
            count(group.places, "Ort", "Orte"),
            ...(group.leads.length > 0
              ? [`Leitung: ${group.leads.join(", ")}`]
              : []),
          ].join(" · ")
        }
        columns={[
          {
            key: "lead",
            title: "Leitung",
            render: (group) => group.leads.join(", ") || "Niemand",
          },
          { key: "members", title: "Mitglieder", render: (g) => g.members },
          { key: "places", title: "Orte", render: (g) => g.places },
        ]}
        menu={
          canManage
            ? (group) => (
                <span className="noscript:hidden">
                  <Menu
                    look="quiet"
                    label={`Aktionen für ${group.name}`}
                    items={[
                      { id: "delete", label: "Gruppe löschen…", danger: true },
                    ]}
                    onSelect={() => setDeleting(group)}
                  />
                </span>
              )
            : undefined
        }
      />
      {deleting && (
        <DeleteGroupSheet
          workspaceId={workspaceId}
          groupId={deleting.id}
          version={deleting.version}
          name={deleting.name}
          onClose={() => setDeleting(null)}
        />
      )}
    </>
  );
}

type GroupRef = { workspaceId: string; groupId: string };
type Candidates = { id: string; name: string }[];

/** Menu beside the heading of a group. */
export function GroupMenu(
  props: GroupRef & { version: number; name: string; description: string },
) {
  const [open, setOpen] = useState<string | null>(null);
  return (
    <span className="noscript:hidden">
      <Menu
        look="quiet"
        label={`Aktionen für ${props.name}`}
        items={[
          { id: "edit", label: "Name und Beschreibung…" },
          {
            id: "delete",
            label: "Gruppe löschen…",
            danger: true,
            separated: true,
          },
        ]}
        onSelect={setOpen}
      />
      {open === "edit" && (
        <Sheet
          title="Name und Beschreibung"
          footer={null}
          onClose={() => setOpen(null)}
        >
          <ChangeGroupForm {...props} />
        </Sheet>
      )}
      {open === "delete" && (
        <DeleteGroupSheet {...props} onClose={() => setOpen(null)} />
      )}
    </span>
  );
}

export function AddGroupMemberButton(
  props: GroupRef & { candidates: Candidates },
) {
  const [open, setOpen] = useState(false);
  return (
    <span className="noscript:hidden">
      <Button
        look="primary"
        icon="userPlus"
        compact
        onClick={() => setOpen(true)}
      >
        Mitglied aufnehmen
      </Button>
      {open && (
        <Sheet
          title="Mitglied aufnehmen"
          footer={null}
          onClose={() => setOpen(false)}
        >
          <AddGroupMemberForm {...props} />
        </Sheet>
      )}
    </span>
  );
}

export type GroupMemberRow = {
  id: string;
  name: string;
  email: string | null;
  external: boolean;
  lead: boolean;
};

export function GroupMemberTable({
  workspaceId,
  groupId,
  accountId,
  canManage,
  members,
}: GroupRef & {
  accountId: string;
  canManage: boolean;
  members: GroupMemberRow[];
}) {
  const [notice, setNotice] = useState<GroupState>(null);
  const [asked, setAsked] = useState<{
    member: GroupMemberRow;
    what: "lead" | "remove";
  } | null>(null);
  const region = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (notice) region.current!.focus();
  }, [notice]);

  function run(member: GroupMemberRow, what: "lead" | "remove") {
    const form = new FormData();
    form.set("workspaceId", workspaceId);
    form.set("groupId", groupId);
    form.set("userId", member.id);
    if (what === "lead") form.set("lead", String(!member.lead));
    const action =
      what === "lead" ? changeGroupLeadAction : removeGroupMemberAction;
    setNotice(null);
    startTransition(async () => setNotice(await action(null, form)));
  }

  const detail = (member: GroupMemberRow) =>
    [member.email, member.external ? "extern, Gast" : ""]
      .filter(Boolean)
      .join(" · ");

  return (
    <>
      <div ref={region} tabIndex={-1} className="empty:hidden">
        {notice && <Notice tone={notice.tone}>{notice.message}</Notice>}
      </div>
      <DataTable<GroupMemberRow>
        label="Mitglieder der Gruppe"
        rows={members}
        name={(member) =>
          `${member.name}${member.id === accountId ? " (du)" : ""}`
        }
        icon={(member) => <Avatar name={member.name} id={member.id} />}
        subline={detail}
        columns={[
          {
            key: "email",
            title: "E-Mail",
            render: (member) => (
              <span className="block min-w-32 break-all">{detail(member)}</span>
            ),
          },
          {
            key: "lead",
            title: "Leitung",
            keep: true,
            render: (member) => (member.lead ? "Leitung" : ""),
          },
        ]}
        menu={
          canManage
            ? (member) => (
                <span className="noscript:hidden">
                  <Menu
                    look="quiet"
                    label={`Aktionen für ${member.name}`}
                    items={[
                      {
                        id: "lead",
                        label: member.lead
                          ? "Leitung beenden…"
                          : "Leitung geben",
                      },
                      {
                        id: "remove",
                        label: "Aus der Gruppe entfernen…",
                        danger: true,
                        separated: true,
                      },
                    ]}
                    onSelect={(id) => {
                      if (id === "remove") {
                        setAsked({ member, what: "remove" });
                      } else if (member.lead) {
                        setAsked({ member, what: "lead" });
                      } else run(member, "lead");
                    }}
                  />
                </span>
              )
            : undefined
        }
      />
      {asked && (
        <ConfirmSheet
          title={
            asked.what === "lead"
              ? "Leitung beenden"
              : "Aus der Gruppe entfernen"
          }
          confirm={asked.what === "lead" ? "Leitung beenden" : "Entfernen"}
          onClose={() => setAsked(null)}
          onConfirm={() => {
            run(asked.member, asked.what);
            setAsked(null);
          }}
        >
          {asked.what === "lead"
            ? `${asked.member.name} verwaltet dann nicht mehr die Orte, für die die Gruppe verantwortlich ist.`
            : `${asked.member.name} verliert den Zugriff, der nur über diese Gruppe besteht.`}
        </ConfirmSheet>
      )}
    </>
  );
}

export type GroupPlaceRow = {
  id: string;
  name: string;
  /** In words. */
  kind: string;
  place: SignKind;
  role: string;
  /** Where the role is changed. */
  href: string;
};

export function GroupPlaceTable({ places }: { places: GroupPlaceRow[] }) {
  return (
    <DataTable<GroupPlaceRow>
      label="Rollen an Orten"
      rows={places}
      name={(place) => place.name}
      renderName={(place, usual) => <Link href={place.href}>{usual}</Link>}
      icon={({ id, place }) => <Sign kind={place} id={id} />}
      subline={(place) => place.kind}
      columns={[
        { key: "kind", title: "Art", render: (place) => place.kind },
        { key: "role", title: "Rolle", keep: true, render: (p) => p.role },
      ]}
    />
  );
}
