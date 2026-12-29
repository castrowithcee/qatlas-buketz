"use client";

import {
  useEffect,
  useEffectEvent,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import { flushSync } from "react-dom";
import { Button } from "./button";
import type { Unread } from "./carrier";
import { controlClass } from "./control-class";
import { placeByRoom } from "./place-box";
import { PopoverBox, type Anchor } from "./popover-box";
import { localToday, readDay, readMoment, typedDate } from "./read-date";
import { PHONE } from "./touch";
import { loadedOnce } from "./use-loaded";

const useCalendar = loadedOnce(() => import("./date-calendar"));

/** What a date has to keep to. The bounds are written like its value. */
export type DateRules = {
  /** With a time: YYYY-MM-DDTHH:MM in place of YYYY-MM-DD. */
  withTime?: boolean;
  /** It is about something that was: a day without a year is the last one like it, not the next. */
  isPast?: boolean;
  required?: boolean;
  min?: string;
  max?: string;
};

/** Null while the value keeps to the bounds. */
export const outOfBounds = (value: string, { min, max }: DateRules) =>
  min && value < min
    ? `Frühestens ${typedDate(min)} ist möglich.`
    : max && value > max
      ? `Spätestens ${typedDate(max)} ist möglich.`
      : null;

const dayOf = (value: string | undefined) => value?.slice(0, 10) || undefined;

/**
 * A calendar with a field to type into. What is typed counts with Enter and once the focus leaves; Escape drops it.
 */
export function DatePopover({
  id,
  label,
  value,
  typed,
  period = {},
  rules,
  anchor,
  onPut,
  onClose,
}: {
  id: string;
  label: string;
  value: string;
  /** What the field starts with in place of the value. */
  typed: string;
  /** The other end of a period that the date belongs to. */
  period?: { from?: string; to?: string };
  rules: DateRules;
  anchor: () => Anchor;
  /** With what cannot be read the value is empty. */
  onPut: (value: string, refused?: Unread) => void;
  /** `isLeft`: the focus is on its way to something else. Otherwise see `PopoverBox`. */
  onClose: (isLeft?: boolean) => void;
}) {
  const { withTime = false, isPast, required } = rules;
  const { state, part: loaded } = useCalendar();
  const box = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [today] = useState(() => localToday());
  const [text, setText] = useState(typed || typedDate(value));
  const [problem, setProblem] = useState<string | null>(null);
  const problemId = useId();
  /** How many days were picked that still get a time. */
  const [picks, setPicks] = useState(0);
  /** Typed and not put yet. */
  const isPending = useRef(typed !== "");
  const wantsGrid = useRef(false);

  function read(text: string): { value: string; problem?: string } {
    if (text.trim() === "") return { value: "" };
    const found = (withTime ? readMoment : readDay)(text, today, isPast);
    if (!found) {
      return {
        value: "",
        problem: `Das ist kein Datum. Schreibe zum Beispiel ${withTime ? "24.2. 17:30 oder morgen 9:00" : "24.2., morgen oder +7"}.`,
      };
    }
    const problem = outOfBounds(found, rules);
    return problem ? { value: "", problem } : { value: found };
  }
  const shown = read(text).value;

  function settle() {
    if (!isPending.current) return;
    isPending.current = false;
    const text = input.current!.value;
    const { value, problem } = read(text);
    onPut(value, problem ? { text, problem } : undefined);
  }
  function choose(value: string) {
    isPending.current = false;
    // First, so that what follows from the choice finds the focus where it was before.
    onClose();
    onPut(value);
  }
  function pick(day: string) {
    if (!withTime) return choose(day);
    const moment = `${day}T${shown.split("T")[1] ?? "00:00"}`;
    isPending.current = false;
    setText(typedDate(moment));
    setProblem(null);
    setPicks((count) => count + 1);
    onPut(moment);
  }
  // What is left to enter is the time. Afterwards, because the calendar gives the focus to the day.
  useEffect(() => {
    if (picks === 0) return;
    const { length } = input.current!.value;
    input.current!.focus();
    input.current!.setSelectionRange(length - 5, length);
  }, [picks]);

  // Before React gets the events, so that what is around it, such as a form that saves when it is left, knows the value.
  const leave = () => isPending.current && flushSync(settle);
  const onFocusOut = useEffectEvent(({ target, relatedTarget }: FocusEvent) => {
    // Taken away with the focus in it.
    if (!box.current) return;
    const isWithin = (one: EventTarget | null) =>
      box.current!.contains(one as Node | null);
    // Still there after the event: only the window lost the focus.
    if (isWithin(relatedTarget) || isWithin(document.activeElement)) return;
    // A day that was replaced while the calendar turned a page leads nowhere, and is not left.
    if (target === input.current || relatedTarget) leave();
    if (relatedTarget) onClose(true);
  });
  const onPress = useEffectEvent(({ target }: PointerEvent) => {
    if (!box.current?.contains(target as Node)) leave();
  });
  useEffect(() => {
    const element = box.current!;
    const listener = (event: FocusEvent) => onFocusOut(event);
    const press = (event: PointerEvent) => onPress(event);
    element.addEventListener("focusout", listener);
    window.addEventListener("pointerdown", press, true);
    return () => {
      element.removeEventListener("focusout", listener);
      window.removeEventListener("pointerdown", press, true);
    };
  }, []);

  const toGrid = () =>
    box
      .current!.querySelector<HTMLElement>('[role="grid"] [tabindex="0"]')
      ?.focus();
  useEffect(() => {
    if (state === "ready" && wantsGrid.current) toGrid();
  }, [state]);

  function onKeyDownCapture(event: KeyboardEvent) {
    const { key } = event;
    if (event.nativeEvent.isComposing) return;
    const isText = event.target === input.current;
    if (key === "Escape") {
      isPending.current = false;
      onClose();
    } else if (isText && key === "Enter") {
      const { value, problem } = read(text);
      if (problem) setProblem(problem);
      else if (isPending.current) choose(value);
      else onClose();
    } else if (isText && key === "ArrowDown") {
      wantsGrid.current = true;
      toGrid();
    } else return;
    event.preventDefault();
    // Something around it, such as a sheet, would close as well.
    event.stopPropagation();
  }

  const hasToday = !outOfBounds(today, {
    min: dayOf(rules.min),
    max: dayOf(rules.max),
  });
  const kind = withTime ? "Datum und Uhrzeit" : "Datum";
  return (
    <PopoverBox
      box={box}
      id={id}
      role="dialog"
      label={label}
      state={state}
      anchor={anchor}
      arrange={(element, beside) => {
        element.style.maxHeight = "";
        const { offsetWidth: width, offsetHeight: height, style } = element;
        style.maxHeight = `${placeByRoom(element, beside, { width, height })}px`;
      }}
      focus={(element) => {
        if (element.contains(document.activeElement)) return;
        // It would bring up the keyboard of a touch screen over the calendar.
        const isTouch = window.matchMedia(
          `${PHONE}, (pointer: coarse)`,
        ).matches;
        const start = isTouch && !typed ? element : input.current!;
        start.focus({ preventScroll: true });
        if (start !== input.current) return;
        const { length } = input.current.value;
        input.current.setSelectionRange(typed ? length : 0, length);
      }}
      onKeyDownCapture={onKeyDownCapture}
      onClose={() => {
        settle();
        onClose();
      }}
      className="overflow-y-auto md:w-[18.5rem] md:max-w-[calc(100vw-1rem)] md:pointer-coarse:w-[21rem]"
    >
      <input
        ref={input}
        type="text"
        aria-label={`${kind} eintippen`}
        aria-invalid={problem !== null || undefined}
        aria-describedby={problem ? problemId : undefined}
        placeholder={withTime ? "24.2. 17:30" : "24.2., morgen oder +7"}
        autoComplete="off"
        value={text}
        onChange={(event) => {
          isPending.current = true;
          setProblem(null);
          setText(event.target.value);
        }}
        className={`${controlClass} mb-2 shrink-0`}
      />
      {problem && (
        <p
          id={problemId}
          role="alert"
          className="text-negative -mt-1 mb-2 px-1 text-[0.8125rem]"
        >
          {problem}
        </p>
      )}
      {loaded ? (
        <loaded.DateCalendar
          label={label}
          value={dayOf(shown) ?? ""}
          start={dayOf(period.from) ?? dayOf(period.to) ?? today}
          from={dayOf(period.from)}
          to={dayOf(period.to)}
          min={dayOf(rules.min)}
          max={dayOf(rules.max)}
          onPick={pick}
        />
      ) : (
        <p
          role={state === "failed" ? "alert" : "status"}
          // As high as six weeks, so that nothing moves.
          className="text-muted flex min-h-[17.25rem] items-center justify-center px-2 text-center text-sm"
        >
          {state === "failed"
            ? "Der Kalender wurde nicht geladen. Tippe das Datum ein oder öffne ihn erneut."
            : "Wird geladen…"}
        </p>
      )}
      <div className="border-rule mt-1.5 flex shrink-0 gap-1 border-t pt-1.5">
        <Button look="quiet" disabled={!hasToday} onClick={() => pick(today)}>
          Heute
        </Button>
        {!required && (
          <Button look="quiet" onClick={() => choose("")}>
            Leeren
          </Button>
        )}
        {withTime && (
          <Button
            look="primary"
            className="ml-auto"
            onClick={() => {
              const { value, problem } = read(text);
              if (problem) setProblem(problem);
              else choose(value);
            }}
          >
            Fertig
          </Button>
        )}
      </div>
    </PopoverBox>
  );
}
