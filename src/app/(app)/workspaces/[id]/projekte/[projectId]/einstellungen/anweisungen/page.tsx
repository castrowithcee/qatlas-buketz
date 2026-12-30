import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { InstructionsField } from "@/app/_ui/instructions/field";
import { loadInstructions } from "@/app/_ui/instructions/load";
import { requireProject } from "../../project";

export const metadata: Metadata = { title: "Anweisungen – Qatlas One" };

export default async function ProjectInstructionsPage({
  params,
}: {
  params: Promise<{ id: string; projectId: string }>;
}) {
  const { id, projectId } = await params;
  const { actor } = await requireProject(id, projectId);
  const view = await loadInstructions(actor, {
    kind: "project",
    id: projectId,
  });
  if (!view) notFound();
  return (
    <section className="flex flex-col gap-3">
      <h2 className="text-[0.9375rem] font-semibold">Für Agents</h2>
      <p className="text-muted text-sm">
        Gilt für Agents, die hier arbeiten, zusätzlich zu den Anweisungen des
        Workspace. Ändern dürfen es nur Verwalter.
      </p>
      <InstructionsField
        view={view}
        placeholder="Zum Beispiel: Fertige Aufgaben auf „In Prüfung“ setzen."
      />
    </section>
  );
}
