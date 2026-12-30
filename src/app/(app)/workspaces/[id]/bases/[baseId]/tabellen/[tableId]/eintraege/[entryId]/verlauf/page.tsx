import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { buttonClass } from "@/app/_ui/button";
import { HistoryBack } from "@/app/_ui/history/history-link";
import { Icon } from "@/app/_ui/icons";
import { baseEntryPath } from "@/lib/auth/routes";
import { listBaseEntryHistory } from "@/lib/bases";
import { requireBaseTables } from "../../../../../base";
import { CHANGES_PAGE } from "../../../../../verlauf/pages";
import { EntryHistory } from "./entry-history";

export const metadata: Metadata = { title: "Verlauf – Qatlas One" };

export default async function BaseEntryHistoryPage({
  params,
}: {
  params: Promise<{
    id: string;
    baseId: string;
    tableId: string;
    entryId: string;
  }>;
}) {
  const { id, baseId, tableId, entryId } = await params;
  const { actor, tables } = await requireBaseTables(id, baseId);
  const table = tables.find((one) => one.id === tableId);
  if (!table) notFound();
  const entry = { baseId, tableId, entryId };
  const history = await listBaseEntryHistory(actor, entry, {
    limit: CHANGES_PAGE,
    after: null,
  });
  if (history.status !== "ok") notFound();
  const back = baseEntryPath(id, baseId, tableId, entryId);
  return (
    <div className="flex flex-col gap-4">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <HistoryBack
          href={back}
          label="Zurück zum Eintrag"
          className={buttonClass("quiet", "square")}
        >
          <Icon name="back" />
        </HistoryBack>
        <h2 className="text-base font-semibold">Verlauf</h2>
        <span className="text-muted min-w-0 text-sm wrap-anywhere">
          {history.items[0]?.entry.name ?? table.name}
        </span>
      </div>
      <EntryHistory
        entry={entry}
        first={{ items: history.items, next: history.next }}
        now={new Date().toISOString()}
      />
    </div>
  );
}
