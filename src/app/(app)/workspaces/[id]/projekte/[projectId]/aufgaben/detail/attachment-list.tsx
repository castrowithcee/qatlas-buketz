"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "@/app/_ui/button";
import { Select } from "@/app/_ui/choice";
import {
  Attachments,
  unanswered,
  type AttachmentItem,
} from "@/app/_ui/files/attachments";
import { Notice } from "@/app/_ui/form";
import { filePath } from "@/lib/auth/routes";
import { isMarkdownName, MARKDOWN_FILE_MAX_BYTES } from "@/lib/files/rules";
import {
  attachFileAction,
  detachAttachmentAction,
  projectFilesAction,
  type AttachmentAnswer,
  type ProjectFiles,
} from "../attachment-actions";
import type { CommentTarget } from "../comment-actions";
import { PageFromFile } from "./page-from-file";
import { Hidden, useSend } from "./use-send";

/** The files attached to a task. */
export function AttachmentList({
  accountId,
  target,
  title,
  items,
  canAttach,
  maxBytes,
}: {
  accountId: string;
  target: CommentTarget;
  /** Of the task. */
  title: string;
  items: AttachmentItem[];
  canAttach: boolean;
  maxBytes: number;
}) {
  const router = useRouter();
  const { workspaceId, projectId, taskId } = target;
  return (
    <Attachments
      workspaceId={workspaceId}
      scope={`${accountId}:${projectId}:${taskId}`}
      url={`/api/v1/tasks/${taskId}/projects/${projectId}/attachments`}
      gone="Die Aufgabe gibt es hier nicht mehr."
      target={target}
      dropOn={title}
      detach={detachAttachmentAction}
      items={items}
      hrefOf={(file) =>
        filePath(workspaceId, { kind: "project", id: projectId }, file)
      }
      canAttach={canAttach}
      maxBytes={maxBytes}
      onChanged={() => router.refresh()}
      chooser={<Existing target={target} attached={items} />}
      actionsOf={(item) =>
        // detachable tells that the account may edit in the place of the file.
        item.detachable &&
        item.scanStatus !== "blocked" &&
        item.size <= MARKDOWN_FILE_MAX_BYTES &&
        isMarkdownName(item) && (
          <PageFromFile file={item.file} name={item.name} />
        )
      }
    />
  );
}

/** Attaches a file that lies in the opened project already. The files load when asked for. */
function Existing({
  target,
  attached,
}: {
  target: CommentTarget;
  attached: AttachmentItem[];
}) {
  const attach = useSend<AttachmentAnswer>(attachFileAction, unanswered);
  const [files, setFiles] = useState<ProjectFiles | null>(null);
  const [state, setState] = useState<"closed" | "loading" | "open" | "failed">(
    "closed",
  );

  async function load(before: ProjectFiles | null) {
    setState("loading");
    const page = await projectFilesAction(target, before?.next ?? null).catch(
      () => null,
    );
    if (!page) return setState("failed");
    setFiles({
      items: [...(before?.items ?? []), ...page.items],
      next: page.next,
    });
    setState("open");
  }

  const options = files?.items.filter(
    ({ id }) => !attached.some(({ file }) => file === id),
  );
  return (
    <>
      <Button
        look="quiet"
        aria-expanded={state !== "closed"}
        disabled={state === "loading"}
        onClick={() => {
          attach.reset();
          if (state === "closed") void load(null);
          else setState("closed");
        }}
      >
        Vorhandene Datei anhängen
      </Button>
      {state !== "closed" && (
        <div className="flex w-full flex-col gap-2 text-sm">
          {state === "loading" && <Notice>Dateien werden geladen.</Notice>}
          {state === "failed" && (
            <Notice tone="error">
              Die Dateien konnten nicht geladen werden.
            </Notice>
          )}
          {options && options.length === 0 && !files!.next && (
            <p className="text-muted">
              In diesem Projekt gibt es keine weitere Datei.
            </p>
          )}
          {options && options.length > 0 && (
            <form
              {...attach.form}
              data-control="attach-existing"
              className="flex flex-wrap items-end gap-2"
            >
              <Hidden fields={target} />
              <div className="min-w-0 flex-1 basis-40">
                <Select
                  label="Datei des Projekts"
                  name="fileId"
                  required
                  empty="Datei wählen"
                  options={options}
                />
              </div>
              <Button type="submit" disabled={attach.busy}>
                Anhängen
              </Button>
            </form>
          )}
          {files?.next && state === "open" && (
            <Button
              look="quiet"
              className="self-start"
              onClick={() => void load(files)}
            >
              Weitere Dateien laden
            </Button>
          )}
          {attach.answer?.status === "refused" && (
            <Notice tone="error">{attach.answer.message}</Notice>
          )}
        </div>
      )}
    </>
  );
}
