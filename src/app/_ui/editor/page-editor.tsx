"use client";

import type { Editor } from "@tiptap/core";
import { useRouter } from "next/navigation";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { authClient } from "@/lib/auth/client";
import type { Heading } from "@/lib/pages/format/html";
import { MAX_BLOCKS } from "@/lib/pages/format/limits";
import { Button } from "../button";
import type { PageDisplay } from "../editable-page";
import { Notice } from "../form";
import { Outline } from "../page-outline";
import { SaveLook } from "../save-state";
import { useMedia } from "../use-media";
import { loadTitlesAction } from "./actions";
import { AgentMarks } from "./agent-marks";
import { BlockHandle, BlockMenu } from "./block-handle";
import { createPageEditor } from "./create-editor";
import { FormatBar } from "./format-bar";
import { countBlocks, type Refusal } from "./limits";
import {
  openPageSession,
  type PageEnd,
  type PageSession,
  type PageState,
} from "./page-session";
import { pageTools } from "./page-tools";
import { People } from "./people";
import { remoteCursors } from "./remote-cursors";
import { SlashMenu } from "./slash-menu";
import { PageTitles } from "./titles";
import { TOUCH, TouchBar } from "./touch-bar";

export type PageEditorProps = {
  accountId: string;
  placeId: string;
  pageId: string;
  onDisplay: (display: PageDisplay) => void;
};

const CLOSED: PageState = {
  doc: null,
  presence: null,
  save: "confirmed",
  isOffline: false,
  end: null,
};

/** The page is open as long as somebody listens. */
function sessionStore(options: Parameters<typeof openPageSession>[0]) {
  let session: PageSession | null = null;
  return {
    getState: () => session?.getState() ?? CLOSED,
    subscribe(listener: () => void) {
      const opened = openPageSession(options);
      session = opened;
      opened.subscribe(listener);
      return () => {
        session = null;
        opened.release();
      };
    },
    retry: () => session?.retry(),
  };
}

/** From here on the author is told how much room is left. */
const MANY_BLOCKS = 0.8 * MAX_BLOCKS;

const END: Record<PageEnd, string> = {
  read_only: "Du darfst diese Seite nur noch lesen.",
  gone: "Diese Seite gibt es nicht mehr, oder du darfst sie nicht mehr sehen.",
  signed_out: "Du bist abgemeldet und kannst hier gerade nicht schreiben.",
  full: "Gerade haben zu viele Personen Seiten zum Schreiben offen. Du kannst die Seite lesen.",
  outdated:
    "Buketz wurde aktualisiert. Lade die Seite neu, um weiterzuschreiben.",
  newer_page:
    "Diese Seite wurde mit einer neueren Version von Buketz geschrieben. Du kannst sie nur lesen.",
};
const OWN_TEXT =
  " Was du geschrieben hast, liegt auf diesem Gerät und geht nicht verloren.";

const REFUSED: Partial<Record<Refusal, string>> = {
  too_many_blocks: `Eine Seite hat höchstens ${MAX_BLOCKS.toLocaleString("de-DE")} Bausteine. Lege für mehr eine weitere Seite an.`,
  too_deep: "Tiefer lassen sich Bausteine nicht verschachteln.",
  paragraph_too_complex:
    "Dieser Absatz hat zu viele Auszeichnungen. Teile ihn auf.",
  change_too_large:
    "Das ist zu viel auf einmal. Füge es in kleineren Teilen ein.",
};
const NOT_POSSIBLE = "Das geht an dieser Stelle nicht.";

async function whoAmI(): Promise<string | null> {
  const { data, error } = await authClient.getSession();
  if (error) throw new Error("No answer");
  return data?.user.id ?? null;
}

function headingsOf(editor: Editor): Heading[] {
  const headings: Heading[] = [];
  editor.state.doc.descendants((node) => {
    const { id, level } = node.attrs;
    const text = node.textContent.trim();
    if (node.type.name === "heading" && id && text) {
      headings.push({ id: `block-${id}`, level, text });
    }
    return !node.isTextblock && !node.isAtom;
  });
  return headings;
}

