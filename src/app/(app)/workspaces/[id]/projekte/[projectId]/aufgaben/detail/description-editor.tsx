"use client";

import { useEffect, useState, type ReactNode } from "react";
import { Button } from "@/app/_ui/button";
import type { PageDisplay } from "@/app/_ui/editable-page";
import { Notice } from "@/app/_ui/form";
import { loseDescription } from "@/app/_ui/open-pages";
import { SaveMark, type SaveState } from "@/app/_ui/save-state";
import { sectionHeading } from "@/app/_ui/section";
import { useLazyComponent } from "@/app/_ui/use-lazy-component";
import { API_V1_PREFIX } from "@/lib/auth/routes";
import { collabTaskName } from "@/lib/pages/collab-protocol";
import { ControlInput } from "../control-input";
import { descriptionValues, type Control } from "../values";
import type { EditedTask } from "./edited-task";
import { useIsDeleted } from "@/app/_ui/item-deleted";
import { useTextEditor } from "@/app/_ui/use-text-editor";
import { useTaskValue } from "./use-task-value";

/**
 * The description of a task. Who may edit it writes in it at once, everybody else reads it. It can
 * also be changed as Markdown, which is saved like any other value.
 */
export function Description({
  accountId,
  taskId,
  edit,
  children,
}: {
  accountId: string;
  taskId: string;
  /** Null for who only reads. */
  edit: { task: EditedTask; control: Control } | null;
  /** The text to read, also as long as the editor cannot show it. */
  children: ReactNode;
}) {
  const canEdit = edit !== null;
  const [couldEdit] = useState(canEdit);
  useEffect(() => {
    if (canEdit) return;
    void loseDescription(accountId, collabTaskName(taskId), "read_only");
  }, [accountId, taskId, canEdit]);
  if (edit) {
    return <EditableDescription {...edit}>{children}</EditableDescription>;
  }
  return (
    <>
      {couldEdit && (
        <p
          role="status"
          className="border-control rounded-box border p-3 text-sm"
        >
          Du darfst diese Beschreibung nur noch lesen.
        </p>
      )}
      {children}
    </>
  );
}

const loadEditor = () =>
  import("@/app/_ui/editor/description-editor").then(
    ({ TaskDescription }) => TaskDescription,
  );

/** The text as it is stored now, with its revision. What the page shows may be older. */
async function readDescription(
  taskId: string,
): Promise<Pick<EditedTask, "version" | "values">> {
  const response = await fetch(
    `${API_V1_PREFIX}tasks/${taskId}?fields=version,description,descriptionRevision`,
    { cache: "no-store" },
  );
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const { version, ...description } = await response.json();
  return { version, values: descriptionValues(description) };
}

function EditableDescription({
  task,
  control,
  children,
}: {
  task: EditedTask;
  control: Control;
  children: ReactNode;
}) {
  /** What the Markdown was when it was opened. */
  const [seen, setSeen] = useState(task);
  const markdown = useTaskValue(seen, control, true);
  const { form, button, open, editing, close } = useTextEditor(markdown);
  const { Component: Editor, hasFailed } = useLazyComponent(
    !editing,
    loadEditor,
  );
  const [display, setDisplay] = useState<PageDisplay>("html");
  const [message, setMessage] = useState("");
  const isDeleted = useIsDeleted();

  async function openMarkdown(save: SaveState, tell: (it: string) => void) {
    if (save !== "confirmed") {
      return tell(
        "Dein Text ist noch nicht gespeichert. Als Markdown lässt er sich erst danach ändern.",
      );
    }
    try {
      const now = await readDescription(task.taskId);
      setSeen({ ...task, ...now });
    } catch {
      return tell(
        "Keine Antwort vom Server. Prüfe die Verbindung und versuche es noch einmal.",
      );
    }
    tell("");
    open();
  }

  const head = <h3 className={sectionHeading}>Beschreibung</h3>;
  const toggle = (save: SaveState, tell: (it: string) => void) => (
    <span className="noscript:hidden">
      <Button
        ref={button}
        look="quiet"
        icon="code"
        label="Als Markdown bearbeiten"
        onClick={() => void openMarkdown(save, tell)}
      />
    </span>
  );
  return (
    <section className="flex min-w-0 flex-col gap-2">
      {Editor && !editing ? (
        <Editor
          accountId={task.accountId}
          placeId={task.projectId}
          taskId={task.taskId}
          isPaused={isDeleted}
          head={head}
          action={toggle}
          onDisplay={setDisplay}
        />
      ) : (
        <div className="flex min-h-11 flex-wrap items-center justify-between gap-x-2 py-1">
          {head}
          <SaveMark state={markdown.state} />
          {!editing && toggle("confirmed", setMessage)}
        </div>
      )}
      {hasFailed && !editing && (
        <Notice tone="error">
          Der Editor konnte nicht geladen werden. Du kannst die Beschreibung
          lesen oder als Markdown ändern. Lade die Seite neu, um hier zu
          schreiben.
        </Notice>
      )}
      {message && !editing && <Notice tone="error">{message}</Notice>}
      {display === "html" && !editing && (
        // As high as the empty editor that follows. What stands below would move otherwise, maybe under a click.
        <div className="min-h-24 noscript:min-h-0">{children}</div>
      )}
      <form
        ref={form}
        data-control={control.name}
        action={markdown.form.action}
        onSubmit={(event) => {
          markdown.form.onSubmit(event);
          close();
        }}
        className={`flex-col gap-2 ${editing ? "flex" : "hidden noscript:flex"}`}
      >
        {markdown.hidden}
        {/* The answer can hold what others wrote, and a text without that would remove it again. */}
        <fieldset role="none" disabled={markdown.sending} className="min-w-0">
          <ControlInput
            control={control}
            values={markdown.value}
            onChange={(name, texts) => {
              const { confirmed } = markdown;
              const isSame = (texts[0] ?? "") === (confirmed[name]?.[0] ?? "");
              markdown.edit(isSame ? confirmed : { [name]: texts });
            }}
          />
        </fieldset>
        {markdown.bar({
          editor: true,
          onDiscard: () => {
            markdown.discard();
            close();
          },
        })}
      </form>
    </section>
  );
}
