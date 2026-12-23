"use client";

import Link from "next/link";
import { useEffect, useState, type MouseEvent, type Ref } from "react";
import { Button } from "./button";
import { Icon } from "./icons";
import { currentSetting, type SettingsFrame } from "./settings-nav";
import { TabNav } from "./tab-nav";

const BACK = "Zurück zur App";

/** The anchor of the address: a click on a link to the same page fires no hashchange. */
function useHash(pathname: string) {
  const [hash, setHash] = useState("");
  useEffect(() => {
    const read = () => setHash(window.location.hash);
    read();
    window.addEventListener("hashchange", read);
    window.addEventListener("popstate", read);
    return () => {
      window.removeEventListener("hashchange", read);
      window.removeEventListener("popstate", read);
    };
  }, [pathname]);
  const onClickCapture = (event: MouseEvent) => {
    const link = (event.target as Element).closest("a");
    if (link) setHash(link.hash);
  };
  return { hash, onClickCapture };
}

type Props = { frame: SettingsFrame; pathname: string; back: string };

/** Takes the place of the sidebar on the settings pages. */
export function SettingsSidebar({
  frame,
  pathname,
  back,
  collapseRef,
  onCollapse,
}: Props & { collapseRef: Ref<HTMLButtonElement>; onCollapse: () => void }) {
  const { hash, onClickCapture } = useHash(pathname);
  const current = currentSetting(frame.entries, pathname, hash);
  const row =
    "hover:bg-hover rounded-control min-h-target flex w-full items-center gap-2 px-2 py-1 text-sm";
  return (
    <div
      role="group"
      aria-label="Seitenleiste"
      className="hidden min-h-0 flex-1 flex-col md:flex"
      onClickCapture={onClickCapture}
    >
      <div className="flex items-center gap-1 p-2 pb-0">
        <Link href={back} className={`${row} min-w-0 flex-1`}>
          <Icon name="back" />
          <span className="min-w-0 truncate">{BACK}</span>
        </Link>
        <Button
          ref={collapseRef}
          look="quiet"
          icon="panelLeft"
          label="Seitenleiste einklappen"
          title="Seitenleiste einklappen (Strg+B)"
          aria-keyshortcuts="Control+B Meta+B"
          onClick={onCollapse}
        />
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto p-2 pt-3">
        <p className="text-faint px-2 pb-1 text-xs wrap-anywhere">
          {frame.title}
        </p>
        {frame.entries.map((entry) => (
          <Link
            key={entry.href}
            href={entry.href}
            aria-current={
              entry === current
                ? pathname + (entry.href.includes("#") ? hash : "") ===
                  entry.href
                  ? "page"
                  : "true"
                : undefined
            }
            className={`${row} text-muted aria-[current]:text-fg aria-[current]:bg-active aria-[current]:font-semibold`}
          >
            <Icon name={entry.icon} />
            <span className="min-w-0 truncate">{entry.title}</span>
          </Link>
        ))}
      </div>
    </div>
  );
}

/** On a phone, above the page: the way back and the areas as a row of tabs. */
export function SettingsTabs({ frame, pathname, back }: Props) {
  const { hash, onClickCapture } = useHash(pathname);
  const current = currentSetting(frame.entries, pathname, hash);
  return (
    <div className="md:hidden" onClickCapture={onClickCapture}>
      <div className="flex min-w-0 items-center gap-2 px-4">
        <Link
          href={back}
          className="min-h-target flex shrink-0 items-center gap-2 text-sm"
        >
          <Icon name="back" />
          {BACK}
        </Link>
        <span className="text-faint ml-auto min-w-0 truncate text-sm">
          {frame.title}
        </span>
      </div>
      <TabNav
        label="Bereiche der Einstellungen"
        items={frame.entries.map(({ title, href }) => ({ title, href }))}
        current={current?.href.includes("#") ? current.href : pathname}
        className="px-4"
      />
    </div>
  );
}
