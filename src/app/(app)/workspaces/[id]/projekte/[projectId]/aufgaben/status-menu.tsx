"use client";

import { Menu } from "@/app/_ui/menu";
import { Status } from "@/app/_ui/status";
import type { StatusCategory } from "@/lib/catalogs";
import { useSetStatus } from "./status-change";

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
  const setStatus = useSetStatus();
  return (
    <Menu
      label={`Status von ${title}`}
      look="quiet"
      value={current.id}
      items={choices.map(({ id, name, category }) => ({
        id,
        label: <Status name={name} category={category} />,
      }))}
      onSelect={(status) => {
        if (status !== current.id) setStatus(taskId, version, status);
      }}
    >
      <span className="sr-only">{`Status von ${title}: `}</span>
      <Status name={current.name} category={current.category} />
    </Menu>
  );
}
