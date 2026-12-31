import type { Metadata } from "next";
import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { requireSession } from "@/lib/auth/page";
import { SIGN_IN_PATH, TOTP_SETUP_PATH } from "@/lib/auth/routes";
import { getMemberAccessCounts } from "@/lib/access";
import { listMembers } from "@/lib/workspaces/members";
import { AppPage } from "@/app/_ui/app-page";
import { InspectionBars } from "@/app/_ui/inspection/bars";
import { loadInspections } from "@/app/_ui/inspection/data";
import {
  readPeopleList,
  type PeopleListQuery,
  type SearchParams,
} from "@/app/_ui/people-list";
import { MorePeople, PeopleListSearch } from "@/app/_ui/people-list-search";
import { listGroups } from "@/lib/groups";
import { currentActor } from "../../../own-workspaces";
import { accessCount } from "../zugriffe/view";
import { InviteButton, MemberTable } from "./member-forms";

export const metadata: Metadata = { title: "Mitglieder – Qatlas One" };

const date = new Intl.DateTimeFormat("de-DE", {
  dateStyle: "medium",
  timeStyle: "short",
});

async function readMembers(
  workspaceId: string,
  { text, roleId, groupId, shown }: PeopleListQuery & { shown: number },
) {
  // Before reading, so that an answer from after it counts as newer.
  const readAt = Date.now();
  const result = await listMembers(await headers(), workspaceId, {
    text,
    roleId: roleId ?? undefined,
    groupId: groupId ?? undefined,
    limit: shown,
  });
  return { readAt, result };
}

export default async function MembersPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: SearchParams;
}) {
  const { id } = await params;
  const { shown, ...query } = await readPeopleList(searchParams);
  const session = await requireSession();
  const { readAt, result } = await readMembers(id, { ...query, shown });
  if (result.status === "unauthenticated") redirect(SIGN_IN_PATH);
  if (result.status === "totp_required") redirect(TOTP_SETUP_PATH);
  // Without the permission the page does not exist for this account.
  if (result.status !== "ok") notFound();

  const { members, total, roles, allRoles } = result;
  // An invitation has a role as well, but nobody has it yet.
  const invitations =
    query.roleId || query.groupId
      ? []
      : result.invitations.filter(({ email }) =>
          email.includes(query.text.toLowerCase()),
        );
  const actor = await currentActor();
  const inspections = actor && (await loadInspections(actor, id));
  const access =
    actor &&
    (await getMemberAccessCounts(
      actor,
      id,
      members.map(({ userId }) => userId),
    ));
  const groups = actor && (await listGroups(actor, id));
  const accessOf = (userId: string) =>
    access?.status === "ok"
      ? accessCount(
          access.counts.get(userId) ?? {
            placeCount: 0,
            appCount: 0,
            pageCount: 0,
          },
        )
      : undefined;
  return (
    <AppPage
      title="Mitglieder"
      action={<InviteButton workspaceId={id} roles={roles} />}
    >
      {inspections && (
        <InspectionBars workspaceId={id} bars={inspections.bars} />
      )}
      <PeopleListSearch
        what="Mitglieder"
        query={query}
        total={total + (query.text ? invitations.length : 0)}
        roles={allRoles}
        groups={(groups?.items ?? []).map(({ id, name }) => ({ id, name }))}
      />
      <div data-wide className="min-w-0">
        <MemberTable
          opening={inspections?.opening ?? null}
          accountId={session.user.id}
          workspaceId={id}
          readAt={readAt}
          roles={roles}
          members={members.map((member) => ({
            ...member,
            id: member.userId,
            access: accessOf(member.userId),
          }))}
          invitations={invitations.map(
            ({ id, email, roleName, expiresAt, expired, canChange }) => ({
              id,
              email,
              roleName,
              validity: expired
                ? "abgelaufen"
                : `gültig bis ${date.format(expiresAt)}`,
              canChange,
            }),
          )}
        />
        <MorePeople
          what="Mitglieder"
          query={query}
          count={members.length}
          total={total}
        />
      </div>
    </AppPage>
  );
}
