"use client";

import { useRouter } from "next/navigation";
import {
  startTransition,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { createPortal } from "react-dom";
import { PLACE_CONTENT } from "../app-page";
import { pathnameOf } from "../app-return";
import { CONTENT_ID } from "../content-id";
import type { NavWorkspace } from "../nav-entries";
import { setPathAhead } from "./ahead";
import { choose, type Choice } from "./choose";
import { KeptPageView } from "./kept-page-view";
import {
  findPage,
  keepPage,
  keptPages,
  onKeptPages,
  pageAddress,
  useForgetPages,
  type KeptPage,
} from "./kept-pages";
import { onNavigation } from "./navigation";
import { useScrollBack } from "./scroll-back";
import { shapeOf } from "./shapes";
import { OUT_OF_REACH } from "./bones";
import { allSpots, LoadingSpot, type Spot } from "./spot";

/** What arrives before is shown at once. Together with drawing the form it has to stay well below 100 ms. */
const WAIT_MS = 20;

const TASK = /\/projekte\/[^/]+\/aufgaben\/[^/]+$/;

/**
 * Shows the form of the next page as soon as the router leaves for it, or how it was left if this tab had it before,
 * until the router shows the page itself. Once in the frame of the app, before all of its content.
 *
 * `settled` is set within the transition of the router, so both appear together, whatever the navigation ends with:
 * the page, another one after a redirect, an error, or the page that was shown anyway. When it is given up for
 * another navigation, it settles with that one. The old page stays mounted all the time.
 */
export function PageLoading({
  address,
  accountId,
  workspaceId,
  workspaces,
}: {
  /** Path and query of the shown page. */
  address: string;
  accountId: string;
  /** The one whose changes the frame follows. */
  workspaceId: string | undefined;
  workspaces: readonly NavWorkspace[];
}) {
  const router = useRouter();
  const pathname = pathnameOf(address);
  const turns = useRef(0);
  const [settled, setSettled] = useState(0);
  const [started, setStarted] = useState<{
    turn: number;
    choice: Choice | null;
    earlier: (Visit & { spot: Spot }) | null;
  } | null>(null);
  useForgetPages(accountId, workspaceId);
  const kept = useSyncExternalStore(onKeptPages, keptPages, () => NONE);

  /** The page that a task lies over, whose address is that of the task then. */
  const below = useRef(address);
  useEffect(() => {
    if (!TASK.test(pathname)) below.current = address;
  }, [pathname, address]);
  const shownAddress = () =>
    document.querySelector("dialog[data-open-as]") ? below.current : address;

  const scroll = useScrollBack(turns, settled);
  /** By the last navigation. */
  const askedFor = useRef<string | null>(null);
  /** A task chosen in the copy of its view. Only from the view itself does the router open it over that. */
  const chosen = useRef<{ turn: number; href: string } | null>(null);

  const leave = useEffectEvent((href: string, isInHistory: boolean) => {
    const from = shownAddress();
    // Otherwise the page was left already, and another click follows.
    if (turns.current === settled) {
      scroll.leave(from);
      keepPage(from, askedFor.current);
    }
    const { pathname, searchParams } = new URL(href, window.location.href);
    const to = pageAddress(pathname, searchParams);
    askedFor.current = to;
    scroll.goTo(isInHistory && to !== from ? to : null);
  });
  const show = useEffectEvent((href: string, turn: number) => {
    const target = new URL(href, window.location.href);
    const choice =
      turn > settled && target.origin === window.location.origin
        ? choose(
            target,
            pathnameOf(shownAddress()),
            allSpots(),
            document.querySelector("[data-single-page]") !== null,
          )
        : null;
    const page =
      choice && findPage(pageAddress(choice.pathname, choice.params));
    const spot = page && allSpots().find(({ level }) => level === "page");
    const earlier = spot ? { page, top: scroll.aim() ?? 0, spot } : null;
    // As a transition it waits for a page that is there and only being drawn, but not for an answer.
    startTransition(() => setStarted({ turn, choice, earlier }));
  });
  useEffect(() => {
    let waiting: ReturnType<typeof setTimeout> | undefined;
    const stop = onNavigation(({ href, isInHistory }) => {
      leave(href, isInHistory);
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
  useEffect(() => {
    if (turns.current !== settled) return;
    const task = chosen.current;
    chosen.current = null;
    if (task?.turn === settled) router.push(task.href, { scroll: false });
  }, [settled, router]);

  const isPending = started !== null && started.turn > settled;
  const shown = isPending ? started.choice : null;
  const earlier =
    isPending && started.earlier && kept.includes(started.earlier.page)
      ? started.earlier
      : null;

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
        {shown && "Seite wird geladen"}
      </p>
      <LoadingSpot level="page" />
      {shown &&
        createPortal(
          <Form
            key={`${shown.pathname} ${shown.presentation} ${!!earlier}`}
            choice={shown}
            workspaces={workspaces}
            earlier={earlier}
            onLink={(href) => {
              if (TASK.test(pathnameOf(href))) {
                chosen.current = { turn: started!.turn, href };
              } else router.push(href);
            }}
          />,
          (earlier ?? shown).spot.element,
        )}
    </>
  );
}

const NONE: readonly KeptPage[] = [];
/** A page as it was left, and how far down it is shown. */
type Visit = { page: KeptPage; top: number };

function Form({
  choice: { spot, pathname, presentation, params },
  workspaces,
  earlier,
  onLink,
}: {
  choice: Choice;
  workspaces: readonly NavWorkspace[];
  earlier: Visit | null;
  /** A link in the copy of an earlier visit was clicked. */
  onLink: (href: string) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const top = earlier?.top ?? 0;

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
    form.scrollTop = top;
    return () => {
      element.style.marginBottom = "";
    };
  }, [top]);

  if (earlier) {
    return <KeptPageView ref={box} {...earlier} onLink={onLink} />;
  }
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
