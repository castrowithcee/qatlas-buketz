import type { Metadata } from "next";
import { headers } from "next/headers";
import Link from "next/link";
import { notFound } from "next/navigation";
import { listProjectAgents } from "@/lib/agents/places";
import { getSessionActor } from "@/lib/auth/access";
import { requireSession } from "@/lib/auth/page";
import { placeSettingsPath } from "@/lib/auth/routes";
import { OfferList } from "./offer-list";

export const metadata: Metadata = { title: "Agents – Qatlas One" };

export default async function ProjectAgentsPage({
  params,
}: {
  params: Promise<{ id: string; projectId: string }>;
}) {
  const { id, projectId } = await params;
  await requireSession();
  const actor = await getSessionActor(await headers());
  const result = actor && (await listProjectAgents(actor, projectId));
  if (result?.status !== "ok") notFound();
  return (
    <section className="flex flex-col gap-2.5">
      <h2 className="text-[0.9375rem] font-semibold">Für alle hier wählbar</h2>
      {result.agents.length === 0 ? (
        <p className="text-muted text-sm">
          Noch kein Agent des Workspace darf hier bearbeiten. Eine Rolle gibst
          du ihm unter{" "}
          <Link
            href={placeSettingsPath(
              id,
              { kind: "project", id: projectId },
              "/personen",
            )}
            className="text-accent underline"
          >
            Personen und Gruppen
          </Link>
          .
        </p>
      ) : (
        <>
          <p className="text-muted text-sm">
            Wer Aufgaben hier bearbeiten darf, kann diese Agents eintragen.
          </p>
          <OfferList projectId={projectId} agents={result.agents} />
        </>
      )}
    </section>
  );
}
