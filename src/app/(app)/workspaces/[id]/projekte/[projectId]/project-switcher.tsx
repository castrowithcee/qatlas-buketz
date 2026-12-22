"use client";

import Link from "next/link";
import type { KeyboardEvent } from "react";
import { projectPath } from "@/lib/auth/routes";
import { Icon } from "@/app/_ui/icons";
import type { NavWorkspace } from "@/app/_ui/app-frame";

/** Takes the place of the sidebar on small screens. A `details` element opens without JavaScript. */
export function ProjectSwitcher({
  projectId,
  workspaces,
}: {
  projectId: string;
  workspaces: Omit<NavWorkspace, "teamspaces">[];
}) {
  function onKeyDown(event: KeyboardEvent<HTMLDetailsElement>) {
    const details = event.currentTarget;
    if (event.key !== "Escape" || !details.open) return;
    details.open = false;
    details.querySelector("summary")!.focus();
  }

  return (
    <details onKeyDown={onKeyDown} className="md:hidden">
      <summary className="border-control bg-surface rounded-control min-h-target flex cursor-pointer items-center justify-between gap-2 border px-4 py-2 text-sm">
        Projekt wechseln
        <Icon name="chevron" />
      </summary>
      <div className="border-line rounded-box mt-1 flex flex-col gap-2 border p-2">
        {workspaces.map((workspace) => {
          const projects = workspace.projects.filter(
            (project) => !project.archived || project.id === projectId,
          );
          if (projects.length === 0) return null;
          return (
            <div key={workspace.id}>
              <p className="text-muted px-2 text-xs font-semibold wrap-anywhere">
                {workspace.name}
              </p>
              <ul aria-label={workspace.name}>
                {projects.map((project) => (
                  <li key={project.id}>
                    <Link
                      href={projectPath(workspace.id, project.id)}
                      aria-current={
                        project.id === projectId ? "true" : undefined
                      }
                      // The layout of the same project stays, so it does not close by itself.
                      onClick={(event) => {
                        event.currentTarget.closest("details")!.open = false;
                      }}
                      className="hover:bg-active aria-[current]:bg-active aria-[current]:border-accent rounded-control min-h-target flex items-center border-l-4 border-transparent px-2 py-1 text-sm aria-[current]:font-semibold"
                    >
                      <span className="min-w-0 wrap-anywhere">
                        {project.name}
                        {project.archived ? " (archiviert)" : ""}
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          );
        })}
      </div>
    </details>
  );
}
