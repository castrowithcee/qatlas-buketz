"use client";

import { useTranslations } from "next-intl";
import Link from "next/link";
import { AreaNav, NAV_ROW } from "./area-nav";
import { Icon } from "./icons";
import { useSettingsTitle } from "./nav-titles";
import { entriesOf, settingsAddress, type SettingsFrame } from "./settings-nav";
import { TabNav } from "./tab-nav";

type Props = {
  frame: SettingsFrame;
  pathname: string;
  back: { href: string; title: string };
};

/** The first line of the sidebar in a frame with a way back. */
export const BackRow = ({ back }: Pick<Props, "back">) => (
  <div className="p-2 pb-0">
    <Link href={back.href} className={NAV_ROW}>
      <Icon name="back" />
      <span className="min-w-0 truncate">{back.title}</span>
    </Link>
  </div>
);

/** Takes the place of the sidebar in the settings of the own account. */
export function SettingsSidebar({ frame, pathname, back }: Props) {
  const t = useTranslations("frame");
  return (
    <>
      <BackRow back={back} />
      <div className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto p-2 pt-3">
        <p className="text-faint px-2 pb-1 text-xs wrap-anywhere">
          {frame.title ?? t("accountSettings")}
        </p>
        <AreaNav groups={frame.groups} pathname={pathname} />
      </div>
    </>
  );
}

/** On a phone, above the page: the way back and the areas as a row of tabs. */
export function SettingsTabs({ frame, pathname, back }: Props) {
  const t = useTranslations("frame");
  const titleOf = useSettingsTitle();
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
          {frame.title ?? t("accountSettings")}
        </span>
      </div>
      <TabNav
        label={t("settingsAreas")}
        items={entriesOf(frame.groups).map(({ id, href }) => ({
          title: titleOf(id),
          href,
        }))}
        current={settingsAddress(pathname)}
        className="px-4"
      />
    </div>
  );
}
