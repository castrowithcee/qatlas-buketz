"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useLostAppInputs } from "@/app/(base-app)/workspaces/[id]/apps/lost-inputs";
import { keepFilesOut } from "../../editor/files/keep-out";
import { Notice } from "../../form";
import {
  elementKey,
  placeIn,
  useBlockChanges,
  useBlocksInHtml,
  useCameNear,
} from "../../live-blocks";
import { OfferedTexts } from "../../own-text";
import { Sheet } from "../../sheet";
import { useLazyComponent } from "../../use-lazy-component";
import { EmbeddedAppFrame } from "./app-frame";

/** A block of a page that shows an app. */
export type LiveApp = {
  /** Where the app stands. */
  element: HTMLElement;
  appId: string;
  /** The page of the app that is shown first. */
  startId?: string;
  name: string;
  /** Another one comes first from now on. Missing where the page is only read. */
  setStart?: (pageId: string) => void;
};

type Shared = { workspaceId: string; isPageLocked?: boolean };

/** The apps that a page shows, each in its block. */
export function LiveApps({
  accountId,
  apps,
  onChange,
  ...shared
}: Shared & {
  accountId: string;
  apps: readonly LiveApp[];
  /** One of them may have another name by now, be hidden or be there again. */
  onChange: () => void;
}) {
  /** Also those that were shown before, which can come back. */
  const known = useRef(new Set<string>());
  useEffect(() => {
    for (const { appId } of apps) known.current.add(appId.toLowerCase());
  }, [apps]);
  const [losses, setLosses] = useState(0);
  const lose = () => {
    if (known.current.size > 0) setLosses((count) => count + 1);
  };
  // Whoever only uses an app hears nothing of it. The block asks anew by itself, see useRound.
  const round = useBlockChanges(
    shared.workspaceId,
    ({ type, id, kind }) => {
      const isMeant =
        kind.startsWith("access_") ||
        (type === "base_app" && known.current.has(id));
      return { named: isMeant, shown: isMeant };
    },
    () => {
      onChange();
      lose();
    },
  );
  const texts = useLostAppInputs(accountId, losses);
  const [seen, setSeen] = useState(0);
  return (
    <>
      {apps.map((app) =>
        createPortal(
          <Block {...shared} app={app} round={round} onHidden={lose} />,
          app.element,
          elementKey(app.element),
        ),
      )}
      {texts.length > seen && (
        <Sheet
          title="Nicht gespeicherter Text"
          onClose={() => setSeen(texts.length)}
        >
          <OfferedTexts texts={texts} />
        </Sheet>
      )}
    </>
  );
}

const loadView = () =>
  import("./app-view").then(({ EmbeddedAppView }) => EmbeddedAppView);

/** Nothing of a block is loaded before it comes near. */
function Block({
  app: { element, ...app },
  ...shown
}: Shared & { app: LiveApp; round: number; onHidden: () => void }) {
  const isNear = useCameNear(element);
  const { Component: View, hasFailed } = useLazyComponent(isNear, loadView);
  return (
    // Not the text of the page, so none of its rules for files apply.
    <div {...keepFilesOut} className="contents">
      {View ? (
        <View key={app.appId} {...app} {...shown} />
      ) : (
        <EmbeddedAppFrame name={app.name} look={null} isBusy={!hasFailed}>
          {hasFailed && (
            <Notice tone="error">
              Die App konnte nicht geladen werden. Lade die Seite neu.
            </Notice>
          )}
        </EmbeddedAppFrame>
      )}
    </div>
  );
}

const SELECTOR = "[data-block=app][data-app]";

/** The app that a block of the HTML names, with a place for it. */
function liveIn(block: HTMLElement): LiveApp {
  const { app, start } = block.dataset;
  const element = placeIn(block, "data-live-app");
  const name = block.querySelector("a")?.textContent ?? "App";
  return { element, appId: app!, startId: start, name };
}

/** The apps in the HTML of a page, which stands before this one. `isWaiting`: see useBlocksInHtml. */
export function LiveAppsInHtml({
  workspaceId,
  accountId,
  isWaiting,
}: {
  workspaceId: string;
  accountId: string;
  isWaiting: boolean;
}) {
  const router = useRouter();
  const mark = useRef<HTMLSpanElement>(null);
  const { blocks, isDue } = useBlocksInHtml(mark, SELECTOR, liveIn, isWaiting);
  const refresh = useCallback(() => {
    // Also one that was hidden so far. Most pages have none.
    const text = mark.current?.parentElement;
    if (isDue && text?.querySelector("[data-block=app]")) router.refresh();
  }, [isDue, router]);
  return (
    <>
      <span ref={mark} hidden />
      <LiveApps
        workspaceId={workspaceId}
        accountId={accountId}
        apps={blocks}
        onChange={refresh}
      />
    </>
  );
}
