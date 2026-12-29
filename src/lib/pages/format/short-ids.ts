/**
 * Short ids of tasks as somebody writes them in a text, like WEB-12. They stay text: only whoever shows it to a reader
 * makes links of those that lead to a task the reader sees.
 */

import { isAllowedUrl } from "./url";

/** Different ones that are looked up for one text. More of them stay text. */
export const MAX_SHORT_IDS = 500;

const CANDIDATE = /[A-Z0-9]-[1-9]/;

/** Whether it is worth to read the text for short ids. */
export const mayHaveShortId = (text: string) => CANDIDATE.test(text);

/** Of what stands between two spaces: an address with or without its scheme, of a mailbox, or a path. */
const ADDRESS = /:\/\/|@|^\W*(www\.|\/)|\.[a-z]{2,}\//i;
/** With a letter in the code: 2024-12 is a month. Not in a longer word, such as X-WEB-12, WEB-12a or WEB-12.pdf. */
const SHORT_ID =
  /(?<![\p{L}\p{M}\p{N}_-]|[\p{L}\p{N}]\.)(?=[0-9]{0,5}[A-Z])[A-Z0-9]{2,6}-[1-9]\d{0,8}(?![\p{L}\p{M}\p{N}_-]|\.[\p{L}\p{N}])/gu;

/** A part of a line. What is not plain, such as code or a link, only counts as what stands beside the rest. */
export type TextRun = { text: string; isPlain: boolean };
/** Where one stands in its run. */
type Place = { id: string; run: number; from: number; to: number };

/** Each place in order. One that is only partly bold is none. */
export function findShortIds(runs: readonly TextRun[]): Place[] {
  if (!runs.some(({ text, isPlain }) => isPlain && mayHaveShortId(text))) {
    return [];
  }
  const found: Place[] = [];
  let run = 0;
  let start = 0;
  for (const { 0: word, index } of runs
    .map(({ text }) => text)
    .join("")
    .matchAll(/\S+/g)) {
    if (!mayHaveShortId(word) || ADDRESS.test(word)) continue;
    for (const { 0: id, index: inside } of word.matchAll(SHORT_ID)) {
      while (index + inside >= start + runs[run]!.text.length) {
        start += runs[run++]!.text.length;
      }
      const from = index + inside - start;
      const to = from + id.length;
      const { text, isPlain } = runs[run]!;
      if (isPlain && to <= text.length) found.push({ id, run, from, to });
    }
  }
  return found;
}

/** By their number the runs that have a short id with a link, cut there. */
export function cutAtShortIds<Link>(
  runs: readonly TextRun[],
  linkOf: (id: string) => Link | null | undefined,
): Map<number, { text: string; link?: Link }[]> {
  const cuts = new Map<number, { text: string; link?: Link }[]>();
  const ends = new Map<number, number>();
  for (const { id, run, from, to } of findShortIds(runs)) {
    const link = linkOf(id);
    if (!link) continue;
    const pieces = cuts.get(run) ?? [];
    const before = runs[run]!.text.slice(ends.get(run) ?? 0, from);
    if (before) pieces.push({ text: before });
    pieces.push({ text: id, link });
    cuts.set(run, pieces);
    ends.set(run, to);
  }
  for (const [run, end] of ends) {
    const rest = runs[run]!.text.slice(end);
    if (rest) cuts.get(run)!.push({ text: rest });
  }
  return cuts;
}

/** What the reader may know of the task that a short id leads to. */
export type ShortIdTask = {
  title: string | null;
  href?: string;
  status?: string;
  statusColor?: string;
  statusMark?: string;
};

/** The attributes of the link in its place. Null without a way to the task. */
export function shortIdLink(
  task: ShortIdTask | undefined,
): ({ href: string; title: string } & Record<string, string>) | null {
  if (!task?.title?.trim() || !isAllowedUrl(task.href)) return null;
  const { href, title, status, statusColor, statusMark } = task;
  return {
    href,
    // The sign of the status is silent for a screen reader.
    title: status ? `${title} · ${status}` : title,
    "data-kind": "task",
    ...(statusColor && { "data-status": statusColor }),
    ...(statusMark && { "data-mark": statusMark }),
  };
}

const NO_LINK_IN = new Set(["code", "link"]);

/** The content of a block in the format of pages. Anything but text ends a word. */
export const runsOf = (content: readonly unknown[]): TextRun[] =>
  content.map((node) => {
    const { type, text, marks, content } = (node ?? {}) as Record<
      string,
      unknown
    >;
    if (type !== "text" || typeof text !== "string") {
      return { text: " ", isPlain: false };
    }
    const isPlain =
      content === undefined &&
      !(
        Array.isArray(marks) && marks.some((mark) => NO_LINK_IN.has(mark?.type))
      );
    return { text, isPlain };
  });
