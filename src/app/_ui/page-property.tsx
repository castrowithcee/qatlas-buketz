"use client";

import {
  useLayoutEffect,
  useRef,
  type ComponentProps,
  type ReactNode,
} from "react";
import { Icon, type IconName } from "./icons";

/** What a property of a page is told by `PageProperties` while it can be changed. */
export type PropertyState = {
  /** Asked for by its own button or by "Eigenschaft hinzufügen". Until it is closed it shows, even without a value. */
  isOpen: boolean;
  onOpen: () => void;
  onClose: () => void;
};

/** Marks the element around the button that adds a property, which takes the focus from a line that goes away. */
export const ADDS_PROPERTY = { "data-add-property": "" };

/** The line of one property below the title: its name, and below that the value, which `button` makes a button. */
export function PropertyLine({
  name,
  icon,
  button,
  input,
  mark,
  below,
  children,
}: {
  name: string;
  icon: IconName;
  button?: ComponentProps<"button">;
  /** In the place of the button, for a value that is entered. */
  input?: ReactNode;
  /** The state of saving, beside the button. */
  mark?: ReactNode;
  below?: ReactNode;
  children: ReactNode;
}) {
  const line = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = line.current!;
    return () => {
      if (!element.contains(document.activeElement)) return;
      element.parentElement
        ?.querySelector<HTMLElement>("[data-add-property] button")
        ?.focus({ preventScroll: true });
    };
  }, []);
  return (
    <div
      ref={line}
      data-property={name}
      className="flex max-w-full min-w-0 flex-col gap-0.5 text-sm"
    >
      <span
        aria-hidden={button !== undefined}
        className="text-muted flex items-center gap-1.5 text-[0.8125rem]"
      >
        <Icon name={icon} className="size-3.5" />
        {name}
      </span>
      {button ? (
        <div className="flex min-w-0 items-center gap-1">
          {input || (
            <button
              type="button"
              data-tip={`${name} ändern`}
              aria-description={`${name} ändern`}
              className="hover:bg-hover aria-expanded:bg-hover rounded-control min-h-target -ml-1.5 flex min-w-0 flex-wrap items-center gap-1 px-1.5 py-1 text-left max-md:min-h-[44px]"
              {...button}
            >
              <span className="sr-only">{name}: </span>
              {children}
            </button>
          )}
          {mark}
        </div>
      ) : (
        <div className="flex min-w-0 flex-wrap items-center gap-1">
          {children}
        </div>
      )}
      {below}
    </div>
  );
}
