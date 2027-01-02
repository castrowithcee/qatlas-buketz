import {
  useLayoutEffect,
  useRef,
  type MouseEvent,
  type RefObject,
} from "react";
import { isPlainClick } from "../item-view";
import { OUT_OF_REACH } from "./bones";
import type { KeptPage } from "./kept-pages";
import { LateNotice } from "./late-notice";

/** What a click is for in a part that is out of reach. */
export function hitIn(part: HTMLElement, { clientX, clientY }: MouseEvent) {
  part.inert = false;
  const hit = document.elementFromPoint(clientX, clientY);
  part.inert = true;
  return hit;
}

/** The link that a click in the copy is for, unless something else lies over it. */
function linkAt(copy: HTMLElement, event: MouseEvent) {
  const hit = hitIn(copy, event)?.closest("a, button, input, label, [role]");
  return hit instanceof HTMLAnchorElement &&
    hit.origin === window.location.origin &&
    !hit.target &&
    !hit.hasAttribute("download")
    ? hit.pathname + hit.search + hit.hash
    : null;
}

/** How a page was left, until it is there again. Only its links work. */
export function KeptPageView({
  ref,
  page,
  top,
  onLink,
}: {
  ref: RefObject<HTMLDivElement | null>;
  page: KeptPage;
  top: number;
  onLink: (href: string) => void;
}) {
  const copy = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    copy.current!.replaceChildren(page.content.cloneNode(true));
  }, [page]);

  return (
    <div
      ref={ref}
      data-kept-page
      onClick={(event) => {
        const href = isPlainClick(event) && linkAt(copy.current!, event);
        if (href) onLink(href);
      }}
      // Scrolled, it is the window for what sticks below the bar of the app.
      className={`flex flex-col ${top ? "overflow-y-hidden [--top-bar:0px]" : "overflow-y-clip"}`}
    >
      <div ref={copy} {...OUT_OF_REACH} className="shrink-0 md:pb-2" />
      <LateNotice />
    </div>
  );
}
