"use client";

import { useState } from "react";
import { Segmented } from "@/app/_ui/choice";
import { SaveMark } from "@/app/_ui/save-state";
import { ControlInput } from "../control-input";
import { SafeMarkdown } from "../markdown";
import type { Control } from "../values";
import type { EditedTask } from "./edited-task";
import { useTextEditor } from "./text-editor";
import { useTaskValue } from "./use-task-value";

/** The description of a task, with its own form to change it and a preview. */
export function DescriptionEditor({
  task,
  control,
}: {
  task: EditedTask;
  control: Control;
}) {
  const description = useTaskValue(task, control);
  const { form, editing, close, edit } = useTextEditor(description);
  const [view, setView] = useState<"write" | "preview">("write");
  const text = description.confirmed.description?.[0];
  const entered = description.value.description?.[0];
  const preview = editing && view === "preview";
  return (
    <section className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-x-2">
        <h3 className="text-base font-semibold">Beschreibung</h3>
        <SaveMark state={description.state} />
        {edit(
          "Beschreibung bearbeiten",
          text ? undefined : "Beschreibung hinzufügen",
        )}
      </div>
      {text && !editing && <SafeMarkdown>{text}</SafeMarkdown>}
      <form
        ref={form}
        data-control={control.name}
        action={description.form.action}
        onSubmit={(event) => {
          description.form.onSubmit(event);
          close();
        }}
        className={`flex-col gap-2 ${editing ? "flex" : "hidden noscript:flex"}`}
      >
        {description.hidden}
        <div className="noscript:hidden">
          <Segmented
            label="Ansicht"
            name="view"
            value={view}
            options={[
              { id: "write", label: "Schreiben" },
              { id: "preview", label: "Vorschau" },
            ]}
            onChange={setView}
          />
        </div>
        {preview &&
          (entered ? (
            <SafeMarkdown>{entered}</SafeMarkdown>
          ) : (
            <p className="text-muted text-sm">Noch kein Text.</p>
          ))}
        <div className={preview ? "hidden" : undefined}>
          <ControlInput
            control={control}
            values={description.value}
            onChange={(name, texts) => description.edit({ [name]: texts })}
          />
        </div>
        {description.bar({
          editor: true,
          onDiscard: () => {
            description.discard();
            close();
          },
        })}
      </form>
    </section>
  );
}
