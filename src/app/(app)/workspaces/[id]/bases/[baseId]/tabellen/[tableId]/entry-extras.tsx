"use client";

import { useSearchParams } from "next/navigation";
import { useState, type ReactNode } from "react";
import { Button } from "@/app/_ui/button";
import {
  CommentSection,
  CommentsHeading,
  NewComment,
  type CommentPlace,
} from "@/app/_ui/comments/comment-list";
import { loadEntryTitlesAction } from "@/app/_ui/editor/actions";
import { previewsFrom } from "@/app/_ui/editor/links/source";
import { mentionsFrom } from "@/app/_ui/editor/mention-search";
import { findFrom } from "@/app/_ui/editor/reference-search";
import {
  Attachments,
  AttachmentsHeading,
  unanswered,
  type AttachmentAnswer,
} from "@/app/_ui/files/attachments";
import { Notice } from "@/app/_ui/form";
import { ItemDeleted } from "@/app/_ui/item-deleted";
import { sectionClass } from "@/app/_ui/section";
import { Sheet } from "@/app/_ui/sheet";
import { FilePicker } from "@/app/_ui/uploads/file-picker";
import {
  COMMENT_PARAM,
  filePath,
  LAST_COMMENT,
  NOTIFICATION_PARAM,
} from "@/lib/auth/routes";
import type { BaseEntryFiles } from "@/lib/bases/entry";
import {
  addEntryCommentAction,
  changeEntryCommentAction,
  deleteEntryCommentAction,
  olderEntryCommentsAction,
} from "../../../comment-actions";
import {
  attachEntryFileAction,
  detachEntryFileAction,
} from "../../../entry-file-actions";
import { WithheldFiles } from "./files-sheet";
import { inputsKey, useSource } from "./source";
import { useEntryParts } from "./use-entry-parts";

/** The files and comments of the open entry. They come behind it, so each entry has one of its own. */
export function EntryExtras({
  entryId,
  isDeleted,
  isSettled,
}: {
  entryId: string;
  isDeleted: boolean;
  /** Nothing above is still being loaded, which would move the buttons in here away. */
  isSettled: boolean;
}) {
  const { place, canComment } = useSource();
  const { workspaceId, baseId, tableId } = place;
  const params = useSearchParams();
  const [asked] = useState(() => params.get(COMMENT_PARAM));
  const [notificationId] = useState(() => params.get(NOTIFICATION_PARAM));
  const { parts, hasFailed, reload } = useEntryParts(entryId, {
    isDeleted,
    until: asked === LAST_COMMENT ? null : asked,
  });
  // What has been shown stays, whatever is loaded above.
  const [isShown, setShown] = useState(false);
  if (!isShown && isSettled && parts) setShown(true);
  const shown = isShown ? parts : null;
  const isWaiting = !shown && !hasFailed && !isDeleted;

  /** An answer comes together with what it changes. */
  const thenReload =
    <Answer,>(
      send: (previous: Answer | null, form: FormData) => Promise<Answer>,
    ) =>
    async (previous: Answer | null, form: FormData) => {
      const answer = await send(previous, form);
      await reload();
      return answer;
    };
  const target = { workspaceId, baseId, tableId, entryId };
  const comments: CommentPlace = {
    prefix: `${inputsKey(place)}${entryId}:`,
    target,
    tools: {
      mentions: mentionsFrom("base_entry", entryId),
      loadTitles: (targets) => loadEntryTitlesAction(entryId, targets),
      findTargets: findFrom("base_entry", entryId),
      previews: previewsFrom("workspace", workspaceId),
    },
    actions: {
      add: thenReload(addEntryCommentAction),
      change: thenReload(changeEntryCommentAction),
      remove: thenReload(deleteEntryCommentAction),
      older: (after) => olderEntryCommentsAction(target, after),
    },
  };
  return (
    <fieldset role="none" disabled={isDeleted} className="contents">
      <ItemDeleted value={isDeleted}>
        {shown && (
          <EntryFiles
            target={target}
            held={shown.files}
            detach={thenReload(detachEntryFileAction)}
            reload={reload}
          />
        )}
        {isWaiting && (
          <Waiting heading={<AttachmentsHeading />}>
            Die Anhänge werden geladen
          </Waiting>
        )}
        {shown && (
          <EntryComments
            place={comments}
            first={shown.comments}
            canComment={canComment}
            asked={asked}
            notificationId={notificationId}
          />
        )}
        {isWaiting && (
          <Waiting heading={<CommentsHeading />}>
            Die Kommentare werden geladen
          </Waiting>
        )}
        {/* Last, where it moves nothing. */}
        {hasFailed && !isDeleted && (
          <div role="status" className="flex flex-wrap items-center gap-2">
            <Notice tone="error">
              {parts
                ? "Anhänge und Kommentare sind möglicherweise nicht aktuell."
                : "Die Anhänge und Kommentare wurden nicht geladen."}
            </Notice>
            <Button onClick={() => void reload()}>Erneut versuchen</Button>
          </div>
        )}
        {canComment && <NewComment place={comments} draft="" />}
      </ItemDeleted>
    </fieldset>
  );
}

