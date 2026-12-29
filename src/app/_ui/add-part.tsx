"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { flushSync } from "react-dom";
import { Button } from "./button";
import type { IconName } from "./icons";
import { Menu } from "./menu";
import { sectionHeading } from "./section";

/** What can be added to an object. The last two are asked by its menu of actions, not offered here. */
export type Part =
  "subtask" | "link" | "dependency" | "file" | "parent" | "project";

const MENU: { id: Part; label: string; icon: IconName }[] = [
  { id: "subtask", label: "Unteraufgabe", icon: "tasks" },
  { id: "link", label: "Verknüpfung", icon: "link" },
  { id: "dependency", label: "Abhängigkeit", icon: "forward" },
  { id: "file", label: "Datei", icon: "file" },
];

type Offers = Partial<Record<Part, () => void>>;
const Offered = createContext<Offers>({});
const Offer = createContext<
  ((part: Part, open: () => void) => () => void) | null
>(null);

/** Around one object, so that its "Hinzufügen" opens the sections of this one only. */
export function AddScope({ children }: { children: ReactNode }) {
  const [offers, setOffers] = useState<Offers>({});
  const offer = useCallback((part: Part, open: () => void) => {
    setOffers((all) => ({ ...all, [part]: open }));
    return () =>
      setOffers((all) => {
        const rest = { ...all };
        delete rest[part];
        return rest;
      });
  }, []);
  return (
    <Offer value={offer}>
      <Offered value={offers}>{children}</Offered>
    </Offer>
  );
}

/** Whether this lies in an AddScope, whose sections hide until something is in them. */
export const useInAddScope = () => useContext(Offer) !== null;

export const useOffered = () => useContext(Offered);

/**
 * The fields that add to one section: closed until the menu or the plus asks. `panelRef` goes on the
 * element around them.
 */
export function useAddPanel(part: Part, canAdd: boolean) {
  const offer = useContext(Offer);
  const [isOpen, setOpen] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  // Where the focus goes back to on closing.
  const from = useRef<HTMLElement | null>(null);
  const open = useCallback(() => {
    from.current = document.activeElement as HTMLElement | null;
    // At once, so that the field can take the focus while the tap is handled.
    flushSync(() => setOpen(true));
    panel.current
      ?.querySelector<HTMLElement>(
        "input:not([type=hidden]):not([type=file]), button, summary",
      )
      ?.focus();
  }, []);
  useEffect(() => {
    if (canAdd) return offer?.(part, open);
  }, [canAdd, offer, part, open]);
  function close() {
    const inside = panel.current?.contains(document.activeElement);
    flushSync(() => setOpen(false));
    if (inside) from.current?.focus();
  }
  function onKeyDown(event: KeyboardEvent) {
    if (event.key !== "Escape" || event.defaultPrevented) return;
    // A surrounding sheet must stay open.
    event.preventDefault();
    event.stopPropagation();
    close();
  }
  return { isOpen, open, close, panelRef: panel, onKeyDown };
}

/** A section or a panel of fields: without JavaScript it always shows. */
export const shownClass = (isShown: boolean) =>
  isShown ? "flex" : "hidden noscript:flex";

/** The heading of a section with something in it, and the plus that adds to it. */
export function PartHeading({
  title,
  onAdd,
}: {
  title: string;
  onAdd?: () => void;
}) {
  return (
    <div className="flex items-center gap-1">
      <h3 className={sectionHeading}>{title}</h3>
      {onAdd && (
        <Button
          look="quiet"
          icon="plus"
          label={`${title}: hinzufügen`}
          className="md:pointer-fine:opacity-0 md:pointer-fine:group-hover/part:opacity-100 md:pointer-fine:focus-visible:opacity-100 noscript:hidden"
          onClick={onAdd}
        />
      )}
    </div>
  );
}

/** The one "Hinzufügen" below the sections, with what the account may add. */
export function AddMenu() {
  const offers = useOffered();
  const items = MENU.filter(({ id }) => offers[id]);
  if (items.length === 0) return null;
  return (
    <div className="noscript:hidden">
      <Menu
        label="Hinzufügen"
        look="quiet"
        icon="plus"
        className="-ml-3"
        items={items}
        onSelect={(id) => offers[id as Part]?.()}
      >
        Hinzufügen
      </Menu>
    </div>
  );
}

/** Takes back the fields of a section. */
export const CloseAdd = ({ onClose }: { onClose: () => void }) => (
  <Button look="quiet" className="self-start noscript:hidden" onClick={onClose}>
    Fertig
  </Button>
);
