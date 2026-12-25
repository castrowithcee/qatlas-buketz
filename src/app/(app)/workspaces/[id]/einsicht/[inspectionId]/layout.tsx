import { randomUUID } from "node:crypto";
import { InspectionHead } from "./head";
import { getTimeZone } from "@/lib/accounts/time-zone";
import { untilText } from "@/lib/inspection/text";
import {
  workspaceBases,
  workspaceProjects,
  workspaceTeamspaces,
} from "../../../../own-workspaces";
import { InspectionGuard, NotOpen } from "./guard";
import { requireInspection } from "./inspection";

// Not an access barrier: a layout is not rendered again on navigation, every page checks itself.
export default async function InspectionLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ id: string; inspectionId: string }>;
}) {
  const { id, inspectionId } = await params;
  const { actor, inspection, home } = await requireInspection(id, inspectionId);
  if (!inspection) return <NotOpen home={home} />;
  const [projects, teamspaces, bases, timeZone] = await Promise.all([
    workspaceProjects(id),
    workspaceTeamspaces(id),
    workspaceBases(id),
    getTimeZone(actor),
  ]);
  const { member, endsAt } = inspection;
  return (
    <InspectionGuard
      key={inspectionId}
      workspaceId={id}
      inspectionId={inspectionId}
      places={[
        ...(projects?.projects ?? [])
          .filter(({ canEdit, archived }) => canEdit && !archived)
          .map(({ id, name }) => ({ id, name, kind: "project" as const })),
        ...(teamspaces?.teamspaces ?? [])
          .filter(({ canEdit }) => canEdit)
          .map(({ id, name }) => ({ id, name, kind: "teamspace" as const })),
        ...(bases?.bases ?? [])
          .filter(({ canManage }) => canManage)
          .map(({ id, name }) => ({ id, name, kind: "base" as const })),
      ]}
      endsAt={endsAt}
      answer={randomUUID()}
      home={home}
    >
      <InspectionHead
        name={member?.name ?? "Gelöschtes Konto"}
        until={untilText(endsAt, timeZone)}
      />
      {children}
    </InspectionGuard>
  );
}
