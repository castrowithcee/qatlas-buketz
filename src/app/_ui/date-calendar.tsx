"use client";

import { parseDate, type CalendarDate } from "@internationalized/date";
import { useState } from "react";
import {
  Button,
  Calendar,
  CalendarCell,
  CalendarGrid,
  CalendarGridBody,
  CalendarGridHeader,
  CalendarHeaderCell,
  CalendarHeading,
  I18nProvider,
} from "react-aria-components";
import { formatTag } from "@/i18n/formats";
import { SOURCE_LOCALE } from "@/i18n/locales";
import { buttonClass } from "./button";
import { Icon } from "./icons";

/**
 * One month with its days, all of them YYYY-MM-DD and "" for none. Only `DatePopover` uses it, which loads it when it
 * opens, because React Aria comes with it. The language also decides what day a week begins with.
 */
export function DateCalendar({
  label,
  value,
  start,
  from,
  to,
  min,
  max,
  onPick,
}: {
  label: string;
  value: string;
  /** Without a value the calendar opens here. */
  start: string;
  /** A period that is marked, with `value` as the end that is missing. */
  from?: string;
  to?: string;
  min?: string;
  max?: string;
  onPick: (day: string) => void;
}) {
  const [focused, setFocused] = useState<{ value: string; at: CalendarDate }>(
    () => ({ value, at: parseDate(value || start) }),
  );
  // What was typed is brought into view.
  if (focused.value !== value) {
    setFocused({ value, at: value ? parseDate(value) : focused.at });
  }
  const begin = from ?? value;
  const end = to ?? value;
  const isWithin = (day: string) =>
    begin !== "" && end !== "" && begin <= day && day <= end;
  return (
    <I18nProvider locale={formatTag(SOURCE_LOCALE)}>
      <Calendar
        aria-label={label}
        value={value ? parseDate(value) : null}
        focusedValue={focused.at}
        onFocusChange={(at) => setFocused({ value, at })}
        minValue={min ? parseDate(min) : undefined}
        maxValue={max ? parseDate(max) : undefined}
        onChange={(day) => onPick(day.toString())}
      >
        <header className="flex items-center gap-0.5 pb-1 pl-1.5">
          <CalendarHeading className="min-w-0 flex-1 text-sm font-semibold" />
          <Button
            slot="previous"
            aria-label="Voriger Monat"
            className={buttonClass("quiet", "square")}
          >
            <Icon name="chevron" className="size-3 rotate-90" />
          </Button>
          <Button
            slot="next"
            aria-label="Nächster Monat"
            className={buttonClass("quiet", "square")}
          >
            <Icon name="chevron" className="size-3 -rotate-90" />
          </Button>
        </header>
        <CalendarGrid
          weekdayStyle="short"
          className="w-full table-fixed border-separate border-spacing-x-0 border-spacing-y-px"
        >
          <CalendarGridHeader>
            {(day) => (
              <CalendarHeaderCell className="text-faint text-xs leading-6 font-normal">
                {day}
              </CalendarHeaderCell>
            )}
          </CalendarGridHeader>
          <CalendarGridBody>
            {(date) => (
              <CalendarCell
                date={date}
                className={({
                  isSelected,
                  isToday,
                  isDisabled,
                  isOutsideMonth,
                }) => {
                  const isChosen = isSelected && !isOutsideMonth;
                  return [
                    "flex min-h-[2.125rem] items-center justify-center text-sm tabular-nums -outline-offset-2 max-md:min-h-[2.875rem] max-md:text-base pointer-coarse:min-h-11",
                    isChosen
                      ? "bg-accent text-accent-fg rounded-control font-semibold"
                      : isWithin(date.toString())
                        ? "bg-accent-soft"
                        : "rounded-control",
                    isDisabled ? "text-faint" : "cursor-pointer",
                    isDisabled && !isOutsideMonth && "opacity-60",
                    !isDisabled && !isChosen && "hover:bg-hover",
                    !isDisabled &&
                      !isChosen &&
                      isToday &&
                      "text-accent font-bold",
                  ]
                    .filter(Boolean)
                    .join(" ");
                }}
              />
            )}
          </CalendarGridBody>
        </CalendarGrid>
      </Calendar>
    </I18nProvider>
  );
}
