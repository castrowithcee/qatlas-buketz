import type { Metadata } from "next";
import { Icon } from "@/app/_ui/icons";
import { lastChangeDay } from "@/app/_ui/last-change";
import { getInspectedBoard } from "@/lib/inspection";
import { CopyButton } from "../../copy";
import { requireInspection } from "../../inspection";
import { NotShown, ObjectPage } from "../../view";
import { BoardDrawing } from "./drawing";

export const metadata: Metadata = { title: "Board – Qatlas One" };

export default async function InspectedBoardPage({
  params,
}: {
  params: Promise<{ id: string; inspectionId: string; boardId: string }>;
}) {
  const { id, inspectionId, boardId } = await params;
  const at = { workspaceId: id, inspectionId };
  const { actor, inspection } = await requireInspection(id, inspectionId);
  const board =
    inspection && (await getInspectedBoard(actor, inspectionId, boardId));
  if (!board) return <NotShown inspection={inspection} {...at} />;
  const { name, svg, updatedOn } = board;

  return (
    <ObjectPage
      {...at}
      title={name}
      icon={<Icon name="layers" className="text-muted size-4 shrink-0" />}
      action={<CopyButton object={{ kind: "board", id: boardId, name }} />}
    >
      <p className="text-muted text-sm">
        {`Zuletzt bearbeitet am ${lastChangeDay({ on: updatedOn, at: null, by: null })}`}
      </p>
      {svg ? (
        <BoardDrawing name={name} svg={svg} />
      ) : (
        <p role="status">
          Dieses Board lässt sich nicht lesen. Es ist nicht leer.
        </p>
      )}
    </ObjectPage>
  );
}
