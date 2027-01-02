"use client";

import { useTranslations } from "next-intl";
import type { NavAccount } from "./account-menu";
import { AreaNav } from "./area-nav";
import { AccountSection, BarFrame, BarLink, SHEET_ROW } from "./bar-frame";
import { InstanceRow, type Modes } from "./mode-switch";
import { currentPlace } from "./nav-entries";
import { useSettingsTitle } from "./nav-titles";
import { currentSetting, entriesOf, type SettingsGroup } from "./settings-nav";
import { Sheet } from "./sheet";

/** The areas of a frame at the bottom of a phone, all of them behind "Mehr". */
export function AreaBar({
  groups,
  modes,
  account,
  pathname,
  unread,
}: {
  groups: readonly SettingsGroup[];
  modes: Modes | null;
  account: NavAccount;
  pathname: string;
  /** Of the notifications, for an account that finds them nowhere else. */
  unread?: number;
}) {
  const t = useTranslations("frame");
  const titleOf = useSettingsTitle();
  const entries = entriesOf(groups);
  const current = currentSetting(entries, pathname);
  return (
    <BarFrame
      modes={modes}
      unread={unread ?? 0}
      isMoreCurrent={!!current && !current.isInBar}
      sheet={(close) => (
        <Sheet
          title={t("more")}
          closeLabel={t("close")}
          onClose={close}
          footer={null}
        >
          <InstanceRow modes={modes} onOpen={close} />
          <AreaNav
            groups={groups}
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
      {entries
        .filter(({ isInBar }) => isInBar)
        .sort(
          (a, b) => Number(a.isInBar === "last") - Number(b.isInBar === "last"),
        )
        .map(({ id, href, icon }) => (
          <BarLink
            key={href}
            href={href}
            icon={icon}
            current={currentPlace(pathname, href)}
          >
            {titleOf(id)}
          </BarLink>
        ))}
    </BarFrame>
  );
}
