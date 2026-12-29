"use client";

import {
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type ComponentProps,
} from "react";
import { DropMark } from "../drag";
import { hasFiles } from "../uploads/uploads";

/** A drag from the device tells nothing when it ends elsewhere, but it does not stand still. */
const QUIET_MS = 500;
/** Below what stays at the top of the window, with room for the text above the mark. */
const TOP = 72;
/** So far the mark goes around an article, whose text begins at its edge. */
const AROUND = 10;

/**
 * Lets files from the device be dropped anywhere on the open object that this lies in: its sheet, or on
 * a page of its own its article. An editor in it keeps what it does with files. As long as this is there,
 * a file that is dropped anywhere else does not make the browser open it.
 */
export function ObjectDrop({
  name,
  within,
  onFiles,
}: {
  name: string;
  /** A selector for the object where it is neither of them. Its fields take files as well. */
  within?: string;
  /** Without it nothing is taken. */
  onFiles?: (files: FileList) => void;
}) {
  const here = useRef<HTMLSpanElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const [mark, setMark] =
    useState<ComponentProps<typeof DropMark>["mark"]>(null);

  /** The object, when it takes what is dropped there. */
  function targetOf(event: DragEvent): Element | null {
    if (!onFiles || !hasFiles(event) || event.defaultPrevented) return null;
    const at = event.target instanceof Element ? event.target : null;
    const dialog = here.current!.closest("dialog");
    const around = within
      ? here.current!.closest(within)
      : (dialog ?? here.current!.closest("article"));
    // Not in a dialog that lies over it, nor in a field that is an editor in a moment.
    if (!around?.contains(at) || (!within && at!.closest("textarea"))) {
      return null;
    }
    return at!.closest("dialog") === dialog ? around : null;
  }
  const clear = useEffectEvent(() => {
    clearTimeout(timer.current);
    setMark(null);
  });
  const over = useEffectEvent((event: DragEvent) => {
    const target = targetOf(event);
    clear();
    if (!target) return;
    event.preventDefault();
    event.dataTransfer!.dropEffect = "copy";
    const { left, width, top, bottom } = target.getBoundingClientRect();
    const from = Math.max(top, TOP);
    const height = Math.min(bottom, window.innerHeight - 8) - from;
    const label = `An „${name}“ anhängen`;
    const by = target.localName === "article" ? AROUND : 0;
    setMark({
      left: left - by,
      width: width + 2 * by,
      top: from,
      height,
      label,
    });
    timer.current = setTimeout(() => setMark(null), QUIET_MS);
  });
  const dropped = useEffectEvent((event: DragEvent) => {
    const target = targetOf(event);
    clear();
    if (!target) return;
    event.preventDefault();
    onFiles!(event.dataTransfer!.files);
  });

  useEffect(() => {
    const onOver = (event: DragEvent) => over(event);
    const onDrop = (event: DragEvent) => dropped(event);
    // Behind everything else, which may take the file.
    const refuse = (event: DragEvent) => {
      if (!hasFiles(event) || event.defaultPrevented) return;
      event.preventDefault();
      event.dataTransfer!.dropEffect = "none";
    };
    document.addEventListener("dragover", onOver);
    document.addEventListener("drop", onDrop);
    window.addEventListener("dragover", refuse);
    window.addEventListener("drop", refuse);
    return () => {
      document.removeEventListener("dragover", onOver);
      document.removeEventListener("drop", onDrop);
      window.removeEventListener("dragover", refuse);
      window.removeEventListener("drop", refuse);
      clear();
    };
  }, []);

  return (
    <span ref={here} className="contents">
      <DropMark mark={mark} />
    </span>
  );
}
