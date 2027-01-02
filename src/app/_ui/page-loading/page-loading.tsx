"use client";

import {
  startTransition,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useTranslations } from "next-intl";
import { createPortal } from "react-dom";
import { PLACE_CONTENT } from "../app-page";
import { CONTENT_ID } from "../content-id";
import type { NavWorkspace } from "../nav-entries";
import { setPathAhead } from "./ahead";
import { choose, type Choice } from "./choose";
import { onNavigation } from "./navigation";
import { shapeOf } from "./shapes";
import { OUT_OF_REACH } from "./bones";
import { allSpots, LoadingSpot } from "./spot";

/** What arrives before is shown at once. Together with drawing the form it has to stay well below 100 ms. */
const WAIT_MS = 20;

const TASK = /\/projekte\/[^/]+\/aufgaben\/[^/]+$/;

/**
 * Shows the form of the next page as soon as the router leaves for it, until the router shows the page itself. Once
 * in the frame of the app, before all of its content.
 *
 * `settled` is set within the transition of the router, so both appear together, whatever the navigation ends with:
 * the page, another one after a redirect, an error, or the page that was shown anyway. When it is given up for
 * another navigation, it settles with that one. The old page stays mounted all the time.
 */
export function PageLoading({
  pathname,
  workspaces,
}: {
  pathname: string;
  workspaces: readonly NavWorkspace[];
}) {
  const t = useTranslations("frame.loading");
  const turns = useRef(0);
  const [settled, setSettled] = useState(0);
  const [started, setStarted] = useState<{
    turn: number;
    choice: Choice | null;
  } | null>(null);

  /** The page that a task lies over, whose address is that of the task then. */
  const below = useRef(pathname);
  useEffect(() => {
    if (!TASK.test(pathname)) below.current = pathname;
  }, [pathname]);

  const show = useEffectEvent((href: string, turn: number) => {
    const target = new URL(href, window.location.href);
    const isTaskOver = document.querySelector("dialog[data-open-as]") !== null;
    const choice =
      turn > settled && target.origin === window.location.origin
        ? choose(
            target,
            isTaskOver ? below.current : pathname,
            allSpots(),
            document.querySelector("[data-single-page]") !== null,
          )
        : null;
    // As a transition it waits for a page that is there and only being drawn, but not for an answer.
    startTransition(() => setStarted({ turn, choice }));
  });
  useEffect(() => {
    let waiting: ReturnType<typeof setTimeout> | undefined;
    const stop = onNavigation((href) => {
      const turn = ++turns.current;
      setSettled(turn);
      clearTimeout(waiting);
      waiting = setTimeout(() => show(href, turn), WAIT_MS);
    });
    return () => {
      stop();
      clearTimeout(waiting);
    };
  }, []);

  const shown = started && started.turn > settled ? started.choice : null;

  /** Hiding the old page takes the focus. When that page is what is shown in the end, it gets it back. */
  const focused = useRef<Element | null>(null);
  useLayoutEffect(() => {
    if (shown) {
      focused.current ??= document.activeElement;
      return;
    }
    const before = focused.current;
    focused.current = null;
    if (
      before instanceof HTMLElement &&
      before.isConnected &&
      document.activeElement === document.body
    ) {
      before.focus({ preventScroll: true });
    }
  }, [shown]);

  return (
    <>
      <p aria-live="polite" className="sr-only">
        {shown && t("page")}
      </p>
      <LoadingSpot level="page" />
      {shown &&
        createPortal(
          <Form
            key={`${shown.pathname} ${shown.presentation}`}
            choice={shown}
            workspaces={workspaces}
          />,
          shown.spot.element,
        )}
    </>
  );
}

function Form({
  choice: { spot, pathname, presentation, params },
  workspaces,
}: {
  choice: Choice;
  workspaces: readonly NavWorkspace[];
}) {
  const box = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    setPathAhead(pathname);
    return () => setPathAhead(null);
  }, [pathname]);

  useLayoutEffect(() => {
    const form = box.current!;
    const element = form.parentElement!;
    const gap = parseFloat(getComputedStyle(element.parentElement!).rowGap);
    // The old page keeps its place and its height, and with them the position in the history.
    element.style.marginBottom = gap ? `${-gap}px` : "";
    const content = document.getElementById(CONTENT_ID);
    if (content) {
      const end = Math.min(
        content.getBoundingClientRect().bottom,
        window.innerHeight,
      );
      const room = parseFloat(getComputedStyle(content).paddingBottom) || 0;
      const { top } = element.getBoundingClientRect();
      form.style.height = `${Math.max(0, end - room - top)}px`;
    }
    return () => {
      element.style.marginBottom = "";
    };
  }, []);

  const { Frame, Bar, Content, isUsable } = shapeOf(pathname)!;
  const content = (
    <Content
      presentation={presentation}
      pathname={pathname}
      params={params}
      workspaces={workspaces}
      level={spot.level}
    />
  );
  const withBar = (
    <>
      {Bar && <Bar />}
      {content}
    </>
  );
  return (
    <div
      ref={box}
      {...(!isUsable && OUT_OF_REACH)}
      className="flex flex-col overflow-y-clip"
    >
      {spot.level === "part" ? (
        content
      ) : spot.level === "place" ? (
        <div className={`${PLACE_CONTENT} flex-1`}>{withBar}</div>
      ) : (
        <Frame pathname={pathname} workspaces={workspaces}>
          {withBar}
        </Frame>
      )}
    </div>
  );
}
