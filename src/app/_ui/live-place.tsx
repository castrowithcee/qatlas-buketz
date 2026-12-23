"use client";

import { useRouter } from "next/navigation";
import {
  useEffect,
  useRef,
  useState,
  useTransition,
  type ReactNode,
} from "react";
import { HOME_PATH, SIGN_IN_PATH } from "@/lib/auth/routes";
import type { PagePlace } from "@/lib/pages";
import { buttonClass } from "./button";
import { followChanges, type Connection } from "./follow-changes";
import { Icon } from "./icons";
import { losePages, takeRescuedTexts } from "./open-pages";
import {
  handOver,
  OfferedTexts,
  takeOwnTexts,
  UNAVAILABLE,
  type OwnText,
} from "./own-text";
import { pagesChanged } from "./page-tree-store";
import { RescuedTextSheet } from "./rescued-text";
import { projectKey } from "./use-save";

/** Keeps the pages of a project or teamspace up to date and says when that is not possible. */
export function LivePlace({
  accountId,
  workspaceId,
  place,
  children,
}: {
  accountId: string;
  workspaceId: string;
  place: PagePlace;
  children: ReactNode;
}) {
  const router = useRouter();
  const [connection, setConnection] = useState<Connection>("ok");
  const [texts, setTexts] = useState<OwnText[]>([]);
  const [refreshing, startRefresh] = useTransition();
  const follower = useRef<ReturnType<typeof followChanges>>(null);

  useEffect(() => {
    const following = followChanges({
      workspaceId,
      placeId: place.id,
      refresh: () => startRefresh(() => router.refresh()),
      onPages: pagesChanged,
      onConnection(next) {
        setConnection(next);
        if (next !== "lost") return;
        // Before the pages go away with the place.
        const cleared = losePages(place.id);
        const rescued = () =>
          takeRescuedTexts().map(({ text, isTask }) => ({
            label: isTask ? "Beschreibung" : "Seite",
            text,
          }));
        const own = [
          ...takeOwnTexts(projectKey(accountId, place.id)),
          ...rescued(),
        ];
        setTexts(own);
        // The navigation, the router and the memory of the tab still hold what is gone. The page
        // that answers the address then offers the texts.
        void cleared.finally(() => {
          const all = [...own, ...rescued()];
          setTexts(all);
          // Not earlier: whatever takes them before the load would lose them to it.
          if (handOver(accountId, all)) window.location.reload();
        });
      },
    });
    follower.current = following;
    return following.stop;
  }, [accountId, workspaceId, place.id, router]);

  useEffect(() => {
    if (!refreshing) follower.current?.refreshed();
  }, [refreshing]);

  if (connection === "lost") return <AccessLost texts={texts} />;
  return (
    <>
      <RescuedTextSheet />
      {children}
      {/* Stays above the navigation bar of small screens and hides nothing at the end of the page. */}
      <div className="pointer-events-none sticky bottom-[calc(4.5rem+env(safe-area-inset-bottom))] z-10 flex justify-center px-4 md:bottom-4">
        <div role="status">
          {connection === "offline" && (
            <p className={BANNER}>
              <Icon name="warning" />
              Keine Verbindung. Stand eventuell veraltet.
            </p>
          )}
        </div>
        {connection === "signed_out" && (
          <p role="alert" className={BANNER}>
            <Icon name="warning" />
            <span>
              Du bist abgemeldet.{" "}
              <a href={SIGN_IN_PATH} className="underline">
                Zur Anmeldung
              </a>
            </span>
          </p>
        )}
      </div>
    </>
  );
}

/** Keeps the page trees of the sidebar up to date while no place of the workspace is open. */
export function FollowPages({ workspaceId }: { workspaceId: string }) {
  useEffect(
    () =>
      followChanges({
        workspaceId,
        placeId: null,
        refresh: () => {},
        onPages: pagesChanged,
        onConnection: () => {},
      }).stop,
    [workspaceId],
  );
  return null;
}

const BANNER =
  "border-control bg-surface text-fg rounded-box pointer-events-auto flex items-center gap-2 border p-3 text-sm shadow-lg";

/** Covers the whole app until the page is loaded anew. */
function AccessLost({ texts }: { texts: OwnText[] }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => ref.current!.showModal(), []);
  return (
    <dialog
      ref={ref}
      aria-labelledby="access-lost"
      // It stays: there is nothing to go back to.
      onCancel={(event) => event.preventDefault()}
      onClose={(event) => event.currentTarget.showModal()}
      className="bg-surface text-fg m-0 h-dvh max-h-none w-full max-w-none overflow-y-auto p-6 text-center open:flex"
    >
      <div className="m-auto flex w-full max-w-2xl flex-col items-center gap-4">
        <h1 id="access-lost" className="text-2xl font-semibold">
          {UNAVAILABLE}
        </h1>
        <OfferedTexts texts={texts} />
        {/* A full load on purpose, too. */}
        <a href={HOME_PATH} className={buttonClass("primary")}>
          Zur Startseite
        </a>
      </div>
    </dialog>
  );
}
