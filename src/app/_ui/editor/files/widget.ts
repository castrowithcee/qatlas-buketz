/** What stands in the own editor for a file on its way. Never a part of the document. */

import { buttonClass } from "../../button";
import {
  removeUpload,
  retryUpload,
  subscribeUploads,
  uploadsOf,
  type Upload,
} from "../../uploads/uploads";

export type Waiting = {
  /** Of the upload. */
  key: string;
  name: string;
  /** The upload succeeded, but the block could not be made. */
  stuck?: string;
};

export type WidgetActions = {
  scope: string;
  url: string;
  settled: (upload: Upload) => void;
  insertAgain: (key: string) => void;
  discard: (key: string) => void;
};

const element = <K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className = "",
) => Object.assign(document.createElement(tag), { className });

function button(label: string, onClick: () => void) {
  const node = element("button", buttonClass("secondary"));
  node.type = "button";
  node.textContent = label;
  node.addEventListener("click", onClick);
  return node;
}

export function uploadWidget(
  { key, name, stuck }: Waiting,
  { scope, url, settled, insertAgain, discard }: WidgetActions,
) {
  const dom = element(
    "div",
    "border-line rounded-box my-2 flex flex-col gap-2 border p-3 text-sm",
  );
  dom.contentEditable = "false";
  dom.setAttribute("role", "group");
  dom.setAttribute("aria-label", `Upload von „${name}“`);
  const title = element("span", "break-all");
  title.textContent = name;
  const bar = element("progress", "h-2 w-full");
  bar.max = 1;
  bar.setAttribute("aria-label", `Upload von „${name}“`);
  const percent = element("span", "text-muted tabular-nums");
  const message = element("span", "text-negative");
  message.setAttribute("role", "status");
  const find = () => uploadsOf(scope).find((it) => it.key === key);
  const again = button("Erneut senden", () => {
    const upload = find();
    if (upload) retryUpload(scope, url, upload, settled);
  });
  const insert = button("Erneut einfügen", () => insertAgain(key));
  const cancel = button("Abbrechen", () => {
    removeUpload(scope, key);
    discard(key);
  });
  const buttons = element("div", "flex flex-wrap gap-2");
  buttons.append(again, insert, cancel);
  dom.append(title, bar, percent, message, buttons);

  function show() {
    const upload = find();
    const failed = upload?.status === "failed";
    const progress = upload?.progress ?? 1;
    bar.value = progress;
    bar.hidden = percent.hidden = failed || Boolean(stuck);
    percent.textContent =
      progress < 1 ? `${Math.floor(progress * 100)} %` : "Wird gespeichert";
    const text = stuck ?? (failed ? upload.message! : "");
    if (message.textContent !== text) message.textContent = text;
    again.hidden = !(failed && upload.retryable);
    insert.hidden = !stuck;
    cancel.textContent = failed || stuck ? "Verwerfen" : "Abbrechen";
    cancel.setAttribute("aria-label", `${cancel.textContent}: „${name}“`);
  }
  show();
  return { dom, destroy: subscribeUploads(show) };
}
