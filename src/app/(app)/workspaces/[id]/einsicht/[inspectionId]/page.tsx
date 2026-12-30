import type { Metadata } from "next";
import { AppPage } from "@/app/_ui/app-page";
import { getInspectedArea, listInspectedFiles } from "@/lib/inspection";
import { IsOver } from "./guard";
import { requireInspection } from "./inspection";
import { FileBrowser, NamedList, PageTree } from "./lists";
import { filePart, FILES_PER_PART } from "./parts";
import { Section } from "./view";

export const metadata: Metadata = {
  title: "Persönlicher Bereich – Qatlas One",
};

export default async function InspectedAreaPage({
  params,
}: {
  params: Promise<{ id: string; inspectionId: string }>;
}) {
  const { id, inspectionId } = await params;
  const { actor, inspection, home } = await requireInspection(id, inspectionId);
  const area = inspection && (await getInspectedArea(actor, inspectionId));
  // One after the other: at the same time each would write an entry of its own.
  const files =
    area &&
    (await listInspectedFiles(
      actor,
      inspectionId,
      { kind: "area", id: area.id },
      { limit: FILES_PER_PART, after: null },
    ));
  if (!files) return <IsOver />;
  const { member, pages, projects, boards, bases } = area;

  return (
    <AppPage
      title={`Persönlicher Bereich von ${member?.name ?? "Gelöschtes Konto"}`}
      crumb={home}
      back={{ href: home.href, label: home.back }}
    >
      <p className="text-muted text-sm">
        Nur zum Lesen. Was das Team braucht, kopierst du in ein Projekt, einen
        Teamspace oder eine Base.
      </p>
      <Section title="Seiten" isWide>
        <PageTree pages={pages} />
      </Section>
      {projects.length > 0 && (
        <Section title="Eigene Projekte" isWide>
          <NamedList kind="project" items={projects} label="Eigene Projekte" />
        </Section>
      )}
      {boards.length > 0 && (
        <Section title="Boards" isWide>
          <NamedList kind="board" items={boards} label="Boards" />
        </Section>
      )}
      {bases.length > 0 && (
        <Section title="Eigene Bases" isWide>
          <NamedList kind="base" items={bases} label="Eigene Bases" />
        </Section>
      )}
      <Section title="Dateien" isWide>
        <FileBrowser
          place={{ kind: "area", id: area.id }}
          first={filePart(files)}
        />
      </Section>
    </AppPage>
  );
}
