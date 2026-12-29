"use client";

import { useEffect, useMemo, useState } from "react";
import { BoardCanvas } from "@/app/_ui/board/board-canvas";
import { loadPicture } from "@/app/_ui/board/load-surface";
import { sessionStore, useOpenBoard } from "@/app/_ui/board/open-board";
import { Chip } from "@/app/_ui/chip";
import { fileNameOf, saveBlob } from "@/app/_ui/download";
import { People } from "@/app/_ui/editor/people";
import { Menu } from "@/app/_ui/menu";
import { SaveMark } from "@/app/_ui/save-state";
import { SaidLine } from "@/app/_ui/watch";
import { viewOf } from "@/lib/boards/format/view";
import { isOwnAddress } from "@/lib/boards/own-address";
import { collabGuestPath } from "@/lib/pages/collab-protocol";
import { actorLabel } from "@/lib/tasks/actor-label";
import type { GuestState } from "./guest";
import type { GuestImages } from "./guest-images";
import { readSession } from "./requests";

/** The connection tells nothing of the name and the background. */
const FOLLOW_MS = 60_000;

/** The board of a link with what a guest needs, and nothing that leads into the app. */
export function OpenGuestBoard({
  linkId,
  guest,
  images,
  onEnd,
  onLeave,
}: {
  linkId: string;
  guest: GuestState;
  images: GuestImages;
  /** The guest may not see the board any more. */
  onEnd: () => void;
  /** Whether the browser has forgotten the guest. */
  onLeave: () => Promise<boolean>;
}) {
  const { id } = guest.board;
  const store = useMemo(
    () =>
      sessionStore({
        boardId: id,
        member: null,
        // The path of the cookie, whatever case the address has.
        path: collabGuestPath(id, linkId.toLowerCase()),
      }),
    [id, linkId],
  );
  const board = useOpenBoard(store);
  const [{ name, look }, setFrame] = useState(guest.board);
  const [said, setSaid] = useState("");
  const { document, presence, canEdit, end } = board;

  const isGone = end === "gone";
  useEffect(() => {
    if (isGone) onEnd();
  }, [isGone, onEnd]);

  useEffect(() => {
    let isOver = false;
    async function follow() {
      if (globalThis.document.hidden) return;
      const answer = await readSession(linkId);
      if (isOver) return;
      if (answer.status === "ok") setFrame(answer.value.board);
      // Also without a connection, which would have told it.
      else if (answer.status === "ended") store.forget();
    }
    const timer = setInterval(follow, FOLLOW_MS);
    globalThis.document.addEventListener("visibilitychange", follow);
    return () => {
      isOver = true;
      clearInterval(timer);
      globalThis.document.removeEventListener("visibilitychange", follow);
    };
  }, [linkId, store]);

  async function savePicture() {
    if (!document) return;
    setSaid("");
    try {
      const draw = await loadPicture();
      const elements = viewOf(document.all()).map((element) =>
        typeof element.link === "string" && isOwnAddress(element.link)
          ? { ...element, link: null }
          : element,
      );
      const appState = { viewBackgroundColor: look.background };
      saveBlob(
        await draw({ elements, appState }, undefined, images.addressOf),
        fileNameOf(name, "png"),
      );
    } catch {
      setSaid("Das Bild ließ sich nicht erstellen.");
    }
  }

  async function goAway() {
    setSaid("");
    if (await onLeave()) return;
    setSaid("Das ging gerade nicht. Prüfe die Verbindung.");
  }

  if (isGone) return null;
  return (
    <main className="flex h-dvh min-w-0 flex-col pt-[env(safe-area-inset-top)] pr-[env(safe-area-inset-right)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)]">
      <header className="border-rule flex min-h-12 shrink-0 flex-wrap items-center gap-x-2 border-b px-3 py-1 md:px-4">
        <h1 className="line-clamp-2 min-w-16 font-[650] wrap-anywhere">
          {name}
        </h1>
        <span role="status" className="shrink-0">
          {document &&
            (canEdit ? (
              <span className="sr-only">Du zeichnest mit</span>
            ) : (
              <Chip>Nur ansehen</Chip>
            ))}
        </span>
        <div className="ml-auto flex min-w-0 items-center gap-2 pl-1">
          <SaveMark
            state={document && canEdit ? board.save : undefined}
            isOffline={board.isOffline}
            compact
          />
          {presence && (
            <People presence={presence} label="Auch auf diesem Board" />
          )}
          <Menu
            label="Aktionen für dieses Board"
            look="quiet"
            icon="actions"
            className="min-w-[32px]! shrink-0 px-0! pointer-coarse:min-w-[44px]!"
            items={[
              {
                id: "png",
                label: "Als PNG herunterladen",
                icon: "download",
                disabled: !document,
                group: `Du bist ${actorLabel({ type: "guest", tokenName: null, guestName: guest.name })}`,
              },
              {
                id: "leave",
                label: "Board verlassen",
                icon: "signOut",
                separated: true,
              },
            ]}
            onSelect={(entry) =>
              void (entry === "leave" ? goAway() : savePicture())
            }
          />
        </div>
        {said && (
          <div className="basis-full">
            <SaidLine tone="error" text={said} />
          </div>
        )}
      </header>
      <div className="min-h-0 flex-1">
        <BoardCanvas
          board={board}
          name={name}
          look={look}
          target={null}
          guest={{ images }}
        />
      </div>
    </main>
  );
}
