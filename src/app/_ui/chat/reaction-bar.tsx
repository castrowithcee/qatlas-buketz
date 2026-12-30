"use client";

import {
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent,
} from "react";
import { placeBox } from "../place-box";
import { axisOf, takeTouch } from "../touch";
import type { ChatMessage, ChatParticipant } from "./api";
import { participantName } from "./who";

type Reaction = ChatMessage["reactions"][number];

const HOVER_MS = 300;
/** Long enough to move the pointer onto what it has opened. */
const LEAVE_MS = 150;
const HOLD_MS = 400;

/** The reactions to a message, each a button that says who reacted. */
export function ReactionBar({
  reactions,
  canReact,
  onReact,
  loadPeople,
}: {
  reactions: Reaction[];
  /** Otherwise they can only be read. */
  canReact: boolean;
  onReact: (emoji: string, reacted: boolean) => void;
  loadPeople: (emoji: string) => Promise<ChatParticipant[]>;
}) {
  return (
    <div className="mt-1 flex flex-wrap gap-1">
      {reactions.map((reaction) => (
        <ReactionButton
          key={reaction.emoji}
          reaction={reaction}
          canReact={canReact}
          onReact={onReact}
          loadPeople={loadPeople}
        />
      ))}
    </div>
  );
}

function ReactionButton({
  reaction: { emoji, count, reacted, people },
  canReact,
  onReact,
  loadPeople,
}: {
  reaction: Reaction;
  canReact: boolean;
  onReact: (emoji: string, reacted: boolean) => void;
  loadPeople: (emoji: string) => Promise<ChatParticipant[]>;
}) {
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const tip = useRef<HTMLSpanElement>(null);
  /** What has opened the names, null while they are closed. */
  const [by, setBy] = useState<"pointer" | "focus" | "hold" | null>(null);
  const [all, setAll] = useState<{
    of: string;
    people: ChatParticipant[];
  } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const from = useRef({ x: 0, y: 0 });
  /** A finger has rested on it, so that lifting it is no press. */
  const isHeld = useRef(false);

  const isOpen = by !== null;
  const version = `${count} ${reacted}`;
  const isShort = count > people.length;
  const load = useEffectEvent(() => loadPeople(emoji));
  useEffect(() => {
    if (!isOpen || !isShort) return;
    let isGone = false;
    load().then(
      (people) => isGone || setAll({ of: version, people }),
      // The first ones and the number of the others stay.
      () => {},
    );
    return () => void (isGone = true);
  }, [isOpen, isShort, version]);

  const shown = isShort && all?.of === version ? all.people : people;
  const rest = count - shown.length;
  const names = `${shown.map(participantName).join(", ")}${rest > 0 ? ` und ${rest} weitere` : ""}`;

  const place = () => {
    if (!tip.current) return;
    placeBox(tip.current, button.current!.getBoundingClientRect(), "above");
  };
  useLayoutEffect(() => {
    if (!isOpen) return;
    tip.current!.showPopover();
    place();
  }, [isOpen, names]);
  useEffect(() => {
    if (!isOpen) return;
    const away = (event: Event) => {
      if (!button.current!.contains(event.target as Node)) setBy(null);
    };
    window.addEventListener("pointerdown", away, true);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("pointerdown", away, true);
      window.removeEventListener("scroll", place, true);
    };
  }, [isOpen]);
  useEffect(() => () => clearTimeout(timer.current), []);

  const later = (ms: number, then: () => void) => {
    clearTimeout(timer.current);
    timer.current = setTimeout(then, ms);
  };
  function onPointerDown(event: PointerEvent) {
    isHeld.current = false;
    clearTimeout(timer.current);
    if (event.pointerType !== "touch") return;
    from.current = { x: event.clientX, y: event.clientY };
    later(HOLD_MS, () => {
      isHeld.current = takeTouch();
      if (isHeld.current) setBy("hold");
    });
  }

  return (
    <span
      className="flex"
      onPointerEnter={({ pointerType }) => {
        if (pointerType !== "touch") later(HOVER_MS, () => setBy("pointer"));
      }}
      onPointerLeave={({ pointerType }) => {
        if (pointerType !== "touch") later(LEAVE_MS, () => setBy(null));
      }}
    >
      <button
        ref={button}
        type="button"
        data-reaction={emoji}
        aria-pressed={reacted}
        aria-disabled={!canReact || undefined}
        aria-describedby={id}
        className="border-line bg-surface aria-pressed:border-accent aria-pressed:bg-accent-soft not-aria-disabled:hover:border-control pointer-coarse:min-h-target pointer-coarse:min-w-target inline-flex h-7 min-w-10 items-center justify-center gap-1 rounded-full border px-2 text-sm tabular-nums select-none [-webkit-touch-callout:none] aria-disabled:cursor-default pointer-coarse:h-auto"
        onPointerDown={onPointerDown}
        onPointerMove={({ pointerType, clientX, clientY }) => {
          // The pointer of a mouse moves while it waits for the names.
          if (pointerType !== "touch") return;
          const { x, y } = from.current;
          if (!isHeld.current && axisOf(clientX - x, clientY - y)) {
            clearTimeout(timer.current);
          }
        }}
        onPointerUp={({ pointerType }) => {
          if (pointerType === "touch") clearTimeout(timer.current);
        }}
        onPointerCancel={() => clearTimeout(timer.current)}
        onContextMenu={(event) => event.preventDefault()}
        onFocus={({ target }) => {
          if (target.matches(":focus-visible")) setBy("focus");
        }}
        onBlur={() => setBy(null)}
        onKeyDown={(event) => {
          isHeld.current = false;
          if (event.key !== "Escape" || !isOpen) return;
          // A thread around it would close as well.
          event.preventDefault();
          event.stopPropagation();
          setBy(null);
        }}
        onClick={() => {
          if (isHeld.current) {
            isHeld.current = false;
          } else if (canReact) onReact(emoji, !reacted);
        }}
      >
        <span>{emoji}</span>
        <span>{count}</span>
      </button>
      <span id={id} hidden>
        {`Reagiert: ${names}`}
      </span>
      {isOpen && (
        <span
          ref={tip}
          popover="manual"
          aria-hidden="true"
          data-reaction-people
          className="border-line bg-surface text-fg rounded-box fixed inset-auto m-0 max-w-[min(18rem,calc(100vw-1rem))] overflow-y-auto border px-2.5 py-1.5 text-sm wrap-anywhere shadow-lg"
        >
          {`${emoji} ${names}`}
        </span>
      )}
    </span>
  );
}
