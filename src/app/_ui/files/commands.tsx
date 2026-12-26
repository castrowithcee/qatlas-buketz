"use client";

import { useRouter } from "next/navigation";
import {
  createContext,
  startTransition,
  useContext,
  useEffect,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";
import { NO_ANSWER } from "@/app/(app)/workspaces/[id]/projekte/[projectId]/aufgaben/detail/use-send";
import { fileFolderPath, filePath } from "@/lib/auth/routes";
import { EmbedSheet } from "../embed/embed-sheet";
import { Notice } from "../form";
import { offerUndo } from "../undo";
import { UploadList } from "../uploads/upload-list";
import {
  hasFiles,
  placeFilesUrl,
  removeUpload,
  startUpload,
  useUploads,
  type Upload,
} from "../uploads/uploads";
import { fileAction, type FileAnswer, type FileRequest } from "./actions";
import {
  DeleteSheet,
  DropSheet,
  FolderSheet,
  MoveSheet,
  UploadSheet,
} from "./sheets";
import { placeOf, type FilePlace, type Spot, type Subject } from "./subject";

type Usages = Extract<FileAnswer, { status: "usages" }>;
type Preview = Extract<FileAnswer, { status: "preview" | "copy" }>;

type Commands = {
  workspaceId: string;
  /** The place whose files the address shows, null for those of the whole workspace. */
  shown: FilePlace | null;
  /** Where something new goes; null at the top of the workspace, which has no place of its own. */
  home: Spot | null;
  /** The places that take files from the account. */
  places: FilePlace[];
  canEdit: (subject: Subject) => boolean;
  hrefOf: (subject: Subject) => string;
  renaming: { id: string; name: string; base: string | number } | null;
  rename: (subject: Subject) => void;
  saveName: (subject: Subject, name: string) => Promise<string | void>;
  stopRenaming: () => void;
  /** Without what was confirmed it asks when the file is in use. */
  remove: (subject: Subject, seen?: string) => Promise<FileAnswer>;
  askWhere: (subject: Subject) => void;
  /** Which page is to show a file. */
  askPage: (subject: Subject) => void;
  /** Without what was confirmed it answers with a preview when that changes who sees them. */
  move: (subjects: Subject[], to: Spot, seen?: string) => Promise<FileAnswer>;
  previewMove: (subjects: Subject[], to: Spot) => Promise<FileAnswer>;
  /** Leaves them where they are. */
  copy: (subjects: Subject[], to: Spot) => Promise<FileAnswer>;
  /** Moves what was dropped, and asks before when that changes who sees it. Undefined: it is gone. */
  drop: (subject: Subject | undefined, to: Spot) => Promise<void>;
  addFolder: (spot: Spot) => void;
  saveFolder: (spot: Spot, name: string) => Promise<FileAnswer>;
  /** Opens the choice of files on the device. */
  chooseFiles: (spot: Spot) => void;
  chooseVersion: (subject: Subject) => void;
  upload: (files: File[], spot: Spot) => void;
  /** Asks for the place first. */
  askUpload: (files: File[]) => void;
  say: (error: string) => void;
  message: { tone: "info" | "error"; text: string } | null;
  uploads: Pick<
    ComponentProps<typeof UploadList>,
    "scope" | "uploads" | "settled"
  >;
};
const Context = createContext<Commands | null>(null);

export function useFileCommands(): Commands {
  const value = useContext(Context);
  if (!value) throw new Error("outside of FileCommands");
  return value;
}

const send = (request: FileRequest): Promise<FileAnswer> =>
  new Promise((resolve) =>
    startTransition(async () =>
      resolve(
        await fileAction(request).catch(() => ({
          status: "refused" as const,
          message: NO_ANSWER,
        })),
      ),
    ),
  );

const itemOf = ({ kind, id }: Subject) => ({ kind, id });
const spotOf = ({ place: { kind, id }, folderId }: Spot) => ({
  kind,
  id,
  folderId,
});
const namesOf = (subjects: Subject[]) =>
  subjects.length === 1
    ? `„${subjects[0]!.name}“`
    : `${subjects.length} Einträge`;
const extensionOf = (name: string) =>
  /\.[^.]+$/.exec(name)?.[0].toLowerCase() ?? "";

/** How long a row that goes may take, before the focus stays where it is. */
const FOCUS_WAIT_MS = 5_000;

/**
 * What can be done with the files and folders shown in it. Sheets, messages and what a name is based
 * on live here and not in the rows, which come and go with every refresh.
 */
export function FileCommands({
  accountId,
  workspaceId,
  shown,
  home,
  current,
  places,
  maxBytes,
  children,
}: Pick<Commands, "workspaceId" | "shown" | "home" | "places"> & {
  accountId: string;
  /** The file or folder of the address. */
  current: Subject | null;
  /** The largest file that can be uploaded. */
  maxBytes: number;
  children: ReactNode;
}) {
  const router = useRouter();
  const [renaming, setRenaming] = useState<Commands["renaming"]>(null);
  const [sheet, setSheet] = useState<
    | { name: "folder"; spot: Spot }
    | { name: "move"; subjects: Subject[] }
    | { name: "embed"; subject: Subject }
    | { name: "drop"; subject: Subject; to: Spot; asked: Preview }
    | { name: "upload"; files: File[] }
    | { name: "remove"; subject: Subject; asked: Usages }
    | null
  >(null);
  const [message, setMessage] = useState<
    (NonNullable<Commands["message"]> & { uploaded?: number }) | null
  >(null);
  const files = useRef<HTMLInputElement>(null);
  const version = useRef<HTMLInputElement>(null);
  const spot = useRef<Spot>(null);
  const versioned = useRef<Subject>(null);
  const root = useRef<HTMLDivElement>(null);
  const focusUntil = useRef(0);
  const scope = [
    accountId,
    "files",
    workspaceId,
    home?.place.id ?? "",
    home?.folderId ?? "",
  ].join(":");
  const uploads = useUploads(scope);

  // The row whose menu had the focus is gone.
  useEffect(() => {
    if (
      Date.now() < focusUntil.current &&
      document.activeElement === document.body
    ) {
      root.current!.focus({ preventScroll: true });
    }
  });

  // What is dropped beside a target would replace the page with the file.
  useEffect(() => {
    const refuseFiles = (event: DragEvent) => {
      if (!hasFiles(event) || event.defaultPrevented) return;
      event.preventDefault();
      event.dataTransfer!.dropEffect = "none";
    };
    window.addEventListener("dragover", refuseFiles);
    window.addEventListener("drop", refuseFiles);
    return () => {
      window.removeEventListener("dragover", refuseFiles);
      window.removeEventListener("drop", refuseFiles);
    };
  }, []);

  const pathIn = (place: FilePlace | null, { kind, id }: Subject) =>
    kind === "file"
      ? filePath(workspaceId, place, id)
      : fileFolderPath(workspaceId, place, id);
  const above = ({ folderId }: Subject) =>
    fileFolderPath(workspaceId, shown, folderId);
  const say = (text: string) => setMessage({ tone: "error", text });
  const refuse = (answer: FileAnswer) => {
    if (answer.status !== "refused") return;
    focusUntil.current = Date.now() + FOCUS_WAIT_MS;
    say(answer.message);
  };

  const removeNow: Commands["remove"] = async (subject, seen) => {
    setMessage(null);
    const isOpen = current?.id === subject.id;
    const answer = await send({
      intent: "remove",
      item: itemOf(subject),
      ...(seen !== undefined && { seen }),
      ...(isOpen && { leaves: true }),
    });
    if (answer.status !== "done") return answer;
    setSheet(null);
    focusUntil.current = Date.now() + FOCUS_WAIT_MS;
    if (isOpen) router.replace(above(subject));
    const { name, id } = subject;
    const { folder } = answer;
    offerUndo({
      text: folder ? `Ordner „${name}“ gelöscht.` : `„${name}“ gelöscht.`,
      undo: async () => {
        const back = await send(
          folder
            ? { intent: "folder", name, ...folder }
            : { intent: "restore", ids: [id] },
        );
        return back.status === "refused"
          ? { ok: false, message: back.message }
          : { ok: true, message: `„${name}“ ist wiederhergestellt.` };
      },
    });
    return answer;
  };

  const move: Commands["move"] = async (subjects, to, seen) => {
    setMessage(null);
    const open = subjects.find(({ id }) => id === current?.id);
    // In the whole workspace the address stays the same.
    const from = open && shown && pathIn(shown, open);
    const there = open && shown && pathIn(to.place, open);
    const answer = await send({
      intent: "move",
      items: subjects.map(itemOf),
      target: spotOf(to),
      ...(seen !== undefined && { seen }),
      ...(from !== there && { leaves: true }),
    });
    if (answer.status !== "done") return answer;
    setSheet(null);
    focusUntil.current = Date.now() + FOCUS_WAIT_MS;
    if (there && from !== there) router.replace(there);
    const what = namesOf(subjects);
    const where =
      to.folderName ?? (shown?.id === to.place.id ? null : to.place.name);
    offerUndo({
      text: `${what} ${where === null ? "" : `nach „${where}“ `}verschoben.`,
      undo: async () => {
        const isThere =
          !!from && from !== there && window.location.pathname === there;
        const back = await send({
          intent: "back",
          items: answer.moved!,
          target: spotOf(to),
          ...(isThere && { leaves: true }),
        });
        if (back.status === "refused") {
          return { ok: false, message: back.message };
        }
        if (isThere) router.replace(from);
        return {
          ok: true,
          message: `${what} ${subjects.length === 1 ? "liegt" : "liegen"} wieder an der alten Stelle.`,
        };
      },
    });
    return answer;
  };

  const settledAt = (what: string) => (upload: Upload) => {
    removeUpload(scope, upload.key);
    router.refresh();
    setMessage((before) => {
      const uploaded = (before?.uploaded ?? 0) + 1;
      return {
        tone: "info",
        uploaded,
        text: uploaded === 1 ? what : `${uploaded} Dateien hochgeladen.`,
      };
    });
  };

  function upload(
    chosen: Iterable<File>,
    { place, folderId, folderName }: Spot,
  ) {
    setMessage(null);
    setSheet(null);
    const url = `${placeFilesUrl(place)}${folderId ? `?folder=${folderId}` : ""}`;
    for (const file of chosen) {
      const settled = settledAt(
        `„${file.name}“ in „${folderName ?? place.name}“ hochgeladen.`,
      );
      startUpload(scope, url, file, settled, maxBytes);
    }
  }

  function uploadVersion(file: File, { id, name, version: of }: Subject) {
    setMessage(null);
    const extension = extensionOf(file.name);
    // The name stays, but one that ends for another kind of file would no longer open.
    const renamed =
      extension === extensionOf(name)
        ? ""
        : `?name=${encodeURIComponent(file.name)}`;
    startUpload(
      scope,
      `/api/v1/files/${id}/versions${renamed}`,
      file,
      settledAt(`Neue Version von „${name}“ hochgeladen.`),
      maxBytes,
      "Diese Datei gibt es nicht mehr.",
      { of, name },
    );
  }

  const commands: Commands = {
    workspaceId,
    shown,
    home,
    places,
    canEdit: (subject) => places.some(({ id }) => id === placeOf(subject).id),
    hrefOf: (subject) => pathIn(shown, subject),
    renaming,
    rename: ({ kind, id, name, version: number }) => {
      setMessage(null);
      setRenaming({ id, name, base: kind === "file" ? name : number });
    },
    saveName: async (subject, name) => {
      const answer = await send({
        intent: "rename",
        item: itemOf(subject),
        name,
        base: renaming!.base,
      });
      if (answer.status !== "refused") return;
      const { base } = answer;
      if (base !== undefined) setRenaming((now) => now && { ...now, base });
      return answer.message;
    },
    stopRenaming: () => setRenaming(null),
    remove: async (subject, seen) => {
      const answer = await removeNow(subject, seen);
      // The sheet shows what comes of it itself.
      if (seen === undefined) {
        refuse(answer);
        if (answer.status === "usages") {
          setSheet({ name: "remove", subject, asked: answer });
        }
      }
      return answer;
    },
    askWhere: (subject) => {
      setMessage(null);
      setSheet({ name: "move", subjects: [subject] });
    },
    askPage: (subject) => {
      setMessage(null);
      setSheet({ name: "embed", subject });
    },
    move,
    previewMove: (subjects, to) =>
      send({
        intent: "preview",
        items: subjects.map(itemOf),
        target: spotOf(to),
      }),
    copy: async (subjects, to) => {
      setMessage(null);
      const answer = await send({
        intent: "copy",
        items: subjects.map(itemOf),
        target: spotOf(to),
      });
      if (answer.status !== "done") return answer;
      setSheet(null);
      const { skipped = 0 } = answer;
      const missing =
        skipped === 0
          ? ""
          : ` ${skipped === 1 ? "1 Datei fehlt" : `${skipped} Dateien fehlen`} darin, weil der Virenscan sie noch nicht freigegeben hat.`;
      setMessage({
        tone: "info",
        text: `${namesOf(subjects)} nach „${to.folderName ?? to.place.name}“ kopiert.${missing}`,
      });
      return answer;
    },
    drop: async (subject, to) => {
      if (!subject) {
        say("Das gibt es hier nicht mehr. Nichts wurde verschoben.");
        return router.refresh();
      }
      const answer = await move([subject], to);
      refuse(answer);
      if (answer.status === "preview" || answer.status === "copy") {
        setSheet({ name: "drop", subject, to, asked: answer });
      }
    },
    addFolder: (where) => {
      setMessage(null);
      setSheet({ name: "folder", spot: where });
    },
    saveFolder: async ({ place, folderId }, name) => {
      const { kind, id } = place;
      const answer = await send({
        intent: "folder",
        place: { kind, id },
        parentId: folderId,
        name,
      });
      if (answer.status === "done") {
        setSheet(null);
        setMessage({ tone: "info", text: `Ordner „${name}“ angelegt.` });
      }
      return answer;
    },
    chooseFiles: (where) => {
      spot.current = where;
      files.current!.click();
    },
    chooseVersion: (subject) => {
      versioned.current = subject;
      version.current!.click();
    },
    upload,
    askUpload: (chosen) => {
      setMessage(null);
      setSheet({ name: "upload", files: chosen });
    },
    say,
    message,
    uploads: {
      scope,
      uploads,
      settled: (upload) => {
        if (upload) settledAt(`„${upload.name}“ hochgeladen.`)(upload);
        else router.refresh();
      },
    },
  };

  return (
    <div ref={root} tabIndex={-1} className="min-w-0 outline-none">
      {/* Without accept, so that a phone offers camera, photo library and files. */}
      <input
        ref={files}
        type="file"
        multiple
        hidden
        aria-label="Dateien zum Hochladen"
        onChange={(event) => {
          if (spot.current) upload(event.target.files ?? [], spot.current);
          // The same file can be chosen again.
          event.target.value = "";
        }}
      />
      <input
        ref={version}
        type="file"
        hidden
        aria-label="Neue Version zum Hochladen"
        onChange={(event) => {
          const [file] = event.target.files ?? [];
          if (file && versioned.current) uploadVersion(file, versioned.current);
          event.target.value = "";
        }}
      />
      <Context value={commands}>
        {children}
        {sheet?.name === "folder" && (
          <FolderSheet spot={sheet.spot} onClose={() => setSheet(null)} />
        )}
        {sheet?.name === "move" && (
          <MoveSheet subjects={sheet.subjects} onClose={() => setSheet(null)} />
        )}
        {sheet?.name === "embed" && (
          <EmbedSheet
            workspaceId={workspaceId}
            object={{ ...sheet.subject, kind: "file" }}
            onClose={() => setSheet(null)}
          />
        )}
        {sheet?.name === "drop" && (
          <DropSheet {...sheet} onClose={() => setSheet(null)} />
        )}
        {sheet?.name === "upload" && (
          <UploadSheet files={sheet.files} onClose={() => setSheet(null)} />
        )}
        {sheet?.name === "remove" && (
          <DeleteSheet
            subject={sheet.subject}
            asked={sheet.asked}
            onClose={() => setSheet(null)}
          />
        )}
      </Context>
    </div>
  );
}

/** What came of the last command, and the running uploads. */
export function FileMessages() {
  const { message, uploads } = useFileCommands();
  return (
    <>
      <div role="status" className="text-sm wrap-anywhere empty:hidden">
        {message?.tone === "info" && message.text}
      </div>
      {message?.tone === "error" && (
        <Notice tone="error">{message.text}</Notice>
      )}
      <UploadList {...uploads} />
    </>
  );
}
