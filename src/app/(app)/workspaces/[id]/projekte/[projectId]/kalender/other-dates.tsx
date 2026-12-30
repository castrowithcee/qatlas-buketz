"use client";

import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { SwitchMark } from "@/app/_ui/choice";
import { COLOR_VALUES } from "@/app/_ui/color";
import {
  OTHER_CALENDARS_HIDDEN_COOKIE,
  remember,
} from "@/app/_ui/device-prefs";
import { Notice } from "@/app/_ui/form";
import { Sheet } from "@/app/_ui/sheet";
import type {
  OtherCalendarDate,
  OtherCalendarDates,
  ShownOtherCalendar,
} from "@/lib/calendars/other";
import { addDays } from "@/lib/tasks/calendar-days";
import { longDay } from "./address";

/** How many dates a day of the month shows before it says how many more there are. */
const PER_DAY_DATES = 2;
/** Waits before asking again while something is still being fetched or worked out. */
const RETRY_MS = [2_000, 3_000, 5_000, 8_000, 13_000, 20_000];

type Entry = { date: OtherCalendarDate; calendar: ShownOtherCalendar };

const Context = createContext<{
  byDay: Map<string, Entry[]>;
  timeZone: string;
  /** Null without a calendar that is switched on: there is nothing to switch. */
  shown: boolean | null;
  toggle: () => void;
  notices: string[];
  failed: boolean;
  open: (entries: Entry[]) => void;
} | null>(null);

const isHidden = () =>
  document.cookie.includes(`${OTHER_CALENDARS_HIDDEN_COOKIE}=1`);

const clock = (at: string, timeZone: string) =>
  new Intl.DateTimeFormat("de-DE", {
    hour: "2-digit",
    minute: "2-digit",
    timeZone,
  }).format(new Date(at));

/** The time as far as it falls on this day. */
function timeOn({ startAt, endAt, day, lastDay }: OtherCalendarDate) {
  return (on: string, timeZone: string) => {
    if (!startAt || !endAt) return "ganztägig";
    const from = on === day ? clock(startAt, timeZone) : null;
    const to = on === lastDay ? clock(endAt, timeZone) : null;
    if (from && to) return from === to ? from : `${from} bis ${to}`;
    return from ? `ab ${from}` : to ? `bis ${to}` : "ganztägig";
  };
}

function wholeTime(date: OtherCalendarDate, timeZone: string) {
  const { day, lastDay, startAt, endAt } = date;
  const several = day !== lastDay;
  if (!startAt || !endAt) {
    return `${longDay(day)}${several ? ` bis ${longDay(lastDay)}` : ""}, ganztägig`;
  }
  return several
    ? `${longDay(day)}, ${clock(startAt, timeZone)} bis ${longDay(lastDay)}, ${clock(endAt, timeZone)}`
    : `${longDay(day)}, ${timeOn(date)(day, timeZone)}`;
}

const titleOf = ({ title }: OtherCalendarDate) => title || "Ohne Titel";

/** Whole days first, then by the time they start on this day. */
function byDays(data: OtherCalendarDates, from: string, to: string) {
  const calendars = new Map(data.calendars.map((one) => [one.id, one]));
  const found = new Map<string, Entry[]>();
  for (const date of data.dates) {
    const calendar = calendars.get(date.calendarId);
    if (!calendar) continue;
    const last = date.lastDay < to ? date.lastDay : to;
    for (
      let day = date.day > from ? date.day : from;
      day <= last;
      day = addDays(day, 1)
    ) {
      const list = found.get(day);
      if (list) list.push({ date, calendar });
      else found.set(day, [{ date, calendar }]);
    }
  }
  for (const [day, list] of found) {
    const at = ({ date }: Entry) =>
      date.day === day ? (date.startAt ?? "") : "";
    list.sort((a, b) => at(a).localeCompare(at(b)));
  }
  return found;
}

