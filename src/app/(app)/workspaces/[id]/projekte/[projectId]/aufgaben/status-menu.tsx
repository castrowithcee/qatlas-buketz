"use client";

import { startTransition, useActionState } from "react";
import { Notice } from "@/app/_ui/form";
import { Menu } from "@/app/_ui/menu";
import { Status } from "@/app/_ui/status";
import type { StatusCategory } from "@/lib/catalogs";
import { setStatusAction } from "./actions";

export type StatusChoice = {
  id: string;
  name: string;
  category: StatusCategory;
};

/** Shows the status of a task and changes it to any other active one. */
export function StatusMenu({
  taskId,
  version,
  title,
  current,
  choices,
}: {
  taskId: string;
  version: number;
  title: string;
  /** May be an inactive status, which is then not among the choices. */
  current: StatusChoice;
  choices: StatusChoice[];
}) {
  const [state, action, pending] = useActionState(setStatusAction, null);
  const select = (status: string) => {
    if (status === current.id || pending) return;
    const form = new FormData();
    form.set("taskId", taskId);
    form.set("version", String(version));
    form.set("status", status);
    startTransition(() => action(form));
  };
  return (
    <>
      <Menu
        label={`Status von ${title}`}
        look="quiet"
        value={current.id}
        items={choices.map(({ id, name, category }) => ({
          id,
          label: <Status name={name} category={category} />,
        }))}
        onSelect={select}
      >
        <span className="sr-only">{`Status von ${title}: `}</span>
        <Status name={current.name} category={current.category} />
      </Menu>
      {state && (
        <div className="order-last basis-full">
          <Notice tone="error">{state.message}</Notice>
        </div>
      )}
    </>
  );
}
