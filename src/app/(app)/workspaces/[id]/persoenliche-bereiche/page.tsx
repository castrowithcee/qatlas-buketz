import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { AppPage } from "@/app/_ui/app-page";
import { buttonClass } from "@/app/_ui/button";
import { Icon } from "@/app/_ui/icons";
import { InspectionBars } from "@/app/_ui/inspection/bars";
import { loadInspections } from "@/app/_ui/inspection/data";
import { OpenAreaButton } from "@/app/_ui/inspection/open-area";
import { hasConfirmedTotp } from "@/lib/auth/instance-admin";
import { requireSession } from "@/lib/auth/page";
import {
  personalAreasLogPath,
  TOTP_SETUP_PATH,
  workspaceMembersPath,
} from "@/lib/auth/routes";
import { hasWorkspacePermission } from "@/lib/permissions";
import { getDepartureDays, listFormerAreas } from "@/lib/personal";
import { currentActor, ownWorkspace } from "../../../own-workspaces";
import { FormerAreas } from "./former-areas";
import { NoticeForm, RuleRows } from "./rules-form";

export const metadata: Metadata = { title: "Persönliche Bereiche – Buketz" };

export default async function PersonalAreasPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  await requireSession();
  const actor = await currentActor();
  const workspace = actor && (await ownWorkspace(id));
  if (!workspace) notFound();
  const [isOwner, { denied, settings, timeZone, bars, opening, members }] =
    await Promise.all([
      hasWorkspacePermission(actor, id, "places.manage"),
      loadInspections(actor, id),
    ]);
  if (!settings || (!isOwner && denied === "forbidden")) notFound();
  if (
    denied === "totp_required" ||
    (isOwner && !(await hasConfirmedTotp(actor.accountId)))
  ) {
    redirect(TOTP_SETUP_PATH);
  }
  // An instance admin has nothing to see here unless it sets the rules as an owner.
  if (!isOwner && denied) notFound();
  const mayInspect = denied === null;
  const [former, departureDays] = isOwner
    ? await Promise.all([
        listFormerAreas(actor, id),
        getDepartureDays(actor, id),
      ])
    : [null, null];
  const areas = former?.status === "ok" ? former.areas : [];
  // The list of members, where areas are opened otherwise, lacks those who have left.
  const opensHere =
    !workspace.canManageMembers ||
    (!isOwner && members.some(({ leftAt }) => leftAt));

  return (
    <AppPage
      title="Persönliche Bereiche"
      action={
        opening && (
          <>
            {workspace.canManageMembers && (
              <Link href={workspaceMembersPath(id)} className={buttonClass()}>
                Zu den Mitgliedern
              </Link>
            )}
            {opensHere && (
              <OpenAreaButton opening={opening} members={members} />
            )}
          </>
        )
      }
    >
      <InspectionBars workspaceId={id} bars={bars} />
      {isOwner ? (
        <>
          <section className="flex flex-col gap-3">
            <p className="text-muted text-sm">
              Hier legt ihr fest, was bei einem Ausfall möglich ist. Nur Owner
              sehen und ändern diese Einstellungen.
            </p>
            {denied === "instance_admin" && (
              <p className="text-sm">
                Weil du diese Instanz betreibst, kannst du selbst keinen
                persönlichen Bereich öffnen, ein zweiter Owner ohne
                Instanz-Admin kann es.
              </p>
            )}
            <RuleRows
              workspaceId={id}
              settings={settings}
              timeZone={timeZone}
              hasOpen={bars.some(({ isWaiting }) => !isWaiting)}
              departureDays={departureDays}
            >
              <section className="flex flex-col gap-3">
                <h2 className="text-base font-semibold">Eigener Hinweis</h2>
                <p className="text-muted text-sm">
                  Steht im persönlichen Bereich unter „Was gilt hier?“, zum
                  Beispiel ein Verweis auf eure Vereinbarung.
                </p>
                <NoticeForm workspaceId={id} notice={settings.rules.notice} />
              </section>
            </RuleRows>
          </section>
          {areas.length > 0 && (
            <FormerAreas
              workspaceId={id}
              areas={areas}
              opening={opening}
              timeZone={timeZone}
            />
          )}
        </>
      ) : (
        <p className="text-muted text-sm">
          {opening
            ? "Bei einem Ausfall kannst du einen persönlichen Bereich mit Begründung öffnen."
            : "Der Zugriff auf persönliche Bereiche ist in diesem Workspace ausgeschaltet."}{" "}
          Was dabei gilt, legen Owner fest.
        </p>
      )}
      <section className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-muted min-w-0 flex-[1_1_16rem] text-sm">
          Jeder Zugriff steht im Protokoll. Das lässt sich nicht abschalten.
        </p>
        {mayInspect && (
          <Link href={personalAreasLogPath(id)} className={buttonClass()}>
            <Icon name="history" />
            Protokoll
          </Link>
        )}
      </section>
    </AppPage>
  );
}