function noticesOf({ calendars }: OtherCalendarDates, gaveUp: boolean) {
  return [
    ...calendars.flatMap(({ name, state, incomplete }) => [
      ...(state === "failed"
        ? [`${name} konnte noch nicht abgeglichen werden.`]
        : []),
      ...(incomplete ? [`Von ${name} werden nicht alle Termine gezeigt.`] : []),
    ]),
    ...(gaveUp
      ? ["Noch sind nicht alle Termine da. Lade die Seite später neu."]
      : []),
  ];
}

/**
 * The dates of the calendars of others between these days. The browser asks for them once the page is
 * there and keeps them nowhere else.
 */
export function OtherDates({
  from,
  to,
  children,
}: {
  from: string;
  to: string;
  children: ReactNode;
}) {
  const [loaded, setLoaded] = useState<{
    range: string;
    data: OtherCalendarDates | null;
    failed: boolean;
    gaveUp: boolean;
  } | null>(null);
  const [hidden, setHidden] = useState(false);
  const [opened, setOpened] = useState<Entry[] | null>(null);
  const range = `${from} ${to}`;

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let attempt = 0;
    async function load() {
      try {
        const response = await fetch(
          `/api/v1/me/calendar-dates?from=${from}&to=${to}`,
          { signal, cache: "no-store" },
        );
        if (!response.ok) throw new Error(String(response.status));
        const data = (await response.json()) as OtherCalendarDates;
        if (signal.aborted) return;
        const open = data.calendars.some(
          ({ state }) => state === "waiting" || state === "calculating",
        );
        const again = open && attempt < RETRY_MS.length;
        setHidden(isHidden());
        setLoaded({
          range: `${from} ${to}`,
          data,
          failed: false,
          gaveUp: open && !again,
        });
        if (again) timer = setTimeout(load, RETRY_MS[attempt++]);
      } catch {
        if (signal.aborted) return;
        setHidden(isHidden());
        setLoaded((before) => ({
          range: `${from} ${to}`,
          data: before?.data ?? null,
          failed: true,
          gaveUp: false,
        }));
      }
    }
    void load();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [from, to]);

  const data = loaded?.data ?? null;
  const byDay = useMemo(
    () =>
      data && !hidden ? byDays(data, from, to) : new Map<string, Entry[]>(),
    [data, hidden, from, to],
  );
  const current = loaded?.range === range ? loaded : null;
  const timeZone = data?.timeZone ?? "UTC";

  return (
    <Context
      value={{
        byDay,
        timeZone,
        shown: data?.calendars.length ? !hidden : null,
        toggle: () => {
          remember(OTHER_CALENDARS_HIDDEN_COOKIE, hidden ? "0" : "1");
          setHidden(!hidden);
        },
        notices:
          current?.data && !hidden
            ? noticesOf(current.data, current.gaveUp)
            : [],
        failed: !hidden && (current?.failed ?? false),
        open: setOpened,
      }}
    >
      {children}
      {opened && (
        <Sheet
          title={opened.length === 1 ? titleOf(opened[0]!.date) : "Termine"}
          onClose={() => setOpened(null)}
          footer={null}
        >
          <ul className="divide-rule flex flex-col divide-y text-sm">
            {opened.map((entry) => (
              <Details
                key={`${entry.calendar.id} ${entry.date.key}`}
                entry={entry}
                timeZone={timeZone}
                alone={opened.length === 1}
              />
            ))}
          </ul>
        </Sheet>
      )}
    </Context>
  );
}

function Details({
  entry: { date, calendar },
  timeZone,
  alone,
}: {
  entry: Entry;
  timeZone: string;
  /** Then the title of the sheet names it. */
  alone: boolean;
}) {
  return (
    <li className="flex flex-col gap-1 py-2 wrap-anywhere first:pt-0">
      {!alone && <p className="font-semibold">{titleOf(date)}</p>}
      <p>{wholeTime(date, timeZone)}</p>
      {date.location && <p>Ort: {date.location}</p>}
      <p className="text-muted">Kalender: {calendar.name}</p>
      {date.url?.startsWith("https://") && (
        <a
          href={date.url}
          target="_blank"
          rel="noopener noreferrer"
          className="text-accent break-all underline"
        >
          {date.url}
        </a>
      )}
    </li>
  );
}