/** As high as a section that has nothing in it. */
const Waiting = ({
  heading,
  children,
}: {
  heading: ReactNode;
  children: string;
}) => (
  <section className={`${sectionClass} min-h-12`}>
    {heading}
    <span className="sr-only">{children}</span>
  </section>
);

function EntryComments({
  asked,
  notificationId,
  first,
  ...section
}: Omit<Parameters<typeof CommentSection>[0], "focus"> & {
  /** What COMMENT_PARAM named when the entry was opened. */
  asked: string | null;
  notificationId: string | null;
}) {
  // The last one as it was then, not one that comes later.
  const [commentId] = useState(
    asked === LAST_COMMENT ? first.items[0]?.id : asked,
  );
  return (
    <CommentSection
      {...section}
      first={first}
      focus={commentId ? { commentId, notificationId } : undefined}
    />
  );
}

function EntryFiles({
  target,
  held,
  detach,
  reload,
}: {
  target: Record<"workspaceId" | "baseId" | "tableId" | "entryId", string>;
  held: BaseEntryFiles;
  detach: Parameters<typeof Attachments>[0]["detach"];
  reload: () => Promise<void>;
}) {
  const { place, canEdit, maxBytes } = useSource();
  const { workspaceId, baseId, tableId, entryId } = target;
  return (
    <Attachments
      workspaceId={workspaceId}
      scope={`${place.accountId}:${baseId}:${entryId}:attached`}
      url={`/api/v1/bases/${baseId}/tables/${tableId}/entries/${entryId}/files`}
      gone="Diesen Eintrag gibt es hier nicht mehr."
      target={target}
      detach={detach}
      items={held.files.map(({ version, ...file }) => ({
        ...file,
        file: file.id,
        fileVersion: version,
        detachable: canEdit,
        finding: null,
      }))}
      hrefOf={(file) => filePath(workspaceId, null, file)}
      note={held.hidden + held.unavailable > 0 && <WithheldFiles held={held} />}
      canAttach={canEdit}
      maxBytes={maxBytes}
      onChanged={() => void reload()}
      chooser={
        <ExistingFile
          workspaceId={workspaceId}
          attach={async (file) => {
            const answer = await attachEntryFileAction(target, file).catch(
              unanswered,
            );
            await reload();
            return answer;
          }}
        />
      }
    />
  );
}

/** Attaches a file that lies anywhere in the workspace. */
function ExistingFile({
  workspaceId,
  attach,
}: {
  workspaceId: string;
  attach: (file: string) => Promise<AttachmentAnswer>;
}) {
  const [isOpen, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <>
      <Button
        look="quiet"
        aria-haspopup="dialog"
        onClick={() => {
          setError(null);
          setOpen(true);
        }}
      >
        Vorhandene Datei anhängen
      </Button>
      {isOpen && (
        <Sheet
          title="Vorhandene Datei anhängen"
          full
          wide
          footer={null}
          onClose={() => setOpen(false)}
        >
          {error && <Notice tone="error">{error}</Notice>}
          <FilePicker
            place={{ workspaceId }}
            onPick={async ({ id }) => {
              setError(null);
              const answer = await attach(id);
              if (answer.status === "refused") setError(answer.message);
              else setOpen(false);
            }}
          />
        </Sheet>
      )}
    </>
  );
}
