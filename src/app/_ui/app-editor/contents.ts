import type {
  AppEditorDraft,
  AppEditorOptions,
  OpenAppBlock,
} from "@/lib/apps";
import type { AppBlock, AppPage } from "@/lib/apps/format";
import { gapReasons } from "../apps/gap-notes";
import type { IconName } from "../icons";
import { blockName, kindOf } from "./kinds";

/** What the editor shows in the place of a block. It says nothing of where that is. */
export type Content = {
  name: string;
  icon: IconName;
  /** As the open app draws it. Null when it cannot be drawn, or not before it is saved. */
  drawn: OpenAppBlock | null;
  isStored: boolean;
  /** What in it leads nowhere. */
  reasons: string[];
  /** Another one when it is about something else, so that it is loaded anew. */
  key: string;
};

/** A place of its own does not change what is in it. */
const NOWHERE = { x: 0, y: 0, w: 1, h: 1 };

const bindingOf = (block: AppBlock) =>
  JSON.stringify({ ...block, ...NOWHERE, background: null, visibleTo: null });

function contentOf(
  block: AppBlock,
  stored: AppBlock | undefined,
  drawn: OpenAppBlock | undefined,
  draft: AppEditorDraft,
  options: AppEditorOptions,
): Content {
  const binding = bindingOf(block);
  // What is about to be saved is not drawn as what it was before.
  const isStored = stored !== undefined && bindingOf(stored) === binding;
  const { background = false } = block;
  const own =
    block.type === "text"
      ? block.text.trim() === ""
        ? undefined
        : block
      : isStored
        ? drawn
        : undefined;
  const shown = own ? { ...own, ...NOWHERE, background } : null;
  return {
    name: blockName(block, options),
    icon: kindOf(block, options)?.icon ?? "shapes",
    drawn: shown,
    isStored: isStored || block.type === "text",
    reasons: isStored
      ? gapReasons(draft.gaps.filter(({ blockId }) => blockId === block.id))
      : [],
    key: `${binding}${block.type === "view" ? JSON.stringify(shown) : ""}`,
  };
}

/** Of every block of the page by its id. */
export function contentsOf(
  page: AppPage,
  draft: AppEditorDraft,
  options: AppEditorOptions,
): ReadonlyMap<string, Content> {
  const isIt = ({ id }: { id: string }) => id === page.id;
  const stored = draft.document.pages.find(isIt)?.blocks ?? [];
  const drawn = draft.pages.find(isIt)?.blocks ?? [];
  const byId = <T extends { id: string }>(all: readonly T[]) =>
    new Map(all.map((one) => [one.id, one]));
  const storedById = byId(stored);
  const drawnById = byId(drawn);
  return new Map(
    page.blocks.map((block) => [
      block.id,
      contentOf(
        ...([
          block,
          storedById.get(block.id),
          drawnById.get(block.id),
        ] as const),
        ...([draft, options] as const),
      ),
    ]),
  );
}
