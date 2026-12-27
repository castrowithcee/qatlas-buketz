"use client";

import type { ReactNode } from "react";
import { AccountMenu, type NavAccount } from "./account-menu";
import { AreaNav } from "./area-nav";
import { AccountSection, BarFrame, BarLink, SHEET_ROW } from "./bar-frame";
import { Icon } from "./icons";
import type { Modes } from "./mode-switch";
import { currentPlace } from "./nav-entries";
import { currentSetting, INSTANCE_GROUPS } from "./settings-nav";
import { Sheet } from "./sheet";

const TITLE = "Instanzverwaltung";

const InstanceMark = () => (
  <span
    aria-hidden="true"
    className="rounded-control flex size-6 shrink-0 items-center justify-center bg-(--instance) text-(--instance-fg)"
  >
    <Icon name="server" className="size-3.5" />
  </span>
);

type Props = {
  account: NavAccount;
  pathname: string;
  /** Of the notifications, for an account that finds them nowhere else. */
  unread: number | undefined;
};

/** Takes the place of the sidebar for whoever runs the instance. */
export function InstanceSidebar({
  account,
  pathname,
  address,
  unread,
  collapse,
}: Props & {
  /** Where the instance is reached. */
  address: string;
  /** The button that folds the sidebar. */
  collapse: ReactNode;
}) {
  return (
    <>
      <div className="flex items-center gap-2 p-2 pb-0">
        <span className="flex min-w-0 flex-1 items-center gap-2 pl-2">
          <InstanceMark />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm font-semibold">
              {TITLE}
            </span>
            <span className="text-faint block truncate text-xs" title={address}>
              {address}
            </span>
          </span>
        </span>
        {collapse}
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto p-2 pt-3">
        <AreaNav groups={INSTANCE_GROUPS} pathname={pathname} />
      </div>
      <div className="border-line border-t p-2">
        <AccountMenu account={account} unread={unread} />
      </div>
    </>
  );
}

/** On a phone, above the page: which frame this is, and of which instance. */
export function InstanceStrip({ address }: { address: string }) {
  return (
    <div
      data-instance
      className="border-line flex min-h-11 flex-wrap items-center gap-x-2 border-b bg-(--instance-strip) px-4 py-1 text-sm md:hidden"
    >
      <InstanceMark />
      <span className="font-semibold">{TITLE}</span>
      <span className="text-muted ml-auto max-w-full truncate">{address}</span>
    </div>
  );
}

/** The same areas at the bottom of a phone, the rest behind "Mehr". */
export function InstanceBar({
  modes,
  ...props
}: Props & { modes: Modes | null }) {
  const { account, pathname, unread } = props;
  const entries = INSTANCE_GROUPS.flat();
  const inBar = entries.filter(({ isInBar }) => isInBar);
  const current = currentSetting(entries, pathname);
  return (
    <BarFrame
      modes={modes}
      unread={unread ?? 0}
      isMoreCurrent={!!current && !current.isInBar}
      sheet={(close) => (
        <Sheet title="Mehr" onClose={close} footer={null}>
          <AreaNav
            groups={INSTANCE_GROUPS}
            pathname={pathname}
            rowClass={SHEET_ROW}
            onOpen={close}
          />
          <AccountSection
            account={account}
            pathname={pathname}
            unread={unread}
            onClose={close}
          />
        </Sheet>
      )}
    >
      {inBar.map(({ title, href, icon }) => (
        <BarLink
          key={href}
          href={href}
          icon={icon}
          current={currentPlace(pathname, href)}
        >
          {title}
        </BarLink>
      ))}
    </BarFrame>
  );
}
