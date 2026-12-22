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
import { buttonClass } from "@/app/_ui/button";
import { Icon } from "@/app/_ui/icons";
import { followChanges, type Connection } from "./follow-changes";

/** Keeps the pages of a project up to date and says when that is not possible. */
export function LiveProject({
  workspaceId,
  projectId,
  children,
}: {
  workspaceId: string;
  projectId: string;
  children: ReactNode;
}) {
  const router = useRouter();
  const [connection, setConnection] = useState<Connection>("ok");
  const [refreshing, startRefresh] = useTransition();
  const follower = useRef<ReturnType<typeof followChanges>>(null);

  useEffect(() => {
    const following = followChanges({
      workspaceId,
      projectId,
      refresh: () => startRefresh(() => router.refresh()),
      onConnection: setConnection,
    });
    follower.current = following;
    return following.stop;
  }, [workspaceId, projectId, router]);

  useEffect(() => {
    if (!refreshing) follower.current?.refreshed();
  }, [refreshing]);

  if (connection === "lost") return <AccessLost />;
  return (
    <>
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
        <div role="alert">
          {connection === "signed_out" && (
            <p className={BANNER}>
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
      </div>
    </>
  );
}

const BANNER =
  "border-control bg-surface text-fg rounded-box pointer-events-auto flex items-center gap-2 border p-3 text-sm shadow-lg";

/** Covers the whole app, whose navigation still names what is gone. */
function AccessLost() {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => ref.current!.showModal(), []);
  return (
    <dialog
      ref={ref}
      aria-labelledby="access-lost"
      // It stays: there is nothing to go back to.
      onCancel={(event) => event.preventDefault()}
      onClose={(event) => event.currentTarget.showModal()}
      className="bg-surface text-fg m-0 h-dvh max-h-none w-full max-w-none flex-col items-center justify-center gap-4 p-6 text-center open:flex"
    >
      <h1 id="access-lost" className="text-2xl font-semibold">
        Kein Zugriff mehr
      </h1>
      <p>Dein Zugriff auf dieses Projekt ist entfallen.</p>
      {/* A full load on purpose: the navigation must be read again. */}
      <a href={HOME_PATH} className={buttonClass("primary")}>
        Zur Startseite
      </a>
    </dialog>
  );
}
