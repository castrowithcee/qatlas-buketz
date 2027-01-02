"use client";

import { useTranslations } from "next-intl";
import Link from "next/link";
import { useState } from "react";
import { ADMIN_PATH } from "@/lib/auth/routes";
import type { NavAccount } from "./account-menu";
import {
  AccountSection,
  BarFrame,
  BarLink,
  SHEET_HEADING,
  SHEET_ROW,
} from "./bar-frame";
import type { DeletedPlace } from "./deleted-workspaces";
import { DeletedWorkspaceList } from "./restore-workspace";
import { Icon } from "./icons";
import { InstanceRow, type Modes } from "./mode-switch";
import {
  currentEntry,
  barEntries,
  currentPlace,
  navEntries,
  type NavCounts,
  type NavEntry,
  type NavWorkspace,
} from "./nav-entries";
import { useNavTitles, useSettingsTitle } from "./nav-titles";
import { CountBadge, CountText } from "./nav-count";
import { PhoneBarSetup, usePhoneBar } from "./phone-bar-setup";
import { Sheet } from "./sheet";
import { SymbolTile } from "./symbol";
import {
  administrationStart,
  currentSetting,
  readableAreas,
} from "./settings-nav";

type Props = {
  workspaces: NavWorkspace[];
  deleted: DeletedPlace[];
  selected: NavWorkspace | undefined;
  account: NavAccount;
  pathname: string;
  counts: NavCounts;
  onChoose: (workspaceId: string) => void;
};

/** The bar of whoever works in a workspace, with the areas that the account has chosen. */
export function PhoneBar({ modes, ...props }: Props & { modes: Modes | null }) {
  const { selected, pathname, counts } = props;
  const workspaceId = selected?.id ?? null;
  const { chosen } = usePhoneBar();
  const inBar = barEntries(chosen, workspaceId, selected?.hasPersonal);
  const rest = navEntries(workspaceId, selected?.hasPersonal).filter(
    (entry) => !inBar.includes(entry),
  );
  const isCurrent = (entry: NavEntry) =>
    currentEntry(entry, workspaceId, pathname, selected?.personalPlaces);
  return (
    <BarFrame
      modes={modes}
      // What is new and has no place in the bar.
      unread={rest.reduce(
        (sum, { count }) =>
          sum + (count && count !== "openTasks" ? counts[count] : 0),
        0,
      )}
      isMoreCurrent={
        rest.some(isCurrent) ||
        (!!selected && !!currentSetting(readableAreas(selected), pathname))
      }
      sheet={(close) => (
        <MoreSheet {...props} modes={modes} rest={rest} onClose={close} />
      )}
    >
      {inBar.map((entry) => (
        <BarLink
          key={entry.id}
          href={entry.href(workspaceId)}
          icon={entry.icon}
          current={isCurrent(entry)}
          badge={<CountBadge of={entry} counts={counts} />}
        >
          <BarTitle entry={entry} />
          <CountText of={entry} counts={counts} />
        </BarLink>
      ))}
    </BarFrame>
  );
}

/** The short title, read out as the whole one. */
function BarTitle({ entry }: { entry: NavEntry }) {
  const titles = useNavTitles();
  const title = titles.title(entry);
  const short = titles.short(entry);
  if (!short) return title;
  if (title.endsWith(short)) {
    return (
      <>
        <span className="sr-only">{title.slice(0, -short.length)}</span>
        {short}
      </>
    );
  }
  return (
    <>
      <span aria-hidden="true">{short}</span>
      <span className="sr-only">{title}</span>
    </>
  );
}

const isOnTop = ({ section }: NavEntry) => section === "top";

function MoreSheet({
  workspaces,
  deleted,
  selected,
  account,
  pathname,
  counts,
  onChoose,
  onClose,
  modes,
  rest,
}: Props & {
  modes: Modes | null;
  /** The entries without a place in the bar. */
  rest: NavEntry[];
  onClose: () => void;
}) {
  const [isSettingUp, setSettingUp] = useState(false);
  const t = useTranslations("frame");
  const titles = useNavTitles();
  const settingsTitle = useSettingsTitle();
  const workspaceId = selected?.id ?? null;
  const administration = selected && administrationStart(selected);
  const readable = selected ? readableAreas(selected) : [];
  const entry = (item: NavEntry) => (
    <Link
      key={item.id}
      href={item.href(workspaceId)}
      aria-current={currentEntry(
        item,
        workspaceId,
        pathname,
        selected?.personalPlaces,
      )}
      onClick={onClose}
      className={`${SHEET_ROW} relative`}
    >
      <Icon name={item.icon} />
      <span className="min-w-0 flex-1 break-words">
        {titles.title(item)}
        <CountText of={item} counts={counts} />
      </span>
      <CountBadge of={item} counts={counts} />
    </Link>
  );
  const link = (
    href: string,
    title: string,
    current: "page" | "true" | undefined = currentPlace(pathname, href),
  ) => (
    <Link
      key={href}
      href={href}
      aria-current={current}
      onClick={onClose}
      className={SHEET_ROW}
    >
      {title}
    </Link>
  );
  // In its place: closing it leaves both.
  if (isSettingUp) return <PhoneBarSetup onClose={onClose} />;
  return (
    <Sheet
      title={t("more")}
      closeLabel={t("close")}
      onClose={onClose}
      footer={null}
    >
      <InstanceRow modes={modes} onOpen={onClose} />
      <div>{rest.filter(isOnTop).map(entry)}</div>
      <section>
        <h3 className={SHEET_HEADING}>{t("workspace")}</h3>
        {!selected && (
          <p className="text-muted px-3 text-sm">{t("noWorkspaceYet")}</p>
        )}
        {workspaces.map(({ id, name }) => (
          <button
            key={id}
            type="button"
            aria-pressed={id === workspaceId}
            className={SHEET_ROW}
            onClick={() => {
              onClose();
              onChoose(id);
            }}
          >
            <SymbolTile kind="workspace" id={id} name={name} size="mark" />
            <span className="min-w-0 flex-1 wrap-anywhere">{name}</span>
            {id === workspaceId && <Icon name="check" />}
          </button>
        ))}
        {account.admin && link(ADMIN_PATH, t("createWorkspace"))}
        <DeletedWorkspaceList workspaces={deleted} onRestored={onClose} />
      </section>
      <div>{rest.filter((item) => !isOnTop(item)).map(entry)}</div>
      {selected && (
        <div>
          {readable.map((area) =>
            link(
              area.href,
              settingsTitle(area.id),
              currentPlace(pathname, area.href) ??
                (area === currentSetting(readable, pathname)
                  ? "true"
                  : undefined),
            ),
          )}
          {administration && link(administration.href, t("administration"))}
        </div>
      )}
      <AccountSection account={account} pathname={pathname} onClose={onClose}>
        <button
          type="button"
          className={SHEET_ROW}
          onClick={() => setSettingUp(true)}
        >
          {t("phoneBar.setUp")}
        </button>
      </AccountSection>
    </Sheet>
  );
}
