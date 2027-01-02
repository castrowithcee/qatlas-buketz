"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  startTransition,
  useActionState,
  useEffect,
  useRef,
  useState,
} from "react";
import { Avatar } from "@/app/_ui/actor";
import { Button } from "@/app/_ui/button";
import { Select } from "@/app/_ui/choice";
import { ConfirmSheet } from "@/app/_ui/confirm-sheet";
import { DataTable } from "@/app/_ui/data-table";
import { useDraft } from "@/app/_ui/draft";
import { HiddenInputs } from "@/app/_ui/field-admin";
import { Field, NoScriptSubmit, Notice, SubmitButton } from "@/app/_ui/form";
import type { Opening } from "@/app/_ui/inspection/data";
import { OpenAreaSheet } from "@/app/_ui/inspection/open-area";
import { Menu, type MenuItem } from "@/app/_ui/menu";
import { SaveBar, SaveMark } from "@/app/_ui/save-state";
import { Sheet } from "@/app/_ui/sheet";
import { outcomeOf, useSave } from "@/app/_ui/use-save";
import { inspectionPath, workspaceAccessPath } from "@/lib/auth/routes";
import { takesPermissions } from "@/lib/permissions/catalog";
import {
  addMemberAction,
  changeRoleAction,
  removeMemberAction,
  resendInvitationAction,
  revokeInvitationAction,
  type MemberState,
} from "./actions";
import { RemoveSheet } from "./remove-sheet";

type Role = {
  id: string;
  name: string;
  /** Missing for a role that the actor cannot assign. */
  permissions?: string[];
  isOwner?: boolean;
};

export function AddMemberForm({
  workspaceId,
  roles,
}: {
  workspaceId: string;
  roles: Role[];
}) {
  const [state, action, pending] = useActionState(addMemberAction, null);
  const { shown, form } = useDraft(
    // The first role has the fewest permissions and is therefore the default.
    { email: "", name: "", roleId: roles[0]?.id ?? "" },
    {
      answer: state,
      unsaved: state?.entered,
      fields: (next) => ({
        email: [next.email],
        name: [next.name],
        roleId: [next.roleId],
      }),
    },
  );
  return (
    <form {...form} action={action} className="flex flex-col gap-4">
      <input type="hidden" name="workspaceId" value={workspaceId} />
      <p className="text-muted text-sm">
        Ein bestehendes Konto wird sofort Mitglied. Eine unbekannte Adresse
        erhält eine Einladung, die Mitgliedschaft entsteht bei der Annahme.
      </p>
      <Field
        label="E-Mail"
        name="email"
        type="email"
        defaultValue={shown.email}
        autoComplete="off"
        required
      />
      <Field
        label="Name (nur für neue Konten, optional)"
        name="name"
        defaultValue={shown.name}
        autoComplete="off"
        maxLength={200}
      />
      <Select
        label="Rolle"
        name="roleId"
        options={roles}
        defaultValue={shown.roleId}
      />
      {state && <Notice tone={state.tone}>{state.message}</Notice>}
      <SubmitButton busy={pending}>Einladen</SubmitButton>
    </form>
  );
}

/** The main action of the page. */
export function InviteButton(props: { workspaceId: string; roles: Role[] }) {
  const [open, setOpen] = useState(false);
  return (
    <span className="noscript:hidden">
      <Button
        look="primary"
        icon="userPlus"
        compact
        onClick={() => setOpen(true)}
      >
        Einladen
      </Button>
      {open && (
        <Sheet title="Einladen" footer={null} onClose={() => setOpen(false)}>
          <AddMemberForm {...props} />
        </Sheet>
      )}
    </span>
  );
}

type Person = {
  userId: string;
  name: string;
  roleId: string;
  roleName: string;
  isOwner: boolean;
};

