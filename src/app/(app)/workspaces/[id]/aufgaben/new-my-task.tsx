"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@/app/_ui/button";
import { Notice } from "@/app/_ui/form";
import { Menu } from "@/app/_ui/menu";
import { Sheet } from "@/app/_ui/sheet";
import { Sign } from "@/app/_ui/symbol";
import type { Presets } from "../projekte/[projectId]/aufgaben/presets";
import { QuickAdd } from "../projekte/[projectId]/aufgaben/quick-add";
import { addMyTaskAction, myTaskFormAction, type MyTaskForm } from "./actions";

type Props = {
  workspaceId: string;
  /** Those the account may add tasks to. */
  projects: { id: string; name: string }[];
};

/** The main action of "Meine Aufgaben": a new task for the account, in the project it chooses. */
export function NewMyTask(props: Props) {
  const [isOpen, setOpen] = useState(false);
  return (
    <>
      <Button
        look="primary"
        icon="plus"
        compact
        aria-haspopup="dialog"
        data-tip="Aufgabe anlegen"
        aria-description="Aufgabe anlegen"
        onClick={() => setOpen(true)}
      >
        Aufgabe
      </Button>
      {isOpen && <NewTaskSheet {...props} onClose={() => setOpen(false)} />}
    </>
  );
}

export function NewTaskSheet({
  workspaceId,
  projects,
  presets,
  onClose,
}: Props & {
  /** What the task gets besides its project. */
  presets?: Presets;
  onClose: () => void;
}) {
  const [chosen, setChosen] = useState(
    projects.length === 1 ? projects[0]!.id : "",
  );
  /** Entered before the project was changed, which is what the other fields depend on. */
  const [title, setTitle] = useState("");
  const form = useRef<HTMLDivElement>(null);
  function choose(id: string) {
    const entered =
      form.current?.querySelector<HTMLInputElement>("input[name=title]");
    if (entered) setTitle(entered.value);
    setChosen(id);
  }
  // It may be gone or archived by now.
  const project = projects.find(({ id }) => id === chosen);
  return (
    <Sheet title="Neue Aufgabe" onClose={onClose}>
      <div className="flex flex-col items-start gap-1 text-sm">
        <span aria-hidden="true">Projekt</span>
        <Menu
          label="Projekt wählen"
          look="secondary"
          value={project?.id ?? ""}
          items={projects.map(({ id, name }) => ({
            id,
            label: name,
            sign: <Sign kind="project" id={id} />,
          }))}
          onSelect={choose}
          searchable
        >
          {project && (
            <>
              <span className="sr-only">Projekt: </span>
              <Sign kind="project" id={project.id} />
            </>
          )}
          <span className="min-w-0 truncate">
            {project?.name ?? "Projekt wählen"}
          </span>
        </Menu>
      </div>
      {project && (
        <div ref={form}>
          <TaskForm
            key={project.id}
            workspaceId={workspaceId}
            projectId={project.id}
            title={title}
            presets={presets}
            onOpenTask={onClose}
          />
        </div>
      )}
    </Sheet>
  );
}

function TaskForm({
  workspaceId,
  projectId,
  title,
  presets,
  onOpenTask,
}: {
  workspaceId: string;
  projectId: string;
  title: string;
  presets?: Presets;
  onOpenTask: () => void;
}) {
  const [form, setForm] = useState<MyTaskForm>();
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let current = true;
    myTaskFormAction(workspaceId, projectId, presets)
      .catch((): MyTaskForm => ({ status: "refused" }))
      .then((answer) => current && setForm(answer));
    return () => {
      current = false;
    };
    // The presets are those the sheet was opened with.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workspaceId, projectId]);
  useEffect(() => {
    box.current?.querySelector<HTMLElement>("[data-autofocus]")?.focus();
  }, [form]);

  if (!form) return <p role="status">Wird geladen …</p>;
  if (form.status === "refused") {
    return (
      <Notice tone="error">
        In diesem Projekt lässt sich gerade keine Aufgabe anlegen. Prüfe die
        Verbindung oder wähle ein anderes Projekt.
      </Notice>
    );
  }
  return (
    <div ref={box}>
      <QuickAdd
        workspaceId={workspaceId}
        projectId={projectId}
        options={form.options}
        sections={form.sections}
        add={addMyTaskAction}
        title={title}
        presets={form.presets}
        autoFocus
        onOpenTask={onOpenTask}
      />
    </div>
  );
}
