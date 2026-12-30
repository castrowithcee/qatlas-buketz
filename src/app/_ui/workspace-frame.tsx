"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { AccountMenu, type NavAccount } from "./account-menu";
import { AreaNav, READ_ONLY } from "./area-nav";
import { Icon } from "./icons";
import type { SettingsFrame } from "./settings-nav";
import { BackRow } from "./settings-sidebar";
import { SymbolTile } from "./symbol";

/** The frame of a workspace in `settingsFrame`. */
export type WorkspaceAreas = SettingsFrame & { workspaceId: string };

type Props = {
  frame: WorkspaceAreas;
  back: { href: string; title: string };
};

const kindOf = ({ isReadOnly }: WorkspaceAreas) =>
  isReadOnly ? READ_ONLY : "Verwaltung";

const WorkspaceMark = ({ frame }: Pick<Props, "frame">) => (
  <SymbolTile
    kind="workspace"
    id={frame.workspaceId}
    name={frame.title}
    size="mark"
  />
);

/** Takes the place of the sidebar around the areas of a workspace. */
export function WorkspaceSidebar({
  frame,
  back,
  account,
  pathname,
  collapse,
}: Props & {
  account: NavAccount;
  pathname: string;
  /** The button that folds the sidebar. */
  collapse: ReactNode;
}) {
  return (
    <>
      <BackRow back={back} collapse={collapse} />
      <div className="flex items-center gap-2 px-4 pt-2">
        <WorkspaceMark frame={frame} />
        <span className="min-w-0 flex-1">
          <span
            className="block truncate text-sm font-semibold"
            data-tip={frame.title}
          >
            {frame.title}
          </span>
          <span className="text-faint block text-xs">{kindOf(frame)}</span>
        </span>
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto p-2 pt-3">
        <AreaNav groups={frame.groups} pathname={pathname} />
      </div>
      <div className="border-line border-t p-2">
        <AccountMenu account={account} />
      </div>
    </>
  );
}

/** Above the page on a phone, and wherever nothing else would tell that the area can only be read. */
export function WorkspaceStrip({
  frame,
  back,
  isFolded,
}: Props & {
  /** Whether the sidebar is folded. */
  isFolded: boolean;
}) {
  return (
    <div
      className={`border-line bg-ground md:bg-bg flex min-h-11 items-center gap-2 border-b px-4 text-sm ${isFolded && frame.isReadOnly ? "" : "md:hidden"}`}
    >
      <Link
        href={back.href}
        aria-label={back.title}
        data-edge-back
        className="text-muted rounded-control -ml-3 flex size-[44px] shrink-0 items-center justify-center"
      >
        <Icon name="back" className="size-5" />
      </Link>
      <WorkspaceMark frame={frame} />
      {/* With large text on a phone both need a line of their own. */}
      <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2">
        <span className="max-w-full truncate font-semibold">{frame.title}</span>
        <span className="text-muted ml-auto">{kindOf(frame)}</span>
      </span>
    </div>
  );
}
