import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { Chip } from "@/app/_ui/chip";
import { Icon } from "@/app/_ui/icons";
import { getTimeZone } from "@/lib/accounts/time-zone";
import { inspectionPath } from "@/lib/auth/routes";
import type { BaseEntryFiles } from "@/lib/bases";
import {
  getInspectedEntry,
  listInspectedEntryComments,
} from "@/lib/inspection";
import { SafeMarkdown } from "../../../../projekte/[projectId]/aufgaben/markdown";
import { ValueWords } from "../../entries";
import { requireInspection } from "../../inspection";
import { CommentList } from "../../lists";
import { commentPart, COMMENTS_PER_PART, inspectedFields } from "../../parts";
import { inspectedValue, isEmptyValue } from "../../values";
import { Above, Facts, NotShown, ObjectPage, Section } from "../../view";

export const metadata: Metadata = { title: "Eintrag – Qatlas One" };

const heldIn = ({ files, hidden, unavailable }: BaseEntryFiles) =>
  files.length + hidden + unavailable;

export default async function InspectedEntryPage({
  params,
}: {
  params: Promise<{ id: string; inspectionId: string; entryId: string }>;
}) {
  const { id, inspectionId, entryId } = await params;
  const at = { workspaceId: id, inspectionId };
  const { actor, inspection } = await requireInspection(id, inspectionId);
  const found =
    inspection && (await getInspectedEntry(actor, inspectionId, entryId));
  // One after the other: at the same time each would write an entry of its own.
  const comments =
    found &&
    (await listInspectedEntryComments(actor, inspectionId, entryId, {
      descending: true,
      limit: COMMENTS_PER_PART,
      after: null,
    }));
  if (comments?.status !== "ok") {
    return <NotShown inspection={inspection} {...at} />;
  }
  const { base, table, entry, people, attachments } = found!;
  const [, ...fields] = inspectedFields(found!);
  // Without a preview, which would load the content of each.
  const fileList = ({ files, hidden, unavailable }: BaseEntryFiles) => (
    <span className="flex flex-wrap items-center gap-x-3">
      {files.map((file) => (
        <Link
          key={file.id}
          href={inspectionPath(id, inspectionId, { kind: "file", id: file.id })}
          prefetch={false}
          className="min-h-target flex w-fit items-center gap-2 text-sm underline"
        >
          <Icon name="file" />
          <span className="min-w-0 wrap-anywhere">{file.name}</span>
        </Link>
      ))}
      {hidden > 0 && <Chip>Keine Berechtigung</Chip>}
      {unavailable > 0 && <Chip>Nicht verfügbar</Chip>}
    </span>
  );

  return (
    <ObjectPage {...at} title={entry.name ?? "Ohne Namen"}>
      <Above
        {...at}
        label="Gehört zu"
        objects={[
          { ...base, kind: "base" },
          { ...table, kind: "base_table" },
        ]}
      />
      <Facts
        items={fields.map((field): [string, ReactNode] => {
          const held = entry.files?.[field.id];
          if (held && heldIn(held) > 0) return [field.name, fileList(held)];
          const value = inspectedValue(field, entry, people);
          return [
            field.name,
            !isEmptyValue(value) && <ValueWords value={value} />,
          ];
        })}
      />
      <Section title="Beschreibung">
        {entry.description ? (
          <SafeMarkdown mentions={people}>{entry.description}</SafeMarkdown>
        ) : (
          <p className="text-muted text-sm">Keine Beschreibung.</p>
        )}
      </Section>
      {heldIn(attachments) > 0 && (
        <Section title="Anhänge">{fileList(attachments)}</Section>
      )}
      <Section title="Kommentare">
        <CommentList
          of={{ kind: "base_entry", id: entryId }}
          first={commentPart(comments, await getTimeZone(actor))}
          people={people}
        />
      </Section>
    </ObjectPage>
  );
}
