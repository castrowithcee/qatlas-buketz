import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { buttonClass } from "@/app/_ui/button";
import { pageImportPath } from "@/lib/auth/routes";
import { getPageImportRights } from "@/lib/import/pages";
import { listTeamspaceMembers } from "@/lib/teamspaces";
import { ArchiveTeamspaceForm, ChangeTeamspaceForm } from "../../forms";
import { requireTeamspace } from "../teamspace";

export const metadata: Metadata = { title: "Einstellungen – Buketz" };

export default async function TeamspaceSettingsPage({
  params,
}: {
  params: Promise<{ id: string; teamspaceId: string }>;
}) {
  const { id, teamspaceId } = await params;
  const { actor, teamspace } = await requireTeamspace(id, teamspaceId);
  const result = await listTeamspaceMembers(actor, teamspaceId);
  if (result.status !== "ok") notFound();

  const place = { kind: "teamspace" as const, id: teamspaceId };
  // Also for who may edit but not manage.
  const importLink = (await getPageImportRights(actor, place)) && (
    <Link
      href={pageImportPath(id, place)}
      className={`${buttonClass()} self-start text-sm`}
    >
      Seiten importieren
    </Link>
  );

  if (!result.canManage) {
    return (
      <section className="flex flex-col gap-2">
        {importLink}
        <h2 className="text-base font-semibold">Einstellungen</h2>
        <p className="text-muted text-sm">
          Ändern kann nur, wer den Teamspace verwaltet.
        </p>
        <dl className="flex flex-col gap-2 text-sm">
          <dt className="text-muted">Name</dt>
          <dd className="wrap-anywhere">{teamspace.name}</dd>
          <dt className="text-muted">Beschreibung</dt>
          <dd className="wrap-anywhere whitespace-pre-wrap">
            {teamspace.description || "Keine."}
          </dd>
        </dl>
      </section>
    );
  }
  return (
    <>
      {importLink}
      <section className="flex flex-col gap-4">
        <h2 className="text-base font-semibold">Einstellungen</h2>
        <ChangeTeamspaceForm
          teamspaceId={teamspaceId}
          version={teamspace.version}
          name={teamspace.name}
          description={teamspace.description}
        />
      </section>
      <section className="flex flex-col gap-2">
        <h2 className="text-base font-semibold">Archiv</h2>
        <ArchiveTeamspaceForm
          teamspaceId={teamspaceId}
          version={teamspace.version}
          archived={teamspace.archived}
        />
      </section>
    </>
  );
}
