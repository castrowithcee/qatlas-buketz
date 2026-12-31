import type { Metadata } from "next";
import { Icon } from "@/app/_ui/icons";
import { getInspectedTable, listInspectedEntries } from "@/lib/inspection";
import { countText } from "../../../../bases/[baseId]/tabellen/[tableId]/entry-text";
import { CopyButton } from "../../copy";
import { EntryList } from "../../entries";
import { requireInspection } from "../../inspection";
import { ENTRIES_PER_PART, entryPart, inspectedFields } from "../../parts";
import { Above, NotShown, ObjectPage, Section } from "../../view";

export const metadata: Metadata = { title: "Tabelle – Qatlas One" };

export default async function InspectedTablePage({
  params,
}: {
  params: Promise<{ id: string; inspectionId: string; tableId: string }>;
}) {
  const { id, inspectionId, tableId } = await params;
  const at = { workspaceId: id, inspectionId };
  const { actor, inspection } = await requireInspection(id, inspectionId);
  // One after the other: at the same time each would write an entry of its own.
  const found =
    inspection && (await getInspectedTable(actor, inspectionId, tableId));
  const entries =
    found &&
    (await listInspectedEntries(actor, inspectionId, tableId, {
      limit: ENTRIES_PER_PART,
      after: null,
    }));
  if (!entries) return <NotShown inspection={inspection} {...at} />;
  const { base, table } = found;

  return (
    <ObjectPage
      {...at}
      title={table.name}
      icon={<Icon name="table" className="text-muted size-4 shrink-0" />}
      action={
        <CopyButton
          object={{ kind: "base_table", id: tableId, name: table.name }}
        />
      }
    >
      <div className="flex flex-col gap-1.5">
        <Above
          {...at}
          label="Gehört zu"
          objects={[{ ...base, kind: "base" }]}
        />
        {table.description && (
          <p className="max-w-2xl text-sm wrap-anywhere whitespace-pre-line">
            {table.description}
          </p>
        )}
        <p className="text-muted text-sm">{countText(table.entryCount)}</p>
      </div>
      <Section title="Einträge" isWide>
        <EntryList
          tableId={tableId}
          fields={inspectedFields(found)}
          first={entryPart(entries)}
        />
      </Section>
    </ObjectPage>
  );
}
