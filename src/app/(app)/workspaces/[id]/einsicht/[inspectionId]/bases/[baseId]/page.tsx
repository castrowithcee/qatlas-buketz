import type { Metadata } from "next";
import { Chip } from "@/app/_ui/chip";
import { Sign } from "@/app/_ui/symbol";
import { getInspectedBase, listInspectedFiles } from "@/lib/inspection";
import { requireInspection } from "../../inspection";
import { FileBrowser, NamedList } from "../../lists";
import { filePart, FILES_PER_PART } from "../../parts";
import { NotShown, ObjectPage, Section } from "../../view";

export const metadata: Metadata = { title: "Base – Qatlas One" };

export default async function InspectedBasePage({
  params,
}: {
  params: Promise<{ id: string; inspectionId: string; baseId: string }>;
}) {
  const { id, inspectionId, baseId } = await params;
  const at = { workspaceId: id, inspectionId };
  const { actor, inspection } = await requireInspection(id, inspectionId);
  // One after the other: at the same time each would write an entry of its own.
  const found =
    inspection && (await getInspectedBase(actor, inspectionId, baseId));
  const files =
    found &&
    (await listInspectedFiles(
      actor,
      inspectionId,
      { kind: "base", id: baseId },
      { limit: FILES_PER_PART, after: null },
    ));
  if (!files) return <NotShown inspection={inspection} {...at} />;
  const { base, tables } = found;

  return (
    <ObjectPage
      {...at}
      title={base.name}
      icon={<Sign kind="base" id={baseId} />}
      menu={base.archived && <Chip>Archiviert</Chip>}
    >
      {base.description && (
        <p className="max-w-2xl text-sm wrap-anywhere whitespace-pre-line">
          {base.description}
        </p>
      )}
      <Section title="Tabellen" isWide>
        {tables.length > 0 ? (
          <NamedList kind="base_table" items={tables} label="Tabellen" />
        ) : (
          <p className="text-muted text-sm">Keine Tabellen.</p>
        )}
      </Section>
      <Section title="Dateien" isWide>
        <FileBrowser
          place={{ kind: "base", id: baseId }}
          first={filePart(files)}
        />
      </Section>
    </ObjectPage>
  );
}
