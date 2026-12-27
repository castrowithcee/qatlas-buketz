"use client";

import { useId, useState, type ReactNode } from "react";
import { toLocalTime } from "@/lib/tasks/local-time";
import { Avatar } from "../actor";
import { Button } from "../button";
import { controlClass } from "../choice";
import { EmptyState } from "../empty-state";
import { Field } from "../form";
import { Icon, type IconName } from "../icons";
import { Menu, type MenuItem } from "../menu";
import { OlderButton } from "../older-button";
import { useSearchAddress } from "../search/use-search-address";
import { Sheet } from "../sheet";
import { useOlder } from "../use-older";
import { isFiltered, logQuery, PERIODS, type LogState } from "./address";

export type LogFilter = {
  /** Also the name of its parameter in the address. */
  id: string;
  name: string;
  icon: IconName;
  options: { id: string; name: string; sign?: ReactNode }[];
};

export type LogDetail = { label: string } & (
  { value: ReactNode } | { before: string; after: string }
);

export type LogRow = {
  id: string;
  /** The instant, in ISO. */
  at: string;
  /** When it ended, if it went on for a while. */
  until?: string;
  /** "system" is the app itself. The id keeps the colour of a person. */
  avatar: { kind: "person" | "agent" | "system"; name: string; id?: string };
  /** Who acted, and the rest of the sentence. */
  who: string;
  what: string;
  /** After the sentence, such as a mark. */
  badge?: ReactNode;
  /** One per entry of `columns`. */
  cells?: ReactNode[];
  /** Shown below the time once the row is open. */
  details: LogDetail[];
  /** Below the details. */
  actions?: ReactNode;
};

export type LogPage<R extends LogRow = LogRow> = {
  items: R[];
  next: string | null;
};

export type LogTexts = {
  search: string;
  /** What is counted: one and several of them. */
  one: string;
  many: string;
  /** Nothing in the log at all. */
  empty: { title: string; text: string };
  /** Nothing for the search and the filters. */
  nothing: { title: string; text: string };
  older: string;
};

type LogProps<R extends LogRow> = {
  /** Of the page, without query. */
  path: string;
  /** As the server read it from the address. */
  state: LogState;
  filters: LogFilter[];
  /** Titles of further columns. A phone shows their cells below the sentence. */
  columns?: string[];
  first: LogPage<R>;
  /** Of all pages, where it is known. */
  total?: number;
  /** The page after the row `after`; null when it cannot be read. */
  load: (after: string) => Promise<LogPage<R> | null>;
  /** The row that is open from the start, as a link to it names it. */
  openId?: string;
  /** Below the details of an open row. */
  renderExtra?: (row: R) => ReactNode;
  now: string;
  /** Days and times are those of this time zone. */
  timeZone: string;
  texts: LogTexts;
};

const TRIGGER = "shrink-0 text-[0.8125rem] font-normal!";
const SET = "border-accent! bg-accent-soft! text-accent! font-[550]!";
const CELL = "w-40 shrink-0 truncate";
const TIME = "w-14 shrink-0 text-right tabular-nums";

const germanDay = (day: string) => day.split("-").reverse().join(".");

const headings = [undefined, "numeric" as const].map(
  (year) =>
    new Intl.DateTimeFormat("de-DE", {
      weekday: "long",
      day: "numeric",
      month: "long",
      year,
      timeZone: "UTC",
    }),
);

function dayName(day: string, today: string): string {
  const age = Date.parse(`${today}T00:00:00Z`) - Date.parse(`${day}T00:00:00Z`);
  if (age === 0) return "Heute";
  if (age === 86_400_000) return "Gestern";
  return headings[day.slice(0, 4) === today.slice(0, 4) ? 0 : 1]!.format(
    new Date(`${day}T00:00:00Z`),
  );
}

/**
 * A log with search, filters, period, days and rows that open. What is looked for stands in the
 * address, from which the server reads the rows.
 */
export function Log<R extends LogRow = LogRow>({
  path,
  state: loaded,
  filters,
  first,
  total = 0,
  load,
  openId,
  renderExtra,
  texts,
  ...list
}: LogProps<R>) {
  const address = useSearchAddress(path, loaded, logQuery);
  const { state, change } = address;
  const reset = () =>
    address.put("", { filters: {}, period: "", from: null, to: null });
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div className="flex min-w-0 flex-col gap-1.5 md:flex-row md:flex-wrap md:items-center">
        <input
          type="search"
          aria-label={texts.search}
          placeholder={texts.search}
          autoComplete="off"
          maxLength={200}
          value={address.text}
          className={`${controlClass} md:flex-1 md:basis-60`}
          onChange={(event) => address.type(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") address.put(address.text);
          }}
        />
        <FilterRow filters={filters} state={state} change={change}>
          {isFiltered(state) && (
            <Button look="quiet" className={TRIGGER} onClick={reset}>
              Zurücksetzen
            </Button>
          )}
        </FilterRow>
      </div>
      <p role="status" className="text-muted text-[0.8125rem]">
        {address.searching
          ? "Suche läuft …"
          : total > 0 && `${total} ${total === 1 ? texts.one : texts.many}`}
      </p>
      {first.items.length === 0 ? (
        isFiltered(loaded) ? (
          <EmptyState
            title={texts.nothing.title}
            action={<Button onClick={reset}>Filter entfernen</Button>}
          >
            {texts.nothing.text}
          </EmptyState>
        ) : (
          <EmptyState title={texts.empty.title}>{texts.empty.text}</EmptyState>
        )
      ) : (
        <Rows
          // Another search is another list.
          key={`${logQuery(loaded)} ${openId ?? ""}`}
          first={first}
          load={load}
          openId={openId}
          renderExtra={renderExtra}
          older={texts.older}
          {...list}
        />
      )}
    </div>
  );
}

