"use client";

import { usePathname, useRouter } from "next/navigation";
import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { DEFAULT_OPEN_AS, type OpenAs } from "@/lib/accounts/open-as-rules";
import { Segmented } from "./choice";
import type { IconName } from "./icons";
import { Menu } from "./menu";

const OpenAsContext = createContext<{
  openAs: OpenAs;
  choose: (next: OpenAs) => void;
  openOver: (view: string) => void;
  backOver: (item: string) => void;
}>({
  openAs: DEFAULT_OPEN_AS,
  choose() {},
  openOver() {},
  backOver() {},
});

/**
 * What the account opens tasks and other items with an address as, `choose` changes it. `openOver`
 * leaves an item that was opened by its address for a view, and opens it again from there. `backOver`
 * goes from a page that was opened from an item back to the view behind both, and opens the item again.
 */
export const useOpenAs = () => useContext(OpenAsContext);

export function OpenAsProvider({
  initial,
  save,
  children,
}: {
  initial: OpenAs;
  /** Keeps the choice for the account. */
  save: (next: OpenAs) => Promise<unknown>;
  children: ReactNode;
}) {
  const router = useRouter();
  const pathname = usePathname();
  /** Goes before what the server says, whose answer may be older. */
  const [chosen, setChosen] = useState<OpenAs | null>(null);
  /** What to open once the view is there: only from the view itself does the router open it over it. */
  const waiting = useRef<{ view?: string; item: string }>(null);
  useEffect(() => {
    const next = waiting.current;
    waiting.current = null;
    if (!next || (next.view ?? pathname) !== pathname) return;
    router.push(next.item, { scroll: false });
  }, [pathname, router]);
  return (
    <OpenAsContext
      value={{
        openAs: chosen ?? initial,
        choose(next) {
          setChosen(next);
          // Without an answer the choice holds at least until the next load.
          save(next).catch(() => {});
        },
        openOver(view) {
          waiting.current = { view, item: pathname };
          router.replace(view);
        },
        backOver(item) {
          waiting.current = { item };
          // The entry of the item alone does not tell the router what lay behind it, if it has to load that.
          window.history.go(-2);
        },
      }}
    >
      {children}
    </OpenAsContext>
  );
}

const CHOICES: { id: OpenAs; label: string; icon: IconName }[] = [
  { id: "side", label: "Seitenleiste", icon: "panelRight" },
  { id: "popup", label: "Pop-up", icon: "appWindow" },
  { id: "whole", label: "Vollseite", icon: "maximize" },
];

/** The menu "Öffnen als". A phone has room for one way only. */
export function OpenAsMenu({
  current,
  onChoose,
}: {
  current: OpenAs;
  onChoose: (next: OpenAs) => void;
}) {
  return (
    <div className="contents max-md:hidden noscript:hidden">
      <Menu
        label="Öffnen als"
        look="quiet"
        icon={CHOICES.find(({ id }) => id === current)!.icon}
        items={CHOICES.map((choice) => ({
          ...choice,
          group: "Öffnen als",
          checked: choice.id === current,
        }))}
        onSelect={(id) => onChoose(id as OpenAs)}
      />
    </div>
  );
}

/** The same choice as a setting of the account. */
export function OpenAsSetting() {
  const { openAs, choose } = useOpenAs();
  return (
    <div className="self-start noscript:hidden">
      <Segmented
        label="Öffnen als"
        name="openAs"
        compact
        value={openAs}
        options={CHOICES}
        onChange={choose}
      />
    </div>
  );
}
