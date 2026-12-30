import { useState, type KeyboardEvent } from "react";
import { findOptions } from "../option";
import { menuHeading } from "../menu";
import { EMOJI_GROUPS } from "./emoji-data";

/** The emojis by group, as one stop for Tab. The arrows go from one to another. */
export function EmojiList({
  query,
  columns,
  chosen,
  onPick,
  onLeave,
}: {
  query: string;
  columns: number;
  /** Those the account has reacted with. */
  chosen: ReadonlySet<string>;
  onPick: (emoji: string) => void;
  /** Up from the first row. */
  onLeave: () => void;
}) {
  const [active, setActive] = useState<string | null>(null);
  const groups = EMOJI_GROUPS.map(({ name, emojis }) => ({
    name,
    emojis: findOptions(emojis, query),
  })).filter(({ emojis }) => emojis.length > 0);
  const all = groups.flatMap(({ emojis }) => emojis);
  const start = all.some(({ id }) => id === active) ? active : all[0]?.id;

  /** Where each row and each group begins, as an index into all. */
  function starts() {
    const rows: number[] = [];
    const heads: number[] = [];
    let at = 0;
    for (const { emojis } of groups) {
      heads.push(at);
      for (let i = 0; i < emojis.length; i += columns) rows.push(at + i);
      at += emojis.length;
    }
    return { rows, heads };
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const buttons = [
      ...event.currentTarget.querySelectorAll<HTMLButtonElement>("button"),
    ];
    const at = buttons.indexOf(event.target as HTMLButtonElement);
    if (at < 0) return;
    const { rows, heads } = starts();
    const row = rows.findLastIndex((from) => from <= at);
    const inRow = (next: number) => {
      const end = (rows[next + 1] ?? buttons.length) - 1;
      return Math.min(rows[next]! + at - rows[row]!, end);
    };
    let next: number | undefined;
    if (event.key === "ArrowRight") next = at + 1;
    else if (event.key === "ArrowLeft") next = at - 1;
    else if (event.key === "ArrowDown") {
      next = row + 1 < rows.length ? inRow(row + 1) : at;
    } else if (event.key === "ArrowUp") {
      if (row === 0) {
        event.preventDefault();
        return onLeave();
      }
      next = inRow(row - 1);
    } else if (event.key === "Home") {
      next = event.ctrlKey ? 0 : rows[row];
    } else if (event.key === "End") {
      next = event.ctrlKey
        ? buttons.length - 1
        : (rows[row + 1] ?? buttons.length) - 1;
    } else if (event.key === "PageDown") {
      next = heads.find((from) => from > at) ?? buttons.length - 1;
    } else if (event.key === "PageUp") {
      next = heads.findLast((from) => from < at) ?? 0;
    } else return;
    event.preventDefault();
    buttons[Math.max(0, Math.min(next!, buttons.length - 1))]?.focus();
  }

  return (
    <>
      <p role="status" className="sr-only">
        {query.trim() ? `${all.length} Emojis gefunden` : ""}
      </p>
      {all.length === 0 && (
        <p className="text-muted px-2 py-1 text-sm">Kein Emoji passt dazu.</p>
      )}
      <div
        onKeyDown={onKeyDown}
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain"
      >
        {groups.map(({ name, emojis }) => (
          <div
            key={name}
            role="group"
            aria-label={name}
            // Those out of sight are not drawn, of which there are many.
            className="[contain-intrinsic-size:auto_20rem] [content-visibility:auto]"
          >
            <h3 aria-hidden="true" className={menuHeading}>
              {name}
            </h3>
            <div
              className="grid"
              style={{ gridTemplateColumns: `repeat(${columns}, 1fr)` }}
            >
              {emojis.map(({ id, name }) => (
                <button
                  key={id}
                  type="button"
                  data-emoji={id}
                  aria-label={name}
                  data-tip={name}
                  aria-pressed={chosen.has(id)}
                  tabIndex={id === start ? 0 : -1}
                  onFocus={() => setActive(id)}
                  onClick={() => onPick(id)}
                  className="hover:bg-hover focus-visible:bg-hover aria-pressed:bg-accent-soft aria-pressed:ring-accent min-h-target rounded-[0.375rem] text-xl focus-visible:-outline-offset-2 aria-pressed:ring-1 aria-pressed:ring-inset"
                >
                  {id}
                </button>
              ))}
            </div>
          </div>
        ))}
      </div>
    </>
  );
}
