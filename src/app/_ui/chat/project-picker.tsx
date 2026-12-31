import { useState } from "react";
import { remember } from "../device-prefs";
import { findOptions } from "../option";
import type { Anchor } from "../popover-box";
import { Sign } from "../symbol";
import { FindPopover, FoundLook } from "./find-popover";
import type { WorkspaceChat } from "./workspace-chat";

/** The ids of the projects that got a task from a message last on this device, the last one first. */
const LAST_COOKIE = "qatlas-one-chat-projects";
const LAST_KEPT = 10;
/** Others are found by their name. */
const SHOWN = 50;
const lastProjects = () =>
  /(?:^|; )qatlas-one-chat-projects=([^;]*)/
    .exec(document.cookie)?.[1]
    ?.split("_") ?? [];

type Project = { id: string; name: string };

/** The projects that take a task from the account, those used last first. */
export function ProjectPicker({
  chat,
  anchor,
  onPick,
  onClose,
}: {
  chat: WorkspaceChat;
  anchor: () => Anchor;
  onPick: (project: Project) => void;
  onClose: () => void;
}) {
  const [last] = useState(lastProjects);
  const [asked] = useState(() => {
    let projects: Promise<Project[]> | null = null;
    return () =>
      (projects ??= chat.api.taskProjects().catch((error: unknown) => {
        // Another try with the next letter.
        projects = null;
        throw error;
      }));
  });
  const rank = ({ id }: Project) => last.indexOf(id) + 1 || Infinity;
  return (
    <FindPopover
      label="Aufgabe anlegen in"
      placeholder="Projekt suchen"
      none={{
        found: "Kein Projekt gefunden, in dem du Aufgaben anlegen darfst.",
        yet: "Hier gibt es noch kein Projekt, in dem du Aufgaben anlegen darfst.",
      }}
      find={async (text) =>
        [...findOptions(await asked(), text)]
          // Equal ones keep their order.
          .sort((a, b) => (rank(a) < rank(b) ? -1 : rank(a) > rank(b) ? 1 : 0))
          .slice(0, SHOWN)
          .map((project) => ({
            id: project.id,
            value: project,
            look: (
              <FoundLook
                sign={<Sign kind="project" id={project.id} />}
                name={project.name}
              />
            ),
          }))
      }
      anchor={anchor}
      onPick={(project) => {
        const others = last.filter((id) => id !== project.id);
        remember(
          LAST_COOKIE,
          [project.id, ...others].slice(0, LAST_KEPT).join("_"),
        );
        onPick(project);
      }}
      onClose={onClose}
    />
  );
}