function FilterRow({
  filters,
  state,
  change,
  children,
}: {
  filters: LogFilter[];
  state: LogState;
  change: (next: Partial<LogState>) => void;
  children: ReactNode;
}) {
  const [asksDays, setAsksDays] = useState(false);
  function toggle(filter: string, id: string) {
    const before = state.filters[filter] ?? [];
    const values = before.includes(id)
      ? before.filter((one) => one !== id)
      : [...before, id];
    const next = { ...state.filters, [filter]: values };
    if (values.length === 0) delete next[filter];
    change({ filters: next });
  }
  const range = [
    state.from && `ab ${germanDay(state.from)}`,
    state.to && `bis ${germanDay(state.to)}`,
  ]
    .filter(Boolean)
    .join(" ");
  const period = range || PERIODS.find(({ id }) => id === state.period)!.name;
  const isSet = Boolean(range || state.period);
  return (
    <div
      role="group"
      aria-label="Filter"
      className="flex min-w-0 [scrollbar-width:none] items-center gap-1.5 max-md:-mx-4 max-md:overflow-x-auto max-md:px-4 max-md:py-1 md:flex-wrap"
    >
      {filters.map((filter) => {
        const chosen = state.filters[filter.id] ?? [];
        const names = filter.options
          .filter(({ id }) => chosen.includes(id))
          .map(({ name }) => name)
          .join(", ");
        // On a phone the menu is a sheet at the bottom.
        return (
          <Menu
            key={filter.id}
            label={filter.name}
            icon={filter.icon}
            className={`${TRIGGER} ${names ? SET : ""}`}
            items={filter.options.map(({ id, name, sign }): MenuItem => ({
              id,
              label: name,
              text: name,
              sign,
              checked: chosen.includes(id),
              toggle: true,
              keep: true,
            }))}
            onSelect={(id) => toggle(filter.id, id)}
            searchable
          >
            {names ? (
              <>
                <span className="sr-only">{filter.name}: </span>
                <span className="max-w-56 truncate">{names}</span>
              </>
            ) : (
              filter.name
            )}
            <Icon name="chevron" className="size-3" />
          </Menu>
        );
      })}
      <Menu
        label="Zeitraum"
        icon="calendar"
        className={`${TRIGGER} ${isSet ? SET : ""}`}
        value={range ? "range" : state.period}
        items={[
          ...PERIODS.map(({ id, name }) => ({ id, label: name })),
          { id: "range", label: "Von bis …", separated: true },
        ]}
        onSelect={(id) =>
          id === "range"
            ? setAsksDays(true)
            : change({ period: id, from: null, to: null })
        }
      >
        {isSet ? (
          <>
            <span className="sr-only">Zeitraum: </span>
            {period}
          </>
        ) : (
          "Zeitraum"
        )}
      </Menu>
      {children}
      {asksDays && (
        <DaysSheet
          from={state.from}
          to={state.to}
          onClose={() => setAsksDays(false)}
          onApply={(from, to) => {
            setAsksDays(false);
            change({ period: "", from, to });
          }}
        />
      )}
    </div>
  );
}

function DaysSheet({
  from,
  to,
  onClose,
  onApply,
}: {
  from: string | null;
  to: string | null;
  onClose: () => void;
  onApply: (from: string | null, to: string | null) => void;
}) {
  const form = useId();
  return (
    <Sheet
      title="Zeitraum"
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Abbrechen</Button>
          <Button type="submit" form={form} look="primary">
            Übernehmen
          </Button>
        </>
      }
    >
      <form
        id={form}
        className="grid gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          const data = new FormData(event.currentTarget);
          onApply(
            String(data.get("von")) || null,
            String(data.get("bis")) || null,
          );
        }}
      >
        <Field label="Von" name="von" type="date" defaultValue={from ?? ""} />
        <Field label="Bis" name="bis" type="date" defaultValue={to ?? ""} />
      </form>
    </Sheet>
  );
}