/** The page to write in, with everything to be told about how it is stored. */
export function PageEditor({
  accountId,
  placeId,
  pageId,
  onDisplay,
}: PageEditorProps) {
  const router = useRouter();
  const store = useMemo(
    () => sessionStore({ accountId, placeId, pageId, whoAmI }),
    [accountId, placeId, pageId],
  );
  const { doc, presence, save, isOffline, end } = useSyncExternalStore(
    store.subscribe,
    store.getState,
  );

  const isTouch = useMedia(TOUCH);
  const area = useRef<HTMLDivElement>(null);
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<Editor>(null);
  /** The same for the menus, once it is ready. */
  const [ready, setReady] = useState<Editor | null>(null);
  /** Counts the editors that could not show the page, but a new one can. */
  const [round, setRound] = useState(0);
  const [cannotShow, setCannotShow] = useState(false);
  const [headings, setHeadings] = useState<Heading[]>([]);
  const [blocks, setBlocks] = useState(0);
  const [refusal, setRefusal] = useState("");

  useEffect(() => {
    if (!doc || !presence || cannotShow) return;
    let isGone = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const titles = new PageTitles((targets) =>
      loadTitlesAction(pageId, targets),
    );
    const created = createPageEditor({
      element: host.current!,
      document: doc,
      titles,
      extensions: [
        ...pageTools({ titles, onNotice: setRefusal }),
        remoteCursors(presence),
      ],
      onRefused: (code) => setRefusal(REFUSED[code] ?? NOT_POSSIBLE),
      onUnknown: (canRetry) => {
        if (canRetry) setRound((count) => count + 1);
        else setCannotShow(true);
      },
      onChange(changed) {
        setReady(changed);
        setRefusal("");
        clearTimeout(timer);
        timer = setTimeout(() => {
          if (isGone) return;
          setBlocks(countBlocks(changed.state.doc));
          const now = headingsOf(changed);
          setHeadings((before) =>
            JSON.stringify(before) === JSON.stringify(now) ? before : now,
          );
        }, 300);
      },
    });
    editor.current = created;
    return () => {
      isGone = true;
      clearTimeout(timer);
      setReady(null);
      created.destroy();
      editor.current = null;
    };
  }, [doc, presence, round, cannotShow, pageId]);

  // Without a connection writing goes on, but not once it is known that it cannot be stored.
  const isWritable = end === null;
  useEffect(() => {
    editor.current?.setEditable(isWritable, false);
  }, [isWritable, doc, round, cannotShow]);

  const isShown = doc !== null && !cannotShow;
  const display = end === "gone" ? "nothing" : isShown ? "editor" : "html";
  useEffect(() => {
    onDisplay(display);
    return () => onDisplay("html");
  }, [display, onDisplay]);

  // The server knows better than this page what the account still may see and do.
  const isLost = end === "gone" || end === "read_only";
  useEffect(() => {
    if (isLost) router.refresh();
  }, [isLost, router]);

  const hasOwnText = save === "local" || save === "saving";
  return (
    <div className="flex min-w-0 flex-col gap-2">
      {/* Stays in view on a long page. */}
      <div className="bg-bg sticky top-0 z-10 flex min-h-11 items-center gap-2 py-1">
        {end !== "gone" && <SaveLook state={save} />}
        {isShown && presence && <People presence={presence} />}
        {/* Over the text, which would jump otherwise, and gone with the next change. */}
        {refusal && (
          <div className="absolute inset-x-0 top-full">
            <Notice tone="error">{refusal}</Notice>
          </div>
        )}
      </div>
      <div role="status" className="empty:hidden">
        {end ? (
          <div className="border-control rounded-box flex flex-wrap items-center gap-2 border p-3 text-sm">
            <p className="min-w-0 flex-1 basis-60">
              {END[end]}
              {hasOwnText && OWN_TEXT}
            </p>
            {["full", "read_only", "signed_out"].includes(end) && (
              <Button onClick={store.retry}>Erneut versuchen</Button>
            )}
            {end === "outdated" && (
              <Button onClick={() => window.location.reload()}>
                Neu laden
              </Button>
            )}
          </div>
        ) : isOffline && save !== "failed" ? (
          <p className="border-control rounded-box border p-3 text-sm">
            {isShown
              ? "Keine Verbindung zum Speichern. Du kannst weiterschreiben. Dein Text liegt auf diesem Gerät und wird gespeichert, sobald die Verbindung wieder da ist."
              : `Du kannst die Seite lesen, aber gerade nicht schreiben. Sobald die Verbindung da ist, geht es von selbst weiter.${hasOwnText ? OWN_TEXT : ""}`}
          </p>
        ) : cannotShow ? (
          <p className="border-control rounded-box border p-3 text-sm">
            Diese Seite enthält Bausteine, die sich hier nicht bearbeiten
            lassen. Du kannst sie lesen.
          </p>
        ) : null}
      </div>
      {save === "failed" && (
        <Notice tone="error">
          Dein Text ist nur in diesem Fenster und noch nicht gespeichert. Lass
          es offen, bis die Verbindung wieder da ist.
        </Notice>
      )}
      {isShown && blocks >= MANY_BLOCKS && (
        <Notice>
          Diese Seite hat {blocks.toLocaleString("de-DE")} von höchstens{" "}
          {MAX_BLOCKS.toLocaleString("de-DE")} Bausteinen.
        </Notice>
      )}
      {isShown && <Outline headings={headings} />}
      <div ref={area} className="relative" hidden={!isShown}>
        {ready && isShown && isWritable && (
          <BlockHandle editor={ready} area={area} />
        )}
        <div ref={host} />
        {ready && isShown && presence && (
          <AgentMarks editor={ready} presence={presence} area={area} />
        )}
        {ready && isShown && isWritable && (
          <>
            <SlashMenu editor={ready} />
            {isTouch ? (
              <TouchBar editor={ready} />
            ) : (
              <>
                <BlockMenu editor={ready} />
                <FormatBar editor={ready} />
              </>
            )}
          </>
        )}
      </div>
    </div>
  );
}
