"use client";

import type { Editor, Extension } from "@tiptap/core";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import type * as Y from "yjs";
import { MAX_BLOCKS } from "@/lib/pages/format/limits";
import type { SchemaName } from "@/lib/pages/format/validate";
import {
  openPageZone,
  takeDrops,
  type OpenPageTarget,
} from "../embed/open-page";
import type { Lock } from "../lock-people";
import { useMedia } from "../use-media";
import { AgentMarks } from "./agent-marks";
import { BlockHandle, BlockMenu } from "./block-handle";
import { CalloutMenu } from "./callout-menu";
import { AppSheet, type AppSource } from "./apps/sheet";
import type { BaseSource } from "./bases/live";
import { NewBaseSheet } from "./bases/new-sheet";
import { PartSheet } from "./bases/part-sheet";
import { BaseSheet } from "./bases/sheet";
import { embedding, newBases } from "./boards/open";
import { BoardSheet, type BoardSource } from "./boards/sheet";
import type { ShownBoards } from "./boards/shown";
import { createPageEditor } from "./create-editor";
import { insertDrop, locateDrop, takeBackDrop } from "./drops";
import type { FilesConfig } from "./files/plugin";
import { ImageSheet } from "./files/image-sheet";
import { FilesSheet } from "./files/sheet";
import type { FileStates } from "./files/states";
import { keepFilesOut } from "./files/keep-out";
import { FormatBar } from "./format-bar";
import type { Refusal } from "./limits";
import { LinkMenu } from "./links/link-menu";
import { LinkPreviews, type PreviewSource } from "./links/previews";
import type { SearchPeople } from "./mention-field";
import { MentionMenu, type MentionStyle } from "./mention-menu";
import { pageTools } from "./page-tools";
import type { Presence } from "./presence";
import { remoteCursors } from "./remote-cursors";
import { SlashMenu } from "./slash-menu";
import { TableHandles } from "./table-handles";
import { references, type FindTargets } from "./reference";
import { ReferenceMenu } from "./reference-menu";
import { PageTitles, type LoadTitles } from "./titles";
import { TOUCH, TouchBar } from "./touch-bar";

const REFUSED: Partial<Record<Refusal, string>> = {
  too_many_blocks: `Ein Text hat höchstens ${MAX_BLOCKS.toLocaleString("de-DE")} Bausteine.`,
  too_deep: "Tiefer lassen sich Bausteine nicht verschachteln.",
  paragraph_too_complex:
    "Dieser Absatz hat zu viele Auszeichnungen. Teile ihn auf.",
  change_too_large:
    "Das ist zu viel auf einmal. Füge es in kleineren Teilen ein.",
};
const NOT_POSSIBLE = "Das geht an dieser Stelle nicht.";

export type DropsConfig = Pick<
  OpenPageTarget,
  "pageId" | "workspaceId" | "isSaved"
>;

/** What the text is called where it is shown. Stays the same one. */
export type AreaWords = {
  /** For a screen reader. */
  field: string;
  /** Invites to write as long as there is nothing. */
  hint?: string;
  toolbar: string;
  /** Where another sentence says it better. */
  refused?: Partial<Record<Refusal, string>>;
};

/**
 * The text to write in with all of its tools. It knows nothing of where the document comes from or goes to, so one
 * that is only in this browser will do.
 */
