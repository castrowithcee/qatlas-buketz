import type { ComponentProps, ReactNode } from "react";
import { PageHeader } from "./page-header";
import { LoadingSpot } from "./page-loading/spot";
import { PlaceHead } from "./place-head";

// Also around the form of a page that is still loading, see page-loading/.
export const APP_PAGE =
  "mx-auto flex w-full max-w-2xl flex-col gap-6 p-4 has-[[data-wide]]:max-w-none md:p-6";
// A single page brings its own line with the way to it, see PageHead.
export const PLACE_PAGE =
  "flex w-full min-w-0 flex-col has-[[data-fill]]:h-[calc(100dvh-var(--phone-room)-env(safe-area-inset-top)-env(safe-area-inset-bottom))] has-[[data-fill]]:min-h-112 md:has-[[data-fill]]:h-[calc(100dvh-var(--top-bar)-0.5rem-2px)] has-[[data-single-page]]:[&>[data-place-head]]:hidden";
export const PLACE_TITLE = "px-4 py-1 md:px-6 md:py-2.5";
export const PLACE_CONTENT =
  "flex w-full max-w-2xl min-w-0 flex-col gap-6 p-4 has-[[data-fill]]:min-h-0 has-[[data-fill]]:flex-1 has-[[data-flush]]:max-w-none has-[[data-flush]]:gap-0 has-[[data-flush]]:p-0 has-[[data-wide]]:max-w-none has-[[data-wide]]:gap-2 has-[[data-wide]]:pt-2 md:px-6";
/** Of a single page: below PageHead, beside the column of PageTreePanel. */
export const PAGE_BODY =
  "col-start-2 row-start-2 mx-auto flex w-full max-w-[48rem] min-w-0 flex-col gap-3 p-4 md:px-6";

/**
 * A page inside the app frame. The pages before the sign-in use `Shell`. Content marked `data-wide`
 * gets the whole width.
 */
export function AppPage({
  children,
  ...header
}: ComponentProps<typeof PageHeader> & { children: ReactNode }) {
  return (
    <main className={APP_PAGE}>
      <PageHeader {...header} />
      {children}
    </main>
  );
}

/**
 * A page of a place with areas: header, tabs and content stand close together over the whole width.
 * The content keeps a readable width, unless it is marked `data-wide`. With `data-flush` it lies
 * directly below the tabs and at the edges, with `data-fill` as well it also ends with the window.
 */
export function PlacePage({
  header,
  tabs,
  children,
}: {
  header: ReactNode;
  /** A line, where the place has no areas to choose from. */
  tabs?: ReactNode;
  children: ReactNode;
}) {
  return (
    <main className={PLACE_PAGE}>
      <PlaceHead>
        <div className={PLACE_TITLE}>{header}</div>
        {tabs ?? <div className="border-line border-b" />}
      </PlaceHead>
      <LoadingSpot level="place" />
      <div className={PLACE_CONTENT}>{children}</div>
    </main>
  );
}
