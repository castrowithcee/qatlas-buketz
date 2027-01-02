"use client";

import Link from "next/link";
import { useActionState, useEffect } from "react";
import { placeTrashPath } from "@/lib/auth/routes";
import type { PagePlace } from "@/lib/pages";
import type { EntryActor } from "@/lib/tasks";
import { Actor } from "./actor";
import { useOverviewInstead } from "./area-return";
import { buttonClass } from "./button";
import { Notice, SubmitButton } from "./form";
import { pageAction } from "./page-actions";
import { reloadPlace } from "./page-tree-store";

/** In place of a page in the trash, for who may bring it back. */
export function DeletedPage({
  workspaceId,
  place,
  page,
}: {
  workspaceId: string;
  place: PagePlace;
  page: {
    id: string;
    version: number;
    deletedBy: EntryActor | null;
    deletedAt: string;
    until: string | null;
    /** Together with a page above it, which is still in the trash. */
    isAlong: boolean;
  };
}) {
  const [answer, restore, busy] = useActionState(pageAction, null);
  useEffect(() => {
    if (answer?.status === "done") reloadPlace(place.id);
  }, [answer, place.id]);
  if (useOverviewInstead()) return null;
  return (
    <div className="flex flex-col items-start gap-3 text-sm">
      <div role="status">
        <Notice tone="error">Diese Seite wurde gelöscht.</Notice>
      </div>
      <p className="text-muted">
        {page.deletedBy ? (
          <Actor
            actor={page.deletedBy}
            prefix="Gelöscht von "
            suffix={` am ${page.deletedAt}`}
          />
        ) : (
          `Gelöscht am ${page.deletedAt}`
        )}
        {page.until && `, wiederherstellbar bis ${page.until}`}
      </p>
      {page.isAlong && (
        <p>
          Sie wurde zusammen mit einer übergeordneten Seite gelöscht. Allein
          kommt sie auf die oberste Ebene zurück.
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <form action={restore}>
          <input type="hidden" name="intent" value="restore" />
          <input type="hidden" name="workspaceId" value={workspaceId} />
          <input type="hidden" name={`${place.kind}Id`} value={place.id} />
          <input type="hidden" name="pageId" value={page.id} />
          <input type="hidden" name="version" value={page.version} />
          {answer?.status === "refused" && answer.publicly && (
            <input type="hidden" name="seenPublic" value="1" />
          )}
          <SubmitButton busy={busy}>Wiederherstellen</SubmitButton>
        </form>
        <Link href={placeTrashPath(place.id)} className={buttonClass("quiet")}>
          Zum Papierkorb
        </Link>
      </div>
      {answer?.status === "refused" && (
        <Notice tone="error">{answer.message}</Notice>
      )}
    </div>
  );
}
