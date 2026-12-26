"use client";

import {
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { DragArea, DropMark, rowOf, type Drop } from "../drag";
import { describeEmbed, embedDropped } from "../embed/embed";
import { hasFiles } from "../uploads/uploads";
import { useFileCommands } from "./commands";
import { describeMove, describeUpload, spotOf } from "./drops";
import type { Spot, Subject } from "./subject";

/** A drag from the device tells nothing when it ends elsewhere, but it does not stand still. */
const QUIET_MS = 500;

type Marked = {
  drop: Pick<Drop, "list" | "into" | "zone"> | null;
  element: Element;
};

/** The row or step of a path below the pointer that may take files, else the list itself. */
function findTarget(area: Element, shown: Element): Marked | null {
  const row = shown.closest<HTMLElement>("[data-drag-list]");
  if (row && area.contains(row)) {
    return { drop: { list: row.dataset.dragList! }, element: row };
  }
  if (area.contains(shown)) return { drop: null, element: area };
  const element = shown.closest<HTMLElement>("[data-drop-zone]");
  if (!element) return null;
  const { dropZone: id, dropKind: kind, dropName: name } = element.dataset;
  const own = element.querySelector(":scope > [data-drag-row]");
  // Pages lie below a teamspace, and take no file here.
  if (own && !own.contains(shown)) return null;
  const zone = { kind: kind!, id: id!, name: name! };
  return { drop: { list: zone.id, into: true, zone }, element };
}

/**
 * Around the list of files. Its entries are dragged into its folders, up the path and to places in
 * the sidebar, a file also to a page that is to show it. Files from the device are dropped on the list
 * and on the same targets but pages.
 */
export function FileArea({
  entries,
  canAdd,
  children,
}: {
  entries: Subject[];
  /** Whether the list itself takes files. */
  canAdd: boolean;
  children: ReactNode;
}) {
  const { workspaceId, home, places, canEdit, drop, upload, askUpload, say } =
    useFileCommands();
  const around = { entries, home, places };
  const area = useRef<HTMLDivElement>(null);
  const [mark, setMark] =
    useState<Parameters<typeof DropMark>[0]["mark"]>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  /** Null where nothing can be put, "ask" where the place is still to be chosen. */
  function targetBelow(shown: EventTarget | null): {
    to: Spot | "ask";
    element: Element;
  } | null {
    const element = shown instanceof Element ? shown : null;
    const found = element && findTarget(area.current!, element);
    if (!found) return null;
    // A row that takes nothing is part of the list.
    const spot = found.drop && spotOf(found.drop, around);
    if (spot) return { to: spot, element: found.element };
    if (!canAdd || !area.current!.contains(element)) return null;
    return { to: home ?? "ask", element: area.current! };
  }

  const clear = useEffectEvent(() => {
    clearTimeout(timer.current);
    setMark(null);
  });
  const over = useEffectEvent((event: DragEvent) => {
    if (!hasFiles(event) || event.defaultPrevented) return;
    const target = targetBelow(event.target);
    clear();
    if (!target) return;
    event.preventDefault();
    event.dataTransfer!.dropEffect = "copy";
    const { to, element } = target;
    const { left, width, ...box } = rowOf(element);
    // Of a long list only the part in sight, with room for the label above.
    const isList = element === area.current;
    const top = isList ? Math.max(box.top, 72) : box.top;
    const bottom = isList
      ? Math.min(box.bottom, window.innerHeight - 8)
      : box.bottom;
    const label =
      to === "ask" ? "Hochladen und Ort wählen" : describeUpload(to);
    setMark({ left, top, width, height: bottom - top, label });
    timer.current = setTimeout(() => setMark(null), QUIET_MS);
  });
  const dropped = useEffectEvent((event: DragEvent) => {
    clear();
    if (!hasFiles(event) || event.defaultPrevented) return;
    const target = targetBelow(event.target);
    if (!target) return;
    event.preventDefault();
    const { items, files } = event.dataTransfer!;
    const given = [...items].filter(({ kind }) => kind === "file");
    const chosen = [...files].filter(
      (_, at) => !given[at]?.webkitGetAsEntry?.()?.isDirectory,
    );
    if (chosen.length > 0) {
      if (target.to === "ask") askUpload(chosen);
      else upload(chosen, target.to);
    }
    if (chosen.length < files.length) {
      say(
        "Ordner vom Rechner lassen sich nicht hochladen. Zieh die Dateien darin hierher.",
      );
    }
  });
  // Also for what lies around the list, and before FileCommands on the window refuses the rest.
  useEffect(() => {
    const onOver = (event: DragEvent) => over(event);
    const onDrop = (event: DragEvent) => dropped(event);
    document.addEventListener("dragover", onOver);
    document.addEventListener("drop", onDrop);
    return () => {
      document.removeEventListener("dragover", onOver);
      document.removeEventListener("drop", onDrop);
      clear();
    };
  }, []);

  const subjectOf = (item: string) => entries.find(({ id }) => id === item);
  return (
    <div
      ref={area}
      // A short list leaves room to drop files on.
      className={`min-w-0 ${canAdd ? "min-h-[50dvh]" : ""}`}
    >
      <DragArea
        label={(at, point) => {
          const subject = subjectOf(at.item);
          if (subject?.kind === "file") {
            const { id } = subject;
            const file = { kind: "file" as const, id, workspaceId };
            const onPage = describeEmbed(at, file, point);
            if (onPage) return onPage;
          }
          if (subject && !canEdit(subject)) return null;
          // One that went away while it is dragged is still taken: the drop says so.
          const spot = spotOf(at, around);
          return subject
            ? describeMove(subject, spot)
            : spot &&
                `Nach „${spot.folderName ?? spot.place.name}“ verschieben`;
        }}
        onDrop={(at) => {
          const spot = spotOf(at, around);
          if (spot) void drop(subjectOf(at.item), spot);
          else void embedDropped(at, { kind: "file", id: at.item });
        }}
      >
        {children}
      </DragArea>
      <DropMark mark={mark} />
    </div>
  );
}