function Rows<R extends LogRow>({
  first,
  openId,
  renderExtra,
  load,
  older,
  columns = [],
  now,
  timeZone,
}: Pick<
  LogProps<R>,
  "first" | "load" | "columns" | "now" | "timeZone" | "openId" | "renderExtra"
> & {
  older: string;
}) {
  const list = useOlder(first, load);
  const today = toLocalTime(now, timeZone).date;
  const days = Map.groupBy(
    list.items,
    (row) => toLocalTime(row.at, timeZone).date,
  );
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div
        aria-hidden="true"
        className="text-muted flex gap-3 px-2 text-xs max-md:hidden"
      >
        <span className="min-w-0 flex-1 pl-[2.125rem]">Vorgang</span>
        {columns.map((title) => (
          <span key={title} className={CELL}>
            {title}
          </span>
        ))}
        <span className={TIME}>Zeit</span>
        <span className="size-3.5" />
      </div>
      {[...days].map(([day, rows]) => (
        <section key={day}>
          <h2 className="border-line border-b px-0 pt-1 pb-2 text-sm font-semibold">
            {dayName(day, today)}
          </h2>
          <ul className="divide-line divide-y">
            {rows.map((row) => (
              <Row
                key={row.id}
                row={row}
                timeZone={timeZone}
                defaultOpen={row.id === openId}
                renderExtra={renderExtra}
              />
            ))}
          </ul>
        </section>
      ))}
      <OlderButton list={list}>{older}</OlderButton>
    </div>
  );
}

/** The end of what began at `date` and `time`; nothing within the same minute. */
function endText(
  date: string,
  time: string,
  until: string | undefined,
  timeZone: string,
): string {
  if (!until) return "";
  const end = toLocalTime(until, timeZone);
  if (end.date !== date) return ` bis ${germanDay(end.date)}, ${end.time}`;
  return end.time === time ? "" : ` bis ${end.time}`;
}

function Row<R extends LogRow>({
  row,
  timeZone,
  defaultOpen,
  renderExtra,
}: {
  row: R;
  timeZone: string;
  defaultOpen: boolean;
  renderExtra?: (row: R) => ReactNode;
}) {
  const [isOpen, setOpen] = useState(defaultOpen);
  const panel = useId();
  const { date, time } = toLocalTime(row.at, timeZone);
  const { kind, name, id } = row.avatar;
  return (
    <li>
      <button
        type="button"
        aria-expanded={isOpen}
        aria-controls={isOpen ? panel : undefined}
        onClick={() => setOpen(!isOpen)}
        className={`min-h-target hover:bg-hover flex w-full flex-wrap items-start gap-x-3 gap-y-1 px-2 py-3 text-left text-sm md:flex-nowrap md:items-center ${isOpen ? "bg-raise" : ""}`}
      >
        {kind === "system" ? (
          <span
            aria-hidden="true"
            className="bg-accent-soft text-accent inline-flex size-[1.375rem] shrink-0 items-center justify-center rounded-[0.4375rem]"
          >
            <Icon name="settings" className="size-3.5" />
          </span>
        ) : (
          <Avatar name={name} id={id} agent={kind === "agent"} />
        )}
        {/* With enlarged text the time goes below instead of squeezing the sentence. */}
        <span className="flex min-w-0 flex-1 basis-28 flex-col gap-x-3 md:flex-row md:items-center">
          <span className="min-w-0 flex-1 wrap-anywhere">
            <b className="font-semibold">{row.who}</b> {row.what}
            {row.badge && <span className="ml-2">{row.badge}</span>}
          </span>
          {row.cells?.map((cell, index) => (
            <span
              key={index}
              className={`text-muted empty:hidden md:empty:block ${CELL}`}
            >
              {cell}
            </span>
          ))}
        </span>
        <time dateTime={row.at} className={`text-muted ml-auto ${TIME}`}>
          {time}
        </time>
        <Icon
          name="chevron"
          className={`text-muted size-3.5 shrink-0 max-md:mt-1 ${isOpen ? "" : "-rotate-90"}`}
        />
      </button>
      {isOpen && (
        <div
          id={panel}
          className="bg-raise rounded-content my-1 flex flex-col gap-3 p-4 text-sm md:ml-[2.625rem]"
        >
          <dl className="grid grid-cols-[minmax(4.5rem,7rem)_minmax(0,1fr)] gap-x-3 gap-y-1.5">
            {[
              {
                label: "Zeit",
                value: `${germanDay(date)}, ${time}${endText(date, time, row.until, timeZone)}`,
              },
              ...row.details,
            ].map((detail) => (
              <div key={detail.label} className="contents">
                <dt className="text-muted break-words">{detail.label}</dt>
                <dd className="wrap-anywhere whitespace-pre-wrap">
                  {"value" in detail ? (
                    detail.value
                  ) : (
                    <>
                      <del className="text-muted block">
                        <span className="sr-only">Vorher: </span>
                        {detail.before}
                      </del>
                      <ins className="block no-underline">
                        <span className="sr-only">Nachher: </span>
                        {detail.after}
                      </ins>
                    </>
                  )}
                </dd>
              </div>
            ))}
          </dl>
          {renderExtra?.(row)}
          {row.actions}
        </div>
      )}
    </li>
  );
}
