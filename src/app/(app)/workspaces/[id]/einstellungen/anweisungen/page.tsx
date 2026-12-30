import type { Metadata } from "next";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { AppPage } from "@/app/_ui/app-page";
import { InstructionsField } from "@/app/_ui/instructions/field";
import { loadInstructions } from "@/app/_ui/instructions/load";
import { getSessionActor } from "@/lib/auth/access";
import { requireSession } from "@/lib/auth/page";

export const metadata: Metadata = { title: "Anweisungen – Qatlas One" };

export default async function WorkspaceInstructionsPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  await requireSession();
  const actor = await getSessionActor(await headers());
  const view =
    actor && (await loadInstructions(actor, { kind: "workspace", id }));
  if (!view) notFound();
  return (
    <AppPage title="Anweisungen">
      <section className="flex flex-col gap-3">
        <h2 className="text-base font-semibold">Für Agents</h2>
        <p className="text-muted text-sm">
          Gilt für jeden Agent in diesem Workspace. Alle Mitglieder können es
          lesen, ändern nur Owner und Admins.
        </p>
        <InstructionsField
          view={view}
          placeholder="Zum Beispiel: Fertige Aufgaben auf „In Prüfung“ setzen."
        />
      </section>
    </AppPage>
  );
}
