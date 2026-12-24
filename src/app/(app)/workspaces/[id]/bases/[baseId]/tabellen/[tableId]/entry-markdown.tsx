import type { Actor } from "@/lib/auth/actor";
import { readEntryTargetTitles } from "@/lib/bases";
import { readPreviewCards, textLinkAddresses } from "@/lib/link-previews";
import { targetsInTexts } from "@/lib/pages/content-titles";
import { SafeMarkdown } from "../../../../projekte/[projectId]/aufgaben/markdown";

/** The description of an entry for who only reads it, and until the editor is there. */
export async function EntryMarkdown({
  actor,
  workspaceId,
  entryId,
  text,
}: {
  actor: Actor;
  workspaceId: string;
  entryId: string;
  text: string;
}) {
  if (text === "") {
    return <p className="text-muted text-sm">Keine Beschreibung.</p>;
  }
  const targets = targetsInTexts([text]);
  const addresses = textLinkAddresses(text);
  const [titles, previews] = await Promise.all([
    targets.length > 0 ? readEntryTargetTitles(actor, entryId, targets) : [],
    addresses.length > 0
      ? readPreviewCards(
          actor,
          { kind: "workspace", id: workspaceId },
          addresses,
        )
      : [],
  ]);
  return (
    <SafeMarkdown titles={titles} previews={previews}>
      {text}
    </SafeMarkdown>
  );
}
