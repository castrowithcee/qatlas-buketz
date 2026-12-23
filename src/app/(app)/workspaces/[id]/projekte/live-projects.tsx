"use client";

import type { ReactNode } from "react";
import type { Change } from "@/app/_ui/follow-changes";
import { LivePlace } from "@/app/_ui/live-place";

/** What the overview shows. Tasks count for the progress; the stream does not say what changed. */
const SHOWN = new Set([
  "project",
  "project_member",
  "project_group",
  "group",
  "workspace_member",
  "project_status",
  "task",
  "task_status",
  "field_definition",
  "field_option",
  "project_field",
  "project_list_view",
]);
const isShown = ({ type }: Change) => SHOWN.has(type);

export function LiveProjects(props: {
  accountId: string;
  workspaceId: string;
  children: ReactNode;
}) {
  return <LivePlace {...props} concerns={isShown} />;
}
