"use client";

import { startTransition, useEffect, useRef, useState } from "react";
import { Avatar } from "@/app/_ui/actor";
import { Button } from "@/app/_ui/button";
import { Chip } from "@/app/_ui/chip";
import { ConfirmSheet } from "@/app/_ui/confirm-sheet";
import { Notice } from "@/app/_ui/form";
import { Icon } from "@/app/_ui/icons";
import { Menu } from "@/app/_ui/menu";
import { SettingsList, SettingsRow } from "@/app/_ui/settings-list";
import { Sheet } from "@/app/_ui/sheet";
import { RowSwipe } from "@/app/_ui/swipe-row";
import { Sign, type SignKind } from "@/app/_ui/symbol";
import {
  changeGroupLeadAction,
  removeGroupMemberAction,
  type GroupState,
} from "./actions";
import {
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

export function GroupList({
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
      <SettingsList label="Gruppen">
        {groups.map((group) => (
          <SettingsRow
            key={group.id}
            icon={<Icon name="users" />}
            title={group.name}
            href={group.href}
            action={
              canManage && (
                <span className="noscript:hidden">
                  <RowSwipe>
                    <Menu
                      look="quiet"
                      label={`Aktionen für ${group.name}`}
                      items={[
                        {
                          id: "delete",
                          label: "Gruppe löschen…",
                          danger: true,
                        },
                      ]}
                      onSelect={() => setDeleting(group)}
                    />
                  </RowSwipe>
                </span>
              )
            }
          >
            {group.description && <p>{group.description}</p>}
            <p>
              {[
                count(group.members, "Person", "Personen"),
                group.leads.length > 0
                  ? `Leitung ${group.leads.join(", ")}`
                  : "ohne Leitung",
                count(group.places, "Ort", "Orte"),
              ].join(", ")}
            </p>
          </SettingsRow>
        ))}
      </SettingsList>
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

export type GroupMemberRow = {
  id: string;
  name: string;
  email: string | null;
  external: boolean;
  lead: boolean;
};

export function GroupMemberList({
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
      <SettingsList label="Personen der Gruppe">
        {members.map((member) => (
          <SettingsRow
            key={member.id}
            icon={<Avatar name={member.name} id={member.id} />}
            title={`${member.name}${member.id === accountId ? " (du)" : ""}`}
            action={
              (member.lead || canManage) && (
                <span className="flex items-center gap-2">
                  {member.lead && <Chip tone="accent">Leitung</Chip>}
                  {canManage && (
                    <span className="noscript:hidden">
                      <RowSwipe>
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
                      </RowSwipe>
                    </span>
                  )}
                </span>
              )
            }
          >
            <p>{detail(member)}</p>
          </SettingsRow>
        ))}
      </SettingsList>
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

export function GroupPlaceList({ places }: { places: GroupPlaceRow[] }) {
  return (
    <SettingsList label="Zugriff auf Orte">
      {places.map((place) => (
        <SettingsRow
          key={place.id}
          icon={<Sign kind={place.place} id={place.id} />}
          title={place.name}
          href={place.href}
          action={<span className="text-muted text-sm">{place.role}</span>}
        >
          <p>{place.kind}</p>
        </SettingsRow>
      ))}
    </SettingsList>
  );
}
