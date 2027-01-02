import {
  useEffectEvent,
  useLayoutEffect,
  useRef,
  type MouseEvent,
} from "react";
import { hitIn } from "./kept-page-view";
import { SHOWN_ITEM, type KeptPage } from "./kept-pages";
import { LateNotice } from "./late-notice";

/** Around the dialog, see ItemSheet. One that would be modal has no backdrop here. */
const AROUND: Record<string, string> = {
  side: "contents",
  whole: "pointer-events-none absolute inset-0",
};

/**
 * How a task was left, over the view that it opens from, until it is there again. Only closing it works. Its dialog is
 * not modal, because that would take the focus, which the real one remembers for when it closes.
 */
export function KeptItemView({
  page,
  isPending,
  onClose,
}: {
  page: KeptPage;
  /** Afterwards it only covers the moment until the real dialog is open. */
  isPending: boolean;
  onClose: () => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const shape = page.content.dataset.openAs!;
  useLayoutEffect(() => {
    const dialog = page.content.cloneNode(true) as HTMLDialogElement;
    dialog.dataset.kept = "";
    dialog.removeAttribute("tabindex");
    dialog.setAttribute("aria-hidden", "true");
    for (const part of dialog.children) (part as HTMLElement).inert = true;
    if (!AROUND[shape]) dialog.style.inset = "0";
    box.current!.prepend(dialog);
    // Below another modal one nothing could be clicked, and that one stays and keeps its focus.
    if (!AROUND[shape] && document.querySelector(SHOWN_ITEM)) {
      dialog.removeAttribute("open");
      dialog.showModal();
    }
    return () => dialog.remove();
  }, [page, shape]);

  const close = useEffectEvent(onClose);
  useLayoutEffect(() => {
    if (!isPending || shape === "whole") return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      close();
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, [isPending, shape]);

  const follow = (event: MouseEvent) => {
    const target = event.target as Element;
    const header = target.querySelector<HTMLElement>(":scope > header");
    const hit = header ? hitIn(header, event) : target;
    if (hit === event.currentTarget || hit?.closest("[data-edge-back]")) {
      onClose();
    }
  };
  return (
    <div
      ref={box}
      data-kept-item={isPending ? "pending" : ""}
      // The focus stays at what opened the task.
      onMouseDown={(event) => event.preventDefault()}
      onClick={follow}
      className={AROUND[shape] ?? "bg-scrim fixed inset-0 z-40"}
    >
      {isPending && <LateNotice />}
    </div>
  );
}
