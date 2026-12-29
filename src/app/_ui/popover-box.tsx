"use client";

import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  type SyntheticEvent,
} from "react";
import { menuBox } from "./menu";
import { seenArea } from "./place-box";
import { PullHandle, usePullDown } from "./pull-down";
import { PHONE } from "./touch";

export type Anchor = {
  left: number;
  right: number;
  top: number;
  bottom: number;
};

const stop = (event: SyntheticEvent) => event.stopPropagation();

function placeSheet({ style }: HTMLElement, isSteady: boolean) {
  const { top, height } = seenArea();
  style.left = style.right = style.top = style.minWidth = "";
  // Above an on-screen keyboard.
  style.bottom = `${Math.max(0, window.innerHeight - top - height)}px`;
  style.maxHeight = `${0.85 * height}px`;
  style.height = isSteady ? style.maxHeight : "";
}

/**
 * The frame of what opens from a control: beside `anchor`, or on a phone as a sheet at the bottom. Render it only while
 * it is open, next to what opens it and not in a portal: a modal dialog around it would make it unusable there.
 */
export function PopoverBox({
  box,
  id,
  role,
  label,
  state,
  isSteady = false,
  anchor,
  arrange,
  focus,
  onKeyDownCapture,
  onTab,
  onClose,
  className = "",
  children,
}: {
  box: RefObject<HTMLDivElement | null>;
  id?: string;
  role?: "dialog";
  label: string;
  /** With every other one it is placed and gets the focus again. */
  state: string;
  /** As a sheet it is always as high as it can get. */
  isSteady?: boolean;
  anchor: () => Anchor;
  /** Places it on a wide screen. */
  arrange: (box: HTMLElement, beside: Anchor) => void;
  focus: (box: HTMLElement) => void;
  onKeyDownCapture: (event: KeyboardEvent) => void;
  onTab?: () => void;
  /** It has to be taken away now, and the focus has to go somewhere unless it is elsewhere already. */
  onClose: () => void;
  className?: string;
  children: ReactNode;
}) {
  const place = useEffectEvent(() => {
    const element = box.current!;
    if (window.matchMedia(PHONE).matches) placeSheet(element, isSteady);
    else arrange(element, anchor());
  });
  const enter = useEffectEvent(() => {
    box.current!.showPopover();
    place();
    focus(box.current!);
  });
  useLayoutEffect(() => enter(), [state]);
  useEffect(() => {
    const again = () => place();
    window.addEventListener("resize", again);
    window.visualViewport?.addEventListener("resize", again);
    return () => {
      window.removeEventListener("resize", again);
      window.visualViewport?.removeEventListener("resize", again);
    };
  }, []);
  usePullDown(box, onClose, PHONE);

  return (
    <div
      ref={box}
      id={id}
      role={role}
      aria-label={role && label}
      popover="auto"
      tabIndex={-1}
      onKeyDownCapture={onKeyDownCapture}
      // The keys and what is typed belong to it and not to a form or table around it.
      onKeyDown={(event) => {
        if (event.key === "Tab") onTab?.();
        else event.stopPropagation();
      }}
      onInput={stop}
      onChange={stop}
      onClick={(event) => {
        event.stopPropagation();
        // The backdrop of a popover lets taps through to the page, so ::after covers it.
        const element = box.current!;
        if (
          event.target === element &&
          event.clientY < element.getBoundingClientRect().top
        ) {
          onClose();
        }
      }}
      // React hands them on to a popover around this one.
      onBeforeToggle={stop}
      onToggle={(event) => {
        event.stopPropagation();
        if (event.newState === "closed") onClose();
      }}
      className={`${menuBox} flex-col outline-none open:flex ${className}`}
    >
      <PullHandle className="absolute top-1.5 left-1/2 -translate-x-1/2 md:hidden" />
      <p
        aria-hidden="true"
        className="text-faint shrink-0 px-3 pt-2.5 pb-1.5 text-sm md:hidden"
      >
        {label}
      </p>
      {children}
    </div>
  );
}
