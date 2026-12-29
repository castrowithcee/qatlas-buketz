import type { Metadata } from "next";
import { headers } from "next/headers";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { requireSession } from "@/lib/auth/page";
import { SIGN_IN_PATH, TOTP_SETUP_PATH } from "@/lib/auth/routes";
import { getMemberAccessCounts } from "@/lib/access";
import { listMembers } from "@/lib/workspaces/members";
import { AppPage } from "@/app/_ui/app-page";
import { buttonClass } from "@/app/_ui/button";
import { InspectionBars } from "@/app/_ui/inspection/bars";
import { loadInspections } from "@/app/_ui/inspection/data";
import { currentActor } from "../../../own-workspaces";
import { accessCount } from "../zugriffe/view";
import { InviteButton, MemberTable } from "./member-forms";

export const metadata: Metadata = { title: "Mitglieder – Buketz" };

const date = new Intl.DateTimeFormat("de-DE", {
  dateStyle: "medium",
  timeStyle: "short",
});

const PAGE = 50;
const SHOWN_PARAM = "anzahl";

async function readMembers(workspaceId: string, limit: number) {
  // Before reading, so that an answer from after it counts as newer.
  const readAt = Date.now();
  return {
    readAt,
    result: await listMembers(await headers(), workspaceId, { limit }),
  };
}

export default async function MembersPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ [SHOWN_PARAM]?: string | string[] }>;
}) {
  const { id } = await params;
  const asked = Number((await searchParams)[SHOWN_PARAM]);
  const shown = Number.isInteger(asked) ? Math.max(PAGE, asked) : PAGE;
  const session = await requireSession();
  const { readAt, result } = await readMembers(id, Math.min(shown, 100_000));
  if (result.status === "unauthenticated") redirect(SIGN_IN_PATH);
  if (result.status === "totp_required") redirect(TOTP_SETUP_PATH);
  // Without the permission the page does not exist for this account.
  if (result.status !== "ok") notFound();

  const { members, next, total, roles, invitations } = result;
  const actor = await currentActor();
  const inspections = actor && (await loadInspections(actor, id));
  const access = actor && (await getMemberAccessCounts(actor, id));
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
        {next && (
          <p className="text-muted mt-3 flex items-center gap-3 text-sm">
            {members.length} von {total} Mitgliedern
            <Link
              href={`?${SHOWN_PARAM}=${members.length + PAGE}`}
              scroll={false}
              className={buttonClass("quiet")}
            >
              Weitere Mitglieder laden
            </Link>
          </p>
        )}
      </div>
    </AppPage>
  );
}