export function EditorArea({
  doc,
  presence,
  schema,
  words,
  limit,
  files,
  fileStates,
  boards,
  drops,
  shownBoards,
  bases,
  apps,
  isWritable,
  lock = null,
  loadTitles,
  findTargets,
  previews,
  mentions,
  mentionStyle = "object",
  agentMessage,
  onChange,
  onNotice,
  onCannotShow,
}: {
  doc: Y.Doc;
  /** Who else has it open. */
  presence?: Presence;
  schema: SchemaName;
  words: AreaWords;
  /** One more limit, see `textLimit`. Stays the same one. */
  limit?: (onRefused: (code: Refusal) => void) => Extension;
  /** Stays the same one. Without it no files can be attached. */
  files?: FilesConfig;
  /** Of the files that the text shows. Stays the same one. */
  fileStates?: FileStates;
  /** With it a board can be embedded. */
  boards?: BoardSource;
  /** With it the frame of the app can put something between the blocks. Stays the same one. */
  drops?: DropsConfig;
  /** Hears of the boards that the text shows. Stays the same one. */
  shownBoards?: ShownBoards;
  /** With it a base can be embedded, and shows its entries. Stays the same one. */
  bases?: BaseSource;
  /** The same for an app. */
  apps?: AppSource;
  isWritable: boolean;
  /** Told to who drops something on it. */
  lock?: Lock | null;
  loadTitles: LoadTitles;
  /** With it a reference can be inserted. */
  findTargets?: FindTargets;
  /** With it foreign addresses show their previews. */
  previews?: PreviewSource;
  /** With it "@" offers people to mention. */
  mentions?: SearchPeople;
  mentionStyle?: MentionStyle;
  agentMessage?: string;
  /** Also once in the beginning. */
  onChange?: (editor: Editor) => void;
  /** Tells the author something about the last change. */
  onNotice: (message: string) => void;
  /** It has something that no editor can show. It keeps all of that, but cannot be changed here. */
  onCannotShow: () => void;
}) {
  const isTouch = useMedia(TOUCH);
  const area = useRef<HTMLDivElement>(null);
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<Editor>(null);
  /** The same for the menus, once it is ready. */
  const [ready, setReady] = useState<Editor | null>(null);
  /** Counts the editors that could not show the text, but a new one can. */
  const [round, setRound] = useState(0);

  const load = useEffectEvent(loadTitles);
  const canRefer = findTargets !== undefined;
  const canEmbed = [boards, bases, apps].some(Boolean);
  const loadPreviews = useEffectEvent(
    async (addresses: string[]) => (await previews?.load(addresses)) ?? [],
  );
  const requestPreview = useEffectEvent(
    async (address: string, reload: boolean) =>
      (await previews?.request(address, reload)) ?? {
        status: "not_found" as const,
      },
  );
  const notice = useEffectEvent(onNotice);
  const cannotShow = useEffectEvent(onCannotShow);
  const change = useEffectEvent((changed: Editor) => onChange?.(changed));

  useEffect(() => {
    const titles = new PageTitles((targets) => load(targets));
    const linkPreviews = new LinkPreviews({
      load: (addresses) => loadPreviews(addresses),
      request: (address, reload) => requestPreview(address, reload),
    });
    const refuse = (code: Refusal) =>
      notice({ ...REFUSED, ...words.refused }[code] ?? NOT_POSSIBLE);
    const created = createPageEditor({
      element: host.current!,
      document: doc,
      schema,
      label: words.field,
      hint: words.hint,
      titles,
      fileStates,
      previews: linkPreviews,
      boards: shownBoards,
      bases: bases?.blocks,
      apps: apps?.blocks,
      extensions: [
        ...pageTools({
          schema,
          titles,
          files,
          previews: linkPreviews,
          onNotice: (it) => notice(it),
        }),
        ...(canRefer ? [references] : []),
        ...(canEmbed ? [embedding] : []),
        ...(bases?.canCreate ? [newBases] : []),
        ...(limit ? [limit(refuse)] : []),
        ...(presence ? [remoteCursors(presence)] : []),
      ],
      onRefused: refuse,
      onUnknown: (canRetry) => {
        if (canRetry) setRound((count) => count + 1);
        else cannotShow();
      },
      onChange(changed) {
        setReady(changed);
        change(changed);
      },
    });
    editor.current = created;
    return () => {
      setReady(null);
      created.destroy();
      editor.current = null;
    };
  }, [
    doc,
    presence,
    round,
    schema,
    words,
    limit,
    files,
    fileStates,
    shownBoards,
    bases,
    apps,
    canRefer,
    canEmbed,
  ]);

  useEffect(() => {
    editor.current?.setEditable(isWritable, false);
    editor.current?.view.dom.setAttribute("aria-readonly", String(!isWritable));
  }, [
    isWritable,
    doc,
    presence,
    round,
    schema,
    words,
    limit,
    files,
    fileStates,
    shownBoards,
    bases,
    apps,
    canRefer,
    canEmbed,
  ]);

  useEffect(() => {
    if (!ready || !(isWritable || lock) || !drops) return;
    const { view } = ready;
    return takeDrops({
      ...drops,
      lock,
      locate: (kind, point) => locateDrop(view, kind, point),
      insert: (object, place) => insertDrop(view, object, place),
      takeBack: (object, blocks) => takeBackDrop(view, object, blocks),
    });
  }, [ready, isWritable, lock, drops]);

  return (
    <div
      ref={area}
      {...(drops && openPageZone(drops.pageId))}
      className="relative"
      {...keepFilesOut}
      onKeyDown={(event) => {
        // It has closed something in the text, and must not close the sheet around it, too.
        if (event.key === "Escape" && event.defaultPrevented) {
          event.stopPropagation();
        }
      }}
    >
      {ready && isWritable && (
        <>
          <BlockHandle editor={ready} area={area} />
          {/* Before the other bars: with Alt+F10 each of them comes first. */}
          <TableHandles
            editor={ready}
            area={area}
            isTouch={isTouch}
            onNotice={onNotice}
          />
        </>
      )}
      <div ref={host} />
      {ready && presence && (
        <AgentMarks
          editor={ready}
          presence={presence}
          area={area}
          message={agentMessage}
        />
      )}
      {ready && isWritable && (
        <>
          <SlashMenu editor={ready} />
          <CalloutMenu editor={ready} />
          <LinkMenu editor={ready} />
          <FilesSheet editor={ready} />
          <ImageSheet editor={ready} />
          {boards && <BoardSheet editor={ready} source={boards} />}
          {bases && <BaseSheet editor={ready} source={bases} />}
          {bases && <PartSheet editor={ready} source={bases} />}
          {apps && <AppSheet editor={ready} source={apps} />}
          {bases && <NewBaseSheet editor={ready} pageId={bases.pageId} />}
          {findTargets && <ReferenceMenu editor={ready} find={findTargets} />}
          {mentions && (
            <MentionMenu
              editor={ready}
              search={mentions}
              style={mentionStyle}
            />
          )}
          {isTouch ? (
            <TouchBar
              editor={ready}
              label={words.toolbar}
              isLast={schema === "page"}
              onNotice={onNotice}
            />
          ) : (
            <>
              <BlockMenu editor={ready} />
              <FormatBar editor={ready} onNotice={onNotice} />
            </>
          )}
        </>
      )}
    </div>
  );
}