/** The role of a member, saved at once. What takes access away, and the owner role, asks before. */
export function ChangeRoleForm({
  accountId,
  workspaceId,
  readAt,
  roles,
  member: { userId, name, roleId, roleName, isOwner },
}: {
  accountId: string;
  workspaceId: string;
  /** When the role was read, in milliseconds. */
  readAt: number;
  /** The assignable roles, the one with the fewest permissions first. */
  roles: Role[];
  member: Person;
}) {
  const [answer, action] = useActionState(changeRoleAction, null);
  const select = useRef<HTMLSelectElement>(null);
  const [asked, setAsked] = useState<string | null>(null);
  const hidden = { workspaceId, userId };
  const save = useSave<string>({
    key: `${accountId}:workspace:${workspaceId}:member:${userId}`,
    value: roleId,
    version: readAt,
    initial: outcomeOf(answer, roleId),
    send(next, base) {
      const form = new FormData();
      const sent = { ...hidden, roleId: next, base };
      for (const [key, text] of Object.entries(sent)) form.set(key, text);
      return changeRoleAction(null, form);
    },
  });
  // A member may hold a role that the actor cannot assign.
  const options = roles.some((role) => role.id === roleId)
    ? roles
    : [...roles, { id: roleId, name: roleName, isOwner }];
  const roleOf = (id: string) => options.find((role) => role.id === id);
  function store(next: string) {
    save.edit(next);
    save.save();
  }
  function choose(next: string) {
    const before = roleOf(save.confirmed);
    if (
      takesPermissions(before, roleOf(next)) ||
      before?.isOwner ||
      roleOf(next)?.isOwner
    )
      setAsked(next);
    else store(next);
  }
  const consequence = () => {
    if (roleOf(asked!)?.isOwner) {
      return `${name} verwaltet dann jedes Projekt und jeden Teamspace, auch ohne Mitglied darin zu sein, und kann Owner ernennen und entfernen.`;
    }
    if (roleOf(save.confirmed)?.isOwner) {
      return `${name} ist dann kein Owner mehr und verliert die Verwaltung aller Projekte und Teamspaces, in denen ${name} keine eigene Rolle hat.`;
    }
    return `${name} darf im Workspace dann weniger.`;
  };
  return (
    <form
      action={action}
      onSubmit={(event) => {
        event.preventDefault();
        save.save();
      }}
      className="flex flex-col gap-1 py-1 md:min-w-32"
    >
      <HiddenInputs values={{ ...hidden, base: save.base }} />
      <span className="flex items-center gap-1">
        <span className="w-[9.25rem] max-md:w-[7.75rem]">
          <Select
            ref={select}
            name="roleId"
            label={`Rolle von ${name}`}
            hideLabel
            options={options}
            value={save.value}
            onChange={({ target }) => choose(target.value)}
          />
        </span>
        <SaveMark
          compact="always"
          state={save.sending ? "saving" : save.state}
        />
        <NoScriptSubmit />
      </span>
      {(save.message || save.unsent) && (
        <SaveBar
          save={save}
          trigger={select}
          current={save.current !== undefined && roleOf(save.current)?.name}
          own={save.current !== undefined && roleOf(save.value)?.name}
        />
      )}
      {asked !== null && (
        <ConfirmSheet
          title="Rolle ändern"
          confirm="Rolle ändern"
          onClose={() => setAsked(null)}
          onConfirm={() => {
            setAsked(null);
            store(asked);
          }}
        >
          „{roleOf(asked)?.name}“ statt „{roleOf(save.confirmed)?.name}“:{" "}
          {consequence()}
        </ConfirmSheet>
      )}
    </form>
  );
}

export type MemberRow = Person & {
  id: string;
  email: string;
  canChange: boolean;
  groups: { id: string; name: string }[];
  /** "3 Orte"; missing where the overview refused. */
  access?: string;
};

export type InvitationRow = {
  id: string;
  email: string;
  roleName: string;
  /** "gültig bis …" or "abgelaufen". */
  validity: string;
  canChange: boolean;
};

type Row =
  ({ kind: "member" } & MemberRow) | ({ kind: "invitation" } & InvitationRow);

/** Also for a member without an area, which only the answer to the form tells. */
const INSPECT: MenuItem = {
  id: "inspect",
  label: "Persönlichen Bereich öffnen",
  icon: "lockOpen",
};

const SHOW_ACCESS: MenuItem = {
  id: "access",
  label: "Zugriffe zeigen",
  icon: "key",
};

type Action = (previous: MemberState, form: FormData) => Promise<MemberState>;

