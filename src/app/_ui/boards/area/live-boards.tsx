"use client";

import type { ReactNode } from "react";
import type { Change } from "../../follow-changes";
import { LivePlace } from "../../live-place";

/** Boards, and what decides which places the account sees and may edit in. */
const SHOWN = new Set([
  "board",
  "project",
  "project_member",
  "project_group",
  "teamspace",
  "teamspace_member",
  "teamspace_group",
  "personal",
  "personal_member",
  "group",
  "workspace_member",
]);
const isShown = ({ type }: Change) => SHOWN.has(type);

/** Keeps the boards of the whole workspace up to date. */
export function LiveBoards(props: {
  accountId: string;
  workspaceId: string;
  children: ReactNode;
}) {
  return <LivePlace {...props} concerns={isShown} />;
}
