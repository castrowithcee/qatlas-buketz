/**
 * Attaching files: a placeholder as a decoration while the upload runs, and the block only with its
 * result. Each place moves with what is written here and by others.
 */

import { Plugin, PluginKey, type EditorState } from "@tiptap/pm/state";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";
import {
  absolutePositionToRelativePosition,
  relativePositionToAbsolutePosition,
  ySyncPluginKey,
} from "@tiptap/y-tiptap";
import { createBlockId } from "@/lib/pages/format/ids";
import {
  placeFilesUrl,
  removeUpload,
  startUpload,
  uploadsOf,
  type StoredUpload,
  type Upload,
  type UploadPlace,
} from "../../uploads/uploads";
import { asStep } from "../change";
import { insertFile, placeFor } from "./insert";
import { attaching } from "./open";
import { uploadWidget, type Waiting, type WidgetActions } from "./widget";

export type FilesConfig = {
  accountId: string;
  pageId: string;
  place: UploadPlace;
  maxBytes: number;
};

type Entry = Waiting & {
  /** Of the block to be. */
  id: string;
  batch: readonly string[];
  pos: number;
  stored?: StoredUpload;
};

type State = { config: FilesConfig; entries: readonly Entry[] };

type Meta =
  | { add: Entry[] }
  | { remove: string }
  | { stuck: string; stored?: StoredUpload; message: string };

const key = new PluginKey<State>("files");

export const filesConfig = (state: EditorState) => key.getState(state)?.config;

const scopeOf = ({ accountId, pageId }: FilesConfig) =>
  `${accountId}:page:${pageId}:editor`;

const NOT_INSERTED =
  "Die Datei ist hochgeladen, ließ sich aber nicht einfügen.";

const dispatchMeta = (view: EditorView, meta: Meta) =>
  view.dispatch(view.state.tr.setMeta(key, meta));

function finish(view: EditorView, uploadKey: string, stored?: StoredUpload) {
  const state = key.getState(view.state)!;
  const scope = scopeOf(state.config);
  const entry = state.entries.find((it) => it.key === uploadKey);
  if (!entry) return;
  const stuck = () =>
    dispatchMeta(view, { stuck: uploadKey, stored, message: NOT_INSERTED });
  if (!stored || !view.editable) return stuck();
  const { tr } = view.state;
  if (!insertFile(tr, entry.pos, stored, entry.id, entry.batch)) {
    return stuck();
  }
  const before = view.state.doc;
  view.dispatch(asStep(tr).setMeta(key, { remove: uploadKey }));
  // Refused by a limit, which says so itself.
  if (view.state.doc === before) return stuck();
  removeUpload(scope, uploadKey);
}

const settledBy = (view: EditorView, scope: string) => (upload: Upload) => {
  if (view.isDestroyed) removeUpload(scope, upload.key);
  else finish(view, upload.key, upload.stored);
};

/** Uploads the files and keeps their order at the position. False where files cannot be attached. */
export function addFiles(view: EditorView, files: File[], pos: number) {
  const config = filesConfig(view.state);
  if (!config) return false;
  if (!view.editable) return true;
  const batch = files.map(() => createBlockId());
  const url = placeFilesUrl(config.place);
  const add = files.map((file, index): Entry => {
    const uploadKey = startUpload(
      scopeOf(config),
      url,
      file,
      settledBy(view, scopeOf(config)),
      config.maxBytes,
    );
    const { name } = uploadsOf(scopeOf(config)).find(
      (it) => it.key === uploadKey,
    )!;
    return { key: uploadKey, name, id: batch[index]!, batch, pos };
  });
  dispatchMeta(view, { add });
  return true;
}

type Sync = NonNullable<ReturnType<typeof ySyncPluginKey.getState>>;
type Relative = ReturnType<typeof absolutePositionToRelativePosition>;

export function filesPlugin(config: FilesConfig): Plugin<State> {
  /** By block ID. What others change replaces the whole document here, only these survive that. */
  const relative = new Map<string, Relative>();
  let actions: WidgetActions;

  return new Plugin<State>({
    key,
    state: {
      init: () => ({ config, entries: [] }),
      apply(tr, value, _, state) {
        const meta = tr.getMeta(key) as Meta | undefined;
        let { entries } = value;
        if (tr.docChanged && entries.length > 0) {
          const isOther = tr.getMeta(ySyncPluginKey)?.isChangeOrigin === true;
          const sync = ySyncPluginKey.getState(state) as Sync | undefined;
          entries = entries.map((entry) => {
            let pos = entry.pos;
            if (!isOther) pos = tr.mapping.map(pos, -1);
            else if (sync?.binding && relative.has(entry.id)) {
              // Null when what held it is gone: then as near as the old number says.
              pos =
                relativePositionToAbsolutePosition(
                  sync.doc,
                  sync.type,
                  relative.get(entry.id)!,
                  sync.binding.mapping,
                ) ?? pos;
            }
            return { ...entry, pos: Math.min(pos, tr.doc.content.size) };
          });
        }
        if (meta && "add" in meta) entries = [...entries, ...meta.add];
        else if (meta && "remove" in meta) {
          entries = entries.filter((it) => it.key !== meta.remove);
        } else if (meta) {
          entries = entries.map((it) =>
            it.key === meta.stuck
              ? { ...it, stuck: meta.message, stored: meta.stored }
              : it,
          );
        }
        return entries === value.entries ? value : { config, entries };
      },
    },
    props: {
      decorations(state) {
        const { entries } = key.getState(state)!;
        const type = state.schema.nodes.file;
        if (!type || entries.length === 0) return null;
        return DecorationSet.create(
          state.doc,
          entries.map((entry, index) => {
            const { from } = placeFor(
              state.doc,
              entry.pos,
              type,
              entry.id,
              entry.batch,
            );
            let stop: (() => void) | undefined;
            return Decoration.widget(
              from,
              () => {
                const widget = uploadWidget(entry, actions);
                stop = widget.destroy;
                return widget.dom;
              },
              {
                key: `${entry.key} ${entry.stuck ?? ""}`,
                side: index,
                ignoreSelection: true,
                stopEvent: () => true,
                destroy: () => stop?.(),
              },
            );
          }),
        );
      },
    },
    view(view) {
      attaching.add(view.state.schema);
      actions = {
        scope: scopeOf(config),
        url: placeFilesUrl(config.place),
        settled: settledBy(view, scopeOf(config)),
        insertAgain: (uploadKey) => {
          const entry = key
            .getState(view.state)!
            .entries.find((it) => it.key === uploadKey);
          if (entry) finish(view, uploadKey, entry.stored);
        },
        discard: (uploadKey) => {
          dispatchMeta(view, { remove: uploadKey });
          view.focus();
        },
      };
      return {
        update() {
          const sync = ySyncPluginKey.getState(view.state) as Sync | undefined;
          if (!sync?.binding?.mapping.size) return;
          for (const { id, pos } of key.getState(view.state)!.entries) {
            relative.set(
              id,
              absolutePositionToRelativePosition(
                pos,
                sync.type,
                sync.binding.mapping,
              ),
            );
          }
        },
        destroy() {
          // Running ones go on: the file then lies with the files of the place.
          for (const upload of uploadsOf(actions.scope)) {
            if (upload.status !== "running") {
              removeUpload(actions.scope, upload.key);
            }
          }
        },
      };
    },
  });
}