export function MemberTable({
  accountId,
  workspaceId,
  readAt,
  roles,
  members,
  invitations,
  opening,
}: {
  accountId: string;
  workspaceId: string;
  readAt: number;
  roles: Role[];
  members: MemberRow[];
  invitations: InvitationRow[];
  /** Null for whoever may not open the personal area of another member. */
  opening: Opening | null;
}) {
  const router = useRouter();
  const [inspected, setInspected] = useState<MemberRow | null>(null);
  // Above the table: a row goes away with what was removed.
  const [notice, setNotice] = useState<MemberState>(null);
  const [asked, setAsked] = useState<Row | null>(null);
  const region = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (notice) region.current!.focus();
  }, [notice]);

  function run(action: Action, ids: Record<string, string>) {
    const form = new FormData();
    for (const [key, value] of Object.entries({ workspaceId, ...ids })) {
      form.set(key, value);
    }
    setNotice(null);
    startTransition(async () => setNotice(await action(null, form)));
  }

  const groups = [
    {
      key: "members",
      rows: members.map((member): Row => ({ kind: "member", ...member })),
    },
    ...(invitations.length > 0
      ? [
          {
            key: "invitations",
            title: "Offene Einladungen",
            rows: invitations.map((invitation): Row => ({
              kind: "invitation",
              ...invitation,
            })),
          },
        ]
      : []),
  ];
  const menuOf = (row: Row): MenuItem[] => {
    if (row.kind === "invitation") {
      return row.canChange
        ? [
            { id: "resend", label: "Einladung erneut senden" },
            {
              id: "revoke",
              label: "Einladung zurückziehen…",
              danger: true,
              separated: true,
            },
          ]
        : [];
    }
    return [
      SHOW_ACCESS,
      ...(opening && row.userId !== accountId ? [INSPECT] : []),
      ...(row.canChange
        ? [{ id: "remove", label: "Entfernen…", danger: true, separated: true }]
        : []),
    ];
  };
  const groupsOf = (row: MemberRow) =>
    row.groups.map(({ name }) => name).join(", ");
  const nameOf = (row: Row) =>
    row.kind === "invitation"
      ? row.email
      : `${row.name}${row.userId === accountId ? " (du)" : ""}`;

  return (
    <>
      <div ref={region} tabIndex={-1} className="empty:hidden">
        {notice && <Notice tone={notice.tone}>{notice.message}</Notice>}
      </div>
      {members.length + invitations.length > 0 && (
        <DataTable<Row>
          label="Mitglieder"
          groups={groups}
          name={nameOf}
          icon={(row) =>
            row.kind === "member" ? (
              <Avatar name={row.name} id={row.userId} />
            ) : (
              <Avatar name={row.email} />
            )
          }
          renderName={(row, usual) =>
            row.kind === "member" ? (
              usual
            ) : (
              <span className="flex flex-col pb-1">
                {usual}
                <span className="text-muted pl-8 text-[0.8125rem]">
                  {row.validity}
                </span>
              </span>
            )
          }
          subline={(row) =>
            row.kind === "member"
              ? [row.email, groupsOf(row)].filter(Boolean).join(" · ")
              : ""
          }
          columns={[
            {
              key: "groups",
              title: "Gruppen",
              render: (row) =>
                row.kind === "member" && (
                  <span className="block min-w-24 wrap-anywhere">
                    {groupsOf(row)}
                  </span>
                ),
            },
            {
              key: "email",
              title: "E-Mail",
              render: (row) =>
                row.kind === "member" && (
                  <span className="block min-w-32 break-all">{row.email}</span>
                ),
            },
            {
              key: "role",
              title: "Rolle",
              keep: true,
              render: (row) => {
                if (row.kind === "member" && row.canChange) {
                  return (
                    <ChangeRoleForm
                      accountId={accountId}
                      workspaceId={workspaceId}
                      readAt={readAt}
                      roles={roles}
                      member={row}
                    />
                  );
                }
                return (
                  <span className="flex flex-col">
                    {row.roleName}
                    {!row.canChange && (
                      <span className="text-xs">
                        Nur ein Owner kann das ändern
                      </span>
                    )}
                  </span>
                );
              },
            },
            {
              key: "access",
              title: "Zugriff",
              render: (row) =>
                row.kind === "member" &&
                row.access && (
                  <Link
                    prefetch={false}
                    href={workspaceAccessPath(workspaceId, {
                      person: row.userId,
                    })}
                    className="text-accent min-h-target inline-flex items-center whitespace-nowrap tabular-nums underline"
                  >
                    {row.access}
                  </Link>
                ),
            },
          ]}
          menu={(row) => {
            const items = menuOf(row);
            return (
              items.length > 0 && (
                <span className="noscript:hidden">
                  <Menu
                    look="quiet"
                    label={`Aktionen für ${row.kind === "member" ? row.name : row.email}`}
                    items={items}
                    onSelect={(id) => {
                      if (id === "resend") {
                        run(resendInvitationAction, { invitationId: row.id });
                      } else if (id === INSPECT.id && row.kind === "member") {
                        const open = opening?.open[row.userId];
                        if (open)
                          router.push(inspectionPath(workspaceId, open));
                        else setInspected(row);
                      } else if (
                        id === SHOW_ACCESS.id &&
                        row.kind === "member"
                      ) {
                        router.push(
                          workspaceAccessPath(workspaceId, {
                            person: row.userId,
                          }),
                        );
                      } else setAsked(row);
                    }}
                  />
                </span>
              )
            );
          }}
        />
      )}
      {opening && inspected && (
        <OpenAreaSheet
          opening={opening}
          member={{ id: inspected.userId, name: inspected.name }}
          onClose={() => setInspected(null)}
          onAnswer={setNotice}
        />
      )}
      {asked?.kind === "member" && (
        <RemoveSheet
          workspaceId={workspaceId}
          member={asked}
          isSelf={asked.userId === accountId}
          onClose={() => setAsked(null)}
          onConfirm={() => {
            run(removeMemberAction, { userId: asked.userId });
            setAsked(null);
          }}
        />
      )}
      {asked?.kind === "invitation" && (
        <ConfirmSheet
          title="Einladung zurückziehen"
          confirm="Zurückziehen"
          onClose={() => setAsked(null)}
          onConfirm={() => {
            run(revokeInvitationAction, { invitationId: asked.id });
            setAsked(null);
          }}
        >
          Der Link an {asked.email} gilt dann nicht mehr, und die Adresse wird
          nicht Mitglied.
        </ConfirmSheet>
      )}
    </>
  );
}