const stripes = ({ color }: ShownOtherCalendar) =>
  ({ "--cal": COLOR_VALUES[color] }) as CSSProperties;

function OtherDate({ entry, day }: { entry: Entry; day: string }) {
  const { timeZone, open } = useContext(Context)!;
  const { date, calendar } = entry;
  const time = timeOn(date)(day, timeZone);
  return (
    <button
      type="button"
      aria-haspopup="dialog"
      aria-label={`${titleOf(date)}, ${time}, Kalender ${calendar.name}`}
      onClick={() => open([entry])}
      style={stripes(calendar)}
      className="extk text-fg pointer-coarse:min-h-target min-h-[1.375rem] max-w-full min-w-0 shrink-0 cursor-pointer truncate rounded-[0.375rem] px-1.5 text-left text-xs"
    >
      {date.startAt && date.day === day && `${clock(date.startAt, timeZone)} `}
      {titleOf(date)}
    </button>
  );
}

/** In a day of the month, below its tasks, which it never crowds out. */
export function OtherDayEntries({ day }: { day: string }) {
  const context = useContext(Context);
  const entries = context?.byDay.get(day);
  if (!entries) return null;
  const rest = entries.length - PER_DAY_DATES;
  const further = rest === 1 ? "1 weiterer Termin" : `${rest} weitere Termine`;
  return (
    <>
      {entries.slice(0, PER_DAY_DATES).map((entry) => (
        <OtherDate
          key={`${entry.calendar.id} ${entry.date.key}`}
          entry={entry}
          day={day}
        />
      ))}
      {rest > 0 && (
        <button
          type="button"
          aria-haspopup="dialog"
          aria-label={`${further} am ${longDay(day)}`}
          onClick={() => context!.open(entries)}
          className="text-muted hover:bg-hover rounded-control pointer-coarse:min-h-target min-h-5 min-w-0 self-start px-1.5 text-xs"
        >
          {further}
        </button>
      )}
    </>
  );
}

/** The sign below a day on a phone: square and striped, unlike those of the tasks. */
export function OtherDaySign({ day }: { day: string }) {
  const first = useContext(Context)?.byDay.get(day)?.[0];
  if (!first) return null;
  return (
    <i
      aria-hidden="true"
      data-other-sign
      style={stripes(first.calendar)}
      className="extk size-[0.375rem]"
    />
  );
}

export function useOtherCount(day: string) {
  return useContext(Context)?.byDay.get(day)?.length ?? 0;
}

/** Below the month on a phone, after the tasks of the chosen day. */
export function OtherDayList({ day }: { day: string }) {
  const entries = useContext(Context)?.byDay.get(day);
  if (!entries) return null;
  return (
    <ul aria-label="Andere Kalender" className="mt-1 flex flex-col gap-1">
      {entries.map((entry) => (
        <li
          key={`${entry.calendar.id} ${entry.date.key}`}
          className="flex flex-col"
        >
          <OtherDate entry={entry} day={day} />
        </li>
      ))}
    </ul>
  );
}

export function OtherDatesSwitch() {
  const context = useContext(Context);
  if (!context || context.shown === null) return null;
  return (
    <button
      type="button"
      role="switch"
      aria-checked={context.shown}
      onClick={context.toggle}
      className="rounded-control pointer-coarse:min-h-target flex min-h-9 cursor-pointer items-center gap-2 text-[0.8125rem] md:ml-auto"
    >
      <SwitchMark on={context.shown} />
      Andere Kalender
    </button>
  );
}

export function OtherDatesNotice() {
  const context = useContext(Context);
  if (!context) return null;
  return (
    <>
      {context.failed && (
        <Notice tone="error">
          Andere Kalender konnten nicht geladen werden.
        </Notice>
      )}
      {context.notices.map((text) => (
        <p key={text} role="status" className="text-muted text-sm">
          {text}
        </p>
      ))}
    </>
  );
}
