"use client";

import { SaveMark } from "@/app/_ui/save-state";
import { ControlInput } from "../control-input";
import type { Control } from "../values";
import type { EditedTask } from "./edited-task";
import { useTextEditor } from "./text-editor";
import { useTaskValue } from "./use-task-value";

/** The heading of a task, with its own form to change it. */
export function TitleEditor({
  task,
  control,
}: {
  task: EditedTask;
  control: Control;
}) {
  const title = useTaskValue(task, control);
  const { form, editing, close, edit } = useTextEditor(title);
  return (
    <>
      <h2
        className={
          editing
            ? "sr-only"
            : "min-w-0 flex-1 basis-40 text-xl font-semibold break-words"
        }
      >
        {title.confirmed.title}
      </h2>
      {edit("Titel bearbeiten")}
      <div className="order-last basis-full">
        <SaveMark state={title.state} />
      </div>
      <form
        ref={form}
        data-control={control.name}
        action={title.form.action}
        onSubmit={(event) => {
          title.form.onSubmit(event);
          close();
        }}
        className={`order-last basis-full flex-col gap-2 ${editing ? "flex" : "hidden noscript:flex"}`}
      >
        {title.hidden}
        <ControlInput
          control={control}
          values={title.value}
          onChange={(name, texts) => title.edit({ [name]: texts })}
        />
        {title.bar({
          editor: true,
          onDiscard: () => {
            title.discard();
            close();
          },
        })}
      </form>
    </>
  );
}
