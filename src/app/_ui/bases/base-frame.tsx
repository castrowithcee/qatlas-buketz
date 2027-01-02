import Link from "next/link";
import type { ReactNode } from "react";
import { basePath } from "@/lib/auth/routes";
import { rememberOpened } from "../history/history-link";
import { Sign, type ObjectSymbol } from "../symbol";

/**
 * Around a base on a page. It is as high as its entries, which scroll within it from a certain height on. That
 * is also its height while they load.
 */
export function BaseFrame({
  name,
  bar,
  isBusy = false,
  hasMargin = false,
  children,
}: {
  name: string;
  bar: ReactNode;
  isBusy?: boolean;
  /** Room at the side for the sign that chooses an entry. */
  hasMargin?: boolean;
  children: ReactNode;
}) {
  return (
    <div
      role="group"
      aria-label={`Base: ${name}`}
      aria-busy={isBusy}
      // In the editor no text of a block can be selected, but in a field it has to be.
      className={`border-line rounded-content bg-bg text-fg flex flex-col overflow-hidden border text-sm font-normal [&_:is(input,textarea)]:select-text ${isBusy ? "h-(--embedded)" : "max-h-(--embedded)"}`}
    >
      <div
        data-live-bar
        className="flex min-h-11 min-w-0 shrink-0 flex-wrap items-center gap-x-2 py-1 pr-1.5 pl-3"
      >
        {bar}
      </div>
      <div
        // Otherwise a click beside the entries would put the focus into the text around the block.
        tabIndex={-1}
        className={`border-line flex min-h-0 flex-1 flex-col gap-2 overflow-auto border-t px-3 py-2 [--phone-room:calc(0px_-_env(safe-area-inset-bottom))] max-md:pb-0 ${hasMargin ? "md:pl-8" : ""}`}
      >
        {children}
      </div>
    </div>
  );
}

export function BaseName({
  workspaceId,
  id,
  name,
  symbol,
}: {
  workspaceId: string;
  id: string;
  name: string;
  symbol?: ObjectSymbol | null;
}) {
  const href = basePath(workspaceId, id);
  return (
    <>
      <Sign kind="base" id={id} symbol={symbol} />
      <Link
        href={href}
        // Not before it is opened: the page of a base brings much with it.
        prefetch={false}
        onClick={() => rememberOpened(href)}
        className="min-h-target inline-flex min-w-0 items-center font-semibold wrap-anywhere hover:underline"
      >
        {name}
      </Link>
    </>
  );
}
