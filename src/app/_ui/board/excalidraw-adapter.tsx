"use client";

/** The one file that knows Excalidraw. Only load-surface.ts imports it, see eslint.config.mjs. */

import "@excalidraw/excalidraw/index.css";
import "./excalidraw-theme.css";
import {
  CaptureUpdateAction,
  Excalidraw,
  exportToCanvas,
  isInvisiblySmallElement,
  MainMenu,
  restoreElements,
} from "@excalidraw/excalidraw";
import type { ExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import type {
  AppState,
  BinaryFileData,
  Collaborator,
  ExcalidrawImperativeAPI,
  ExcalidrawInitialDataState,
  ExcalidrawProps,
  SocketId,
} from "@excalidraw/excalidraw/types";
import {
  useCallback,
  useEffect,
  useRef,
  type DragEvent as ReactDragEvent,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { complete } from "@/lib/boards/format/defaults";
import {
  changedFields,
  fileOf,
  isFileId,
  withoutEditorFields,
  type BoardElement,
  type Fields,
  type Patch,
} from "@/lib/boards/format/element";
import { isColor, type BoardLook } from "@/lib/boards/format/look";
import { compareOrder } from "@/lib/boards/format/order";
import { fileContentPath } from "@/lib/auth/routes";
import { isAllowedUrl } from "@/lib/pages/format/url";
import type {
  BoardEditor,
  BoardFigure,
  BoardImages,
  BoardPoint,
  BoardSurfaceProps,
} from "./board-editor";
import type { BoardFileContent } from "./load-surface";
import { isBoardImage, NOT_AN_IMAGE, withoutScene } from "./image-files";
import { pictureSize } from "./picture-size";

/**
 * Of any other type Excalidraw shows nothing and reports an error for each picture it draws. An "iframe" would show
 * HTML from the board.
 */
const TYPES = new Set<string>([
  "rectangle",
  "diamond",
  "ellipse",
  "arrow",
  "line",
  "freedraw",
  "text",
  "image",
  "frame",
  "magicframe",
  "embeddable",
]);

const HELVETICA = 2;
const NUNITO = 6;
/** Its file is not served, see next.config.ts. Every device has a font in place of Helvetica. */
const LIBERATION_SANS = 9;

/** What the editor falls back to when a board has no size for its grid. */
const GRID_SIZE = 20;

type SceneElement = Fields &
  BoardElement & {
    version: number;
    versionNonce: number;
    isDeleted: boolean;
    boundElements: readonly { id: string }[] | null;
  };

const toScene = (elements: readonly SceneElement[]) =>
  elements as unknown as readonly ExcalidrawElement[];
const toElements = (elements: readonly ExcalidrawElement[]) =>
  elements as unknown as readonly SceneElement[];

/** What a scene element is on the board. A copy, because Excalidraw changes its own in place. */
function asStored(element: SceneElement): BoardElement {
  const fields = withoutEditorFields(element) as BoardElement;
  if (element.type === "image") {
    // Both only say something to this editor. The board names the file in its own field.
    const { fileId } = fields;
    delete fields.fileId;
    delete fields.status;
    if (isFileId(fileId) && fileOf(fields) !== fileId) {
      fields.customData = { ...(fields.customData as object), file: fileId };
    }
  }
  return structuredClone(fields);
}

function asShown(element: BoardElement, version: number): SceneElement {
  const { type } = element;
  return {
    ...structuredClone(complete(element)),
    ...(type === "image" && {
      fileId: fileOf(element) ?? null,
      status: "saved",
    }),
    // Only an arrow can be bound. Excalidraw keeps this in a line of an old file, but never follows it.
    ...(type === "line" && { startBinding: null, endBinding: null }),
    ...(element.fontFamily === LIBERATION_SANS && { fontFamily: HELVETICA }),
    // Tells Excalidraw that something changed.
    version,
    versionNonce: Math.floor(Math.random() * 2 ** 31),
    isDeleted: false,
  } as SceneElement;
}

/** Only bytes that the content brings itself, or a file of this app. Never an address from somewhere else. */
function imageOf(
  element: Fields,
  files: BoardFileContent["files"],
  addressOf: (fileId: string) => string | null,
): { id: string; url: string } | null {
  const named = typeof element.fileId === "string" ? element.fileId : null;
  const own = named ? files?.[named]?.dataURL : undefined;
  if (named && typeof own === "string" && own.startsWith("data:image/")) {
    return { id: named, url: own };
  }
  const id = fileOf(element) ?? (isFileId(named) ? named : null);
  const url = id && addressOf(id);
  return url ? { id, url } : null;
}

/** A content as a PNG, with the fonts of the editor and its images. */
export async function drawPicture(
  content: BoardFileContent,
  side?: number,
  /** Of a file of the storage, null for one that cannot be shown. */
  addressOf: (fileId: string) => string | null = (id) =>
    `${fileContentPath(id)}?disposition=inline`,
): Promise<Blob> {
  const images: Record<string, BinaryFileData> = {};
  const elements = (content.elements as (Fields | null)[]).flatMap(
    (element) => {
      if (!element || element.isDeleted || !TYPES.has(String(element.type))) {
        return [];
      }
      // Without their indexes they stay in the order they come in, from back to front.
      const shown: Fields = { ...element, index: null };
      if (shown.fontFamily === LIBERATION_SANS) shown.fontFamily = HELVETICA;
      if (element.type === "image") {
        const image = imageOf(element, content.files, addressOf);
        shown.fileId = image?.id ?? null;
        shown.status = "saved";
        if (image) {
          images[image.id] = {
            id: image.id,
            dataURL: image.url,
            mimeType: "image/png",
            created: 0,
          } as unknown as BinaryFileData;
        }
      }
      return [shown];
    },
  );
  const background = content.appState?.viewBackgroundColor;
  const canvas = await exportToCanvas({
    elements: restoreElements(
      elements as unknown as ExcalidrawElement[],
      null,
    ) as Parameters<typeof exportToCanvas>[0]["elements"],
    files: images,
    appState: {
      exportBackground: true,
      viewBackgroundColor: isColor(background) ? background : "#ffffff",
    },
    exportPadding: 20,
    getDimensions: (width: number, height: number) =>
      pictureSize(width, height, side),
  });
  return new Promise((done, fail) =>
    canvas.toBlob(
      (blob: Blob | null) =>
        blob ? done(blob) : fail(new Error("No picture")),
      "image/png",
    ),
  );
}

/** The hue Excalidraw gives a person follows from its `id`: ten degrees for each character from "%" on. */
const HUES: Record<string, number> = {
  red: 0,
  brown: 20,
  orange: 30,
  yellow: 50,
  green: 140,
  blue: 220,
  purple: 270,
  pink: 320,
};
const idOfHue = (hue: number) => String.fromCharCode(37 + hue / 10);

/** While somebody draws a line it is sent again once it is a quarter longer, because all of its points go along. */
const STROKE_GROWTH = 1.25;

class Listeners<Args extends unknown[]> {
  private readonly all = new Set<(...args: Args) => void>();
  add(listener: (...args: Args) => void) {
    this.all.add(listener);
    return () => void this.all.delete(listener);
  }
  tell(...args: Args) {
    this.all.forEach((listener) => listener(...args));
  }
}

const NOT_LINKED = "An diesem Element lässt sich dieser Link nicht setzen.";

type Known = { version: number; versionNonce: number; fields: BoardElement };

export class ExcalidrawEditor implements BoardEditor {
  /** The elements as others know them. */
  private readonly known = new Map<string, Known>();
  /** What others changed in an element that is being drawn, written or moved right now. */
  private readonly late = new Set<string>();
  /** The file of each image that was added here. A step that is done again can have forgotten it. */
  private readonly files = new Map<string, string>();
  /** The link of each element that is shown without it. Kept for one that is deleted, which can come back. */
  private readonly hidden = new Map<string, string>();
  private look: BoardLook | null = null;
  private pointer: BoardPoint | null = null;
  private selected: AppState["selectedElementIds"] = {};
  private readonly editListeners = new Listeners<[]>();
  private readonly freeListeners = new Listeners<[Iterable<string>]>();
  private readonly lookListeners = new Listeners<[Partial<BoardLook>]>();
  private readonly moveListeners = new Listeners<
    [BoardPoint | null, string[]]
  >();

  constructor(
    readonly api: ExcalidrawImperativeAPI,
    private readonly images: BoardImages,
    private readonly options: Pick<
      BoardSurfaceProps,
      "hidesLink" | "canSetLook" | "onNotice"
    > = { onNotice: () => {} },
  ) {}

  onEdit(listener: () => void) {
    return this.editListeners.add(listener);
  }
  onFree(listener: (ids: Iterable<string>) => void) {
    return this.freeListeners.add(listener);
  }
  onLook(listener: (change: Partial<BoardLook>) => void) {
    return this.lookListeners.add(listener);
  }
  onMove(listener: (pointer: BoardPoint | null, selection: string[]) => void) {
    return this.moveListeners.add(listener);
  }

  /** Called whenever Excalidraw has drawn. */
  changed() {
    const state = this.api.getAppState();
    this.closeWhatIsLeftOut(state);
    this.freeLate();
    this.noticeLook(state);
    if (state.selectedElementIds !== this.selected) {
      this.selected = state.selectedElementIds;
      this.moved(this.pointer);
    }
    this.editListeners.tell();
  }

  moved(pointer: BoardPoint | null) {
    this.pointer = pointer;
    this.moveListeners.tell(pointer, Object.keys(this.selected));
  }

  takeEdits(): Patch[] {
    const patches: Patch[] = [];
    const notLinked: string[] = [];
    const drawn = this.api.getAppState().newElement?.id;
    for (const element of this.scene()) {
      const { id, version, versionNonce } = element;
      const known = this.known.get(id);
      if (known?.version === version && known.versionNonce === versionNonce) {
        continue;
      }
      if (element.isDeleted) {
        if (!known) continue;
        this.known.delete(id);
        patches.push({ id, set: null });
        continue;
      }
      if (!known && this.isUnfinished(element)) continue;
      if (id === drawn && known && !hasGrown(known.fields, element)) continue;
      const fields = asStored(element);
      const hidden = this.hidden.get(id);
      const { link } = fields;
      if (link && (hidden || this.hides(link))) {
        fields.link = null;
        notLinked.push(id);
      }
      if (!known) {
        const whole = hidden ? { ...fields, link: hidden } : fields;
        patches.push({ id, set: whole, whole });
      } else {
        const set = changedFields(known.fields, fields);
        if (Object.keys(set).length > 0) patches.push({ id, set });
      }
      this.known.set(id, { version, versionNonce, fields });
    }
    if (notLinked.length > 0) {
      this.options.onNotice(NOT_LINKED);
      // Not while the caller still handles what it gets here.
      queueMicrotask(() => this.freeListeners.tell(notLinked));
    }
    return patches;
  }

  private hides(link: unknown): link is string {
    return typeof link === "string" && !!this.options.hidesLink?.(link);
  }

  /** The element as this person may see it. */
  private open(element: BoardElement): BoardElement {
    const { id, link } = element;
    if (!this.hides(link)) {
      this.hidden.delete(id);
      return element;
    }
    this.hidden.set(id, link);
    return { ...element, link: null };
  }

  show(elements: ReadonlyMap<string, BoardElement | undefined>) {
    const scene = this.scene();
    const busy = this.busy(scene);
    const current = new Map(scene.map((element) => [element.id, element]));
    const next = new Map<string, SceneElement>();
    const gone = new Set<string>();
    for (const [id, element] of elements) {
      // Excalidraw goes on with the object it holds, so another one would lose the rest.
      if (busy.has(id)) this.late.add(id);
      else if (!element) gone.add(id);
      else if (TYPES.has(element.type)) {
        const shown = this.open(element);
        next.set(id, asShown(shown, (current.get(id)?.version ?? 0) + 1));
      }
    }
    // Fills in what is missing. Has to get them in order, or it gives them new indexes.
    const shown = new Map(
      toElements(
        restoreElements(toScene([...next.values()].sort(compareOrder)), null),
      )
        .filter(({ isDeleted }) => !isDeleted)
        .map((element) => [element.id, element]),
    );
    const merged = scene
      // A deleted one would only take up an index. Excalidraw keeps a copy to undo it.
      .filter(({ id, isDeleted }) => {
        const isOver = isDeleted && !this.known.has(id);
        return !gone.has(id) && (busy.has(id) || !isOver);
      })
      .map((element) => {
        const replacement = shown.get(element.id);
        shown.delete(element.id);
        return replacement ?? element;
      });
    merged.push(...shown.values());
    merged.sort(compareOrder);
    this.api.updateScene({
      elements: toScene(merged),
      captureUpdate: CaptureUpdateAction.NEVER,
    });
    gone.forEach((id) => this.known.delete(id));
    // Read back, because Excalidraw may have changed something once more.
    for (const element of this.scene()) {
      const { id, version, versionNonce } = element;
      if (!next.has(id)) continue;
      this.known.set(id, { version, versionNonce, fields: asStored(element) });
      if (element.type === "image" && typeof element.fileId === "string") {
        void this.showFile(element.fileId);
      }
    }
  }

  showAll(elements: readonly BoardElement[]) {
    this.show(
      new Map<string, BoardElement | undefined>([
        ...this.scene().map(({ id }) => [id, undefined] as const),
        ...elements.map((element) => [element.id, element] as const),
      ]),
    );
  }

  fit() {
    if (this.api.getSceneElements().length === 0) return;
    this.api.scrollToContent(undefined, { fitToContent: true, animate: false });
  }

  needsEscape() {
    const state = this.api.getAppState();
    return Boolean(
      state.newElement ||
      state.multiElement ||
      state.editingTextElement ||
      state.editingLinearElement ||
      state.openMenu ||
      state.openPopup ||
      state.openDialog ||
      state.openSidebar ||
      Object.keys(state.selectedElementIds).length > 0 ||
      !["selection", "hand"].includes(state.activeTool.type),
    );
  }

  showLook(look: BoardLook) {
    this.look = look;
    this.api.updateScene({
      appState: {
        viewBackgroundColor: look.background,
        gridModeEnabled: look.gridEnabled,
        gridSize: look.gridSize ?? GRID_SIZE,
      } as AppState,
      captureUpdate: CaptureUpdateAction.NEVER,
    });
  }

  showFigures(figures: readonly BoardFigure[]) {
    const collaborators = new Map<SocketId, Collaborator>();
    for (const { key, kind, name, color, pointer, selection } of figures) {
      const at =
        pointer ?? (kind === "agent" ? this.cornerOf(selection) : null);
      collaborators.set(key as SocketId, {
        id: idOfHue(HUES[color] ?? 0),
        username: name,
        selectedElementIds: Object.fromEntries(
          selection.map((id) => [id, true as const]),
        ),
        ...(at && { pointer: { ...at, tool: "pointer" } }),
      });
    }
    this.api.updateScene({ collaborators });
  }

  isOnBoard = (fileId: string) =>
    this.scene().some((element) => element.fileId === fileId);

  private scene() {
    return toElements(this.api.getSceneElementsIncludingDeleted());
  }

  /** Not yet something that others can see. */
  private isUnfinished(element: SceneElement): boolean {
    // A click that has not become a shape yet, or a text without a letter.
    if (isInvisiblySmallElement(toScene([element])[0]!)) return true;
    if (element.type === "text") return !element.text;
    if (element.type !== "image") return false;
    if (typeof element.fileId === "string") {
      this.files.set(element.id, element.fileId);
      return false;
    }
    const fileId = this.files.get(element.id);
    if (!fileId) return !fileOf(element);
    element.fileId = fileId;
    return false;
  }

  /** What is being drawn, written or moved, with everything that changes along with it. */
  private busy(scene: readonly SceneElement[]): Set<string> {
    const state = this.api.getAppState();
    const ids = new Set<string>();
    for (const element of [
      state.newElement,
      state.multiElement,
      state.editingTextElement,
      state.resizingElement,
    ]) {
      if (!element) continue;
      ids.add(element.id);
      if ("containerId" in element && element.containerId) {
        ids.add(element.containerId);
      }
    }
    for (const id of [
      state.editingLinearElement?.elementId,
      state.croppingElementId,
      state.editingFrame,
    ]) {
      if (id) ids.add(id);
    }
    const isMoving =
      state.selectedElementsAreBeingDragged ||
      state.isResizing ||
      state.isRotating ||
      state.selectedLinearElement?.isDragging;
    if (!isMoving) return ids;

    Object.keys(state.selectedElementIds).forEach((id) => ids.add(id));
    const elements = new Map(scene.map((element) => [element.id, element]));
    for (const { id, frameId, containerId } of scene) {
      if (ids.has(frameId as string) || ids.has(containerId as string)) {
        ids.add(id);
      }
    }
    // Arrows follow what they are bound to, and labels follow the arrows.
    for (let step = 0; step < 2; step++) {
      for (const id of [...ids]) {
        elements.get(id)?.boundElements?.forEach((it) => ids.add(it.id));
      }
    }
    return ids;
  }

  private freeLate() {
    if (this.late.size === 0) return;
    const busy = this.busy(this.scene());
    const ids = [...this.late].filter((id) => !busy.has(id));
    if (ids.length === 0) return;
    ids.forEach((id) => this.late.delete(id));
    this.freeListeners.tell(ids);
  }

  private noticeLook(state: AppState) {
    if (!this.look || state.viewModeEnabled) return;
    const { viewBackgroundColor: background, gridModeEnabled } = state;
    const change: Partial<BoardLook> = {};
    if (background !== this.look.background && isColor(background)) {
      change.background = background;
    }
    if (gridModeEnabled !== this.look.gridEnabled) {
      change.gridEnabled = gridModeEnabled;
    }
    if (Object.keys(change).length === 0) return;
    if (this.options.canSetLook === false) return this.showLook(this.look);
    this.look = { ...this.look, ...change };
    this.lookListeners.tell(change);
  }

  /** Help, library, export and the tools for text and diagrams of others, however they were opened. */
  private closeWhatIsLeftOut({ openDialog, openSidebar }: AppState) {
    if (!openDialog && openSidebar?.tab !== "library") return;
    this.api.updateScene({
      appState: {
        ...(openDialog && { openDialog: null }),
        ...(openSidebar?.tab === "library" && { openSidebar: null }),
      } as AppState,
    });
  }

  private cornerOf(ids: readonly string[]): BoardPoint | null {
    const element = this.scene().find(({ id }) => ids.includes(id));
    if (!element) return null;
    const { x, y, width, height } = element as unknown as ExcalidrawElement;
    return { x: x + width, y: y + height };
  }

  private async showFile(id: string) {
    if (this.api.getFiles()[id]) return;
    const url = await this.images.resolve(id);
    if (!url) return;
    this.api.addFiles([
      {
        id,
        mimeType: "image/png",
        // Any address an image can have. So no bytes are in the editor or in what it exports.
        dataURL: url,
        created: 0,
      } as unknown as BinaryFileData,
    ]);
  }
}

const pointsOf = ({ points }: Fields) =>
  Array.isArray(points) ? points.length : 0;

const hasGrown = (before: BoardElement, now: BoardElement) =>
  now.type !== "freedraw" || pointsOf(now) >= STROKE_GROWTH * pointsOf(before);

/** As Excalidraw finds a diagram in a pasted text, which it would turn into shapes with a package of its own. */
const DIAGRAM =
  /^\s*(?:%%\{.*?\}%%\s*)?(?:flowchart|graph|sequenceDiagram|classDiagram|stateDiagram(?:-v2)?|erDiagram|journey|gantt|pie|quadrantChart|requirementDiagram|gitGraph|C4Context|mindmap|timeline|zenuml|sankey|xychart|block)(?:-beta)?\b/;

type Pasted = Parameters<NonNullable<ExcalidrawProps["onPaste"]>>[0];

/** Gives the pasted images files of this board. What cannot be stored is left out. */
export async function storePasted(
  pasted: Pasted,
  { images, editor }: { images: BoardImages; editor: ExcalidrawEditor },
): Promise<string | null> {
  if (!pasted.elements) return null;
  const elements = structuredClone(
    pasted.elements,
  ) as unknown as (SceneElement & { fileId?: string | null })[];
  const files: Record<string, BinaryFileData> = { ...pasted.files };
  const stored = new Map<string, string | null>();
  let problem: string | null = null;

  async function store(fileId: string): Promise<string | null> {
    const file = files[fileId];
    // Bytes, or a file of this app. Never an address that somebody has put there.
    const url = isFileId(fileId)
      ? await (images.resolveNow ?? images.resolve)(fileId)
      : file?.dataURL.startsWith("data:image/")
        ? file.dataURL
        : null;
    if (!url || !images.store) return null;
    const bytes = await (await fetch(url)).blob();
    const id = await images.store(
      new File([bytes], "Eingefügtes Bild", { type: bytes.type }),
    );
    files[id] = { ...file, id, dataURL: url } as unknown as BinaryFileData;
    return id;
  }

  for (const element of elements) {
    if (element.type !== "image") continue;
    const fileId = element.fileId ?? fileOf(element);
    if (!fileId || (isFileId(fileId) && editor.isOnBoard(fileId))) continue;
    if (!stored.has(fileId)) {
      stored.set(
        fileId,
        await store(fileId).catch((error: Error) => {
          problem = error.message;
          return null;
        }),
      );
      if (!stored.get(fileId)) {
        problem ??= "Ein Bild ließ sich nicht einfügen.";
      }
    }
    element.fileId = stored.get(fileId) ?? null;
  }
  pasted.elements = toScene(
    elements.filter((it) => it.type !== "image" || it.fileId),
  );
  pasted.files = files;
  return problem;
}

/** Keys of what is left out, or of what the browser does itself. */
function isLeftOut({ key, ctrlKey, metaKey, shiftKey }: ReactKeyboardEvent) {
  if (!ctrlKey && !metaKey) return key === "?";
  const letter = key.toLowerCase();
  return ["s", "o", "p", "/"].includes(letter) || (letter === "e" && shiftKey);
}

const isField = (target: EventTarget) =>
  target instanceof Element &&
  target.closest("input, textarea, [contenteditable]") !== null;

const START: ExcalidrawInitialDataState = {
  appState: { currentItemFontFamily: NUNITO, currentItemRoughness: 0 },
};

export function ExcalidrawSurface({
  onReady,
  isWritable,
  autoFocus,
  colorScheme,
  images,
  hidesLink,
  canSetLook = true,
  onOpenLink,
  onNotice,
}: BoardSurfaceProps) {
  const api = useRef<ExcalidrawImperativeAPI>(null);
  const editor = useRef<ExcalidrawEditor>(null);
  const latest = useRef({ onReady, images, hidesLink, canSetLook, onNotice });
  useEffect(() => {
    latest.current = { onReady, images, hidesLink, canSetLook, onNotice };
  });
  const canStore = isWritable && images.store !== undefined;

  // It hands out its interface before it has set up the empty scene. The first change comes after.
  const changed = useCallback(() => {
    if (!api.current) return;
    if (editor.current) return editor.current.changed();
    const { onReady, images, ...options } = latest.current;
    editor.current = new ExcalidrawEditor(api.current, images, options);
    onReady(editor.current);
  }, []);

  /** Drops made by `drop`, which Excalidraw may take. */
  const checked = useRef(new WeakSet<Event>());
  function drop(event: ReactDragEvent) {
    if (checked.current.has(event.nativeEvent)) return;
    // It would open a dropped drawing or library in place of the board.
    event.preventDefault();
    event.stopPropagation();
    const files = [...event.dataTransfer.files];
    if (files.length === 0 || !canStore) return;
    const pictures = files.filter(isBoardImage);
    if (pictures.length < files.length) onNotice(NOT_AN_IMAGE);
    const { target, clientX, clientY } = event;
    pictures.forEach(async (file, n) => {
      const dataTransfer = new DataTransfer();
      dataTransfer.items.add(await withoutScene(file));
      const again = new DragEvent("drop", {
        bubbles: true,
        cancelable: true,
        clientX: clientX + n * 24,
        clientY: clientY + n * 24,
        dataTransfer,
      });
      checked.current.add(again);
      target.dispatchEvent(again);
    });
  }

  return (
    <div
      className="board-surface h-full"
      onDropCapture={drop}
      onKeyDownCapture={(event) => {
        if (!isLeftOut(event) || isField(event.target)) return;
        event.stopPropagation();
        // Everything is saved by itself, and nobody wants the page as a file.
        if (event.key.toLowerCase() === "s") event.preventDefault();
      }}
      onPointerLeave={() => editor.current?.moved(null)}
    >
      <Excalidraw
        excalidrawAPI={(it) => {
          api.current = it;
        }}
        initialData={START}
        onChange={changed}
        onPointerUpdate={({ pointer: { x, y } }) =>
          editor.current?.moved({ x, y })
        }
        viewModeEnabled={!isWritable}
        theme={colorScheme}
        langCode="de-DE"
        autoFocus={autoFocus}
        // No tools that ask a service, and nobody else's pages in a frame.
        aiEnabled={false}
        validateEmbeddable={false}
        generateIdForFile={async (file) => {
          const { images } = latest.current;
          if (!images.store) throw new Error(NOT_AN_IMAGE);
          return images.store(file);
        }}
        onPaste={async (pasted) => {
          if (pasted.text && DIAGRAM.test(pasted.text)) {
            // As the text it is.
            const text = {
              type: "text",
              x: 0,
              y: 0,
              text: pasted.text,
              fontFamily: NUNITO,
            };
            pasted.elements = [text] as unknown as typeof pasted.elements;
            pasted.programmaticAPI = true;
          } else if (editor.current) {
            const { images } = latest.current;
            const context = { images, editor: editor.current };
            const problem = await storePasted(pasted, context);
            if (problem) onNotice(problem);
          }
          return true;
        }}
        onLinkOpen={({ link }, event) => {
          event.preventDefault();
          if (isAllowedUrl(link) && !hidesLink?.(link)) onOpenLink(link);
        }}
        UIOptions={{
          tools: { image: canStore },
          canvasActions: {
            clearCanvas: false,
            export: false,
            loadScene: false,
            saveAsImage: false,
            saveToActiveFile: false,
            toggleTheme: false,
          },
        }}
      >
        <MainMenu>
          <MainMenu.DefaultItems.SearchMenu />
          {isWritable && canSetLook && (
            <MainMenu.DefaultItems.ChangeCanvasBackground />
          )}
        </MainMenu>
      </Excalidraw>
    </div>
  );
}
