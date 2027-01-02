"use client";

import Link from "next/link";
import { useState } from "react";
import { NO_ANSWER } from "@/app/(app)/workspaces/[id]/projekte/[projectId]/aufgaben/detail/use-send";
import { placeTrashPath } from "@/lib/auth/routes";
import type { EntryActor } from "@/lib/tasks";
import { Actor } from "../actor";
import { useOverviewInstead } from "../area-return";
import { restoreBoardAction } from "../board-actions";
import { Button, buttonClass } from "../button";
import { Notice } from "../form";

/** In place of a board in the trash, for who may bring it back. */
export function DeletedBoard({
  placeId,
  board,
}: {
  placeId: string;
  board: {
    id: string;
    version: number;
    deletedBy: EntryActor | null;
    deletedAt: string;
    until: string | null;
  };
}) {
  const [error, setError] = useState<string>();
  if (useOverviewInstead()) return null;
  return (
    <div className="flex flex-col items-start gap-3 text-sm">
      <div role="status">
        <Notice tone="error">Dieses Board wurde gelöscht.</Notice>
      </div>
      <p className="text-muted">
        {board.deletedBy ? (
          <Actor
            actor={board.deletedBy}
            prefix="Gelöscht von "
            suffix={` am ${board.deletedAt}`}
          />
        ) : (
          `Gelöscht am ${board.deletedAt}`
        )}
        {board.until && `, wiederherstellbar bis ${board.until}`}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          onClick={async () => {
            const answer = await restoreBoardAction(
              board.id,
              board.version,
            ).catch(() => ({ status: "refused", message: NO_ANSWER }) as const);
            setError(answer.status === "refused" ? answer.message : undefined);
          }}
        >
          Wiederherstellen
        </Button>
        <Link href={placeTrashPath(placeId)} className={buttonClass("quiet")}>
          Zum Papierkorb
        </Link>
      </div>
      {error && <Notice tone="error">{error}</Notice>}
    </div>
  );
}
