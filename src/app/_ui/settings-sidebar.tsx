"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { AreaNav, NAV_ROW } from "./area-nav";
import { Icon } from "./icons";
import { settingsAddress, type SettingsFrame } from "./settings-nav";
import { SymbolTile } from "./symbol";
import { TabNav } from "./tab-nav";

type Props = {
  frame: SettingsFrame;
  pathname: string;
  back: { href: string; title: string };
};

/** Takes the place of the sidebar on the settings pages. */
export function SettingsSidebar({
  frame,
  pathname,
  back,
  collapse,
}: Props & {
  /** The button that folds the sidebar. */
  collapse: ReactNode;
}) {
  return (
    <>
      <div className="flex items-center gap-1 p-2 pb-0">
        <Link href={back.href} className={`${NAV_ROW} min-w-0 flex-1`}>
          <Icon name="back" />
          <span className="min-w-0 truncate">{back.title}</span>
        </Link>
        {collapse}
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto p-2 pt-3">
        <p className="text-faint flex items-center gap-1.5 px-2 pb-1 text-xs wrap-anywhere">
          {frame.workspaceId && (
            <SymbolTile
              kind="workspace"
              id={frame.workspaceId}
              name={frame.title}
              size="mark"
            />
          )}
          <span className="min-w-0">{frame.title}</span>
        </p>
        <AreaNav groups={[frame.entries]} pathname={pathname} />
      </div>
    </>
  );
}

/** On a phone, above the page: the way back and the areas as a row of tabs. */
export function SettingsTabs({ frame, pathname, back }: Props) {
  return (
    <div className="md:hidden">
      <div className="flex min-w-0 items-center gap-2 px-4">
        <Link
          href={back.href}
          data-edge-back
          className="min-h-target flex shrink-0 items-center gap-2 text-sm"
        >
          <Icon name="back" />
          {back.title}
        </Link>
        <span className="text-faint ml-auto min-w-0 truncate text-sm">
          {frame.title}
        </span>
      </div>
      <TabNav
        label="Bereiche der Einstellungen"
        items={frame.entries.map(({ title, href }) => ({ title, href }))}
        current={settingsAddress(pathname)}
        className="px-4"
      />
    </div>
  );
}
