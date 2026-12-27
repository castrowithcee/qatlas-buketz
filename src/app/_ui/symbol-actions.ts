"use server";

import { refresh } from "next/cache";
import { headers } from "next/headers";
import { z } from "zod";
import { SIGNED_OUT } from "@/app/(app)/workspaces/[id]/projekte/[projectId]/aufgaben/task-request";
import { BASE_PROTECTED } from "@/app/_ui/base-locked";
import { PAGE_LOCKED, PAGE_RESTRICTED } from "@/app/_ui/page-locked";
import { getSessionActor } from "@/lib/auth/access";
import type { Actor } from "@/lib/auth/actor";
import {
  changeSymbol,
  getSymbol,
  removeSymbolImage,
  setSymbolImage,
  type ChangeSymbolResult,
  type RemoveSymbolImageResult,
  type SetSymbolImageResult,
  type SymbolState,
  type SymbolTarget,
} from "@/lib/symbols";
import { StorageLimitError } from "@/lib/db/storage-limit";
import { STORAGE_LIMIT_MESSAGE } from "./storage-limit-text";

const TARGET = z.object({
  kind: z.enum(["workspace", "project", "teamspace", "base", "page", "board"]),
  id: z.uuid(),
});
const SEEN = z.object({
  icon: z.string().nullable(),
  color: z.string().nullable(),
  showsImage: z.boolean(),
  imageId: z.string().nullable(),
  /** The own image was still waiting for the scan. */
  isWaiting: z.boolean(),
});
const CHANGE = z.object({
  icon: z.string().nullable().optional(),
  color: z.string().nullable().optional(),
  showsImage: z.boolean().optional(),
  removesImage: z.boolean().optional(),
});
/** What the window showed when it was opened. */
export type SeenSymbol = z.infer<typeof SEEN>;
/** What is chosen anew, without what stays. A new image goes beside it. */
export type WantedSymbol = z.infer<typeof CHANGE>;

export type SymbolAnswer =
  | { status: "saved"; symbol: SymbolState }
  | {
      status: "refused";
      message: string;
      /** What holds now, with whatever of the change is stored already. */
      symbol?: SymbolState;
      /** The new image is among that. */
      hasImage?: boolean;
    };

const MESSAGES = {
  not_found: "Das gibt es nicht mehr, oder du siehst es nicht.",
  forbidden: "Dafür fehlt dir die Berechtigung.",
  archived: "Der Ort ist archiviert. Hol ihn zuerst zurück.",
  restricted: PAGE_RESTRICTED,
  locked: PAGE_LOCKED,
  totp_required: "Richte zuerst die Zwei-Faktor-Anmeldung ein.",
  unknown_icon: "Dieses Symbol gibt es nicht mehr. Wähle ein anderes.",
  invalid_color: "Diese Farbe ist ungültig. Wähle eine andere.",
  no_image: "Das hinterlegte Bild gibt es nicht mehr. Wähle ein neues.",
  too_large: "Das Bild ist zu groß. Wähle ein anderes.",
  unsupported_type: "Dieses Bild lässt sich nicht verwenden.",
} as const;
const messagesOf = (kind: SymbolTarget["kind"]) =>
  kind === "base" ? { ...MESSAGES, ...BASE_PROTECTED } : MESSAGES;
const TAKEN =
  "Inzwischen hat jemand anderes etwas gewählt. Deine Auswahl ist noch da, aber nicht gespeichert. „Übernehmen“ ersetzt, was unter „Bisher“ steht.";
const BUSY =
  "Hier wird gerade viel geändert. Deine Auswahl ist noch da. Versuche es gleich noch einmal.";

/** Null when the account does not see it any more. */
export async function readSymbolAction(
  target: SymbolTarget,
): Promise<SymbolState | null> {
  const actor = await getSessionActor(await headers());
  const wanted = TARGET.safeParse(target);
  return actor && wanted.success ? getSymbol(actor, wanted.data) : null;
}

/** Whether nobody has chosen anything else. The own image may have been released meanwhile. */
function isAsSeen(now: SymbolState, seen: SeenSymbol): boolean {
  const isReleased = seen.isWaiting && now.pendingImage === null;
  return (
    now.icon === seen.icon &&
    now.color === seen.color &&
    (isReleased ||
      (now.showsImage === seen.showsImage &&
        (now.image?.id ?? null) === seen.imageId))
  );
}

const ATTEMPTS = 3;
type Result =
  ChangeSymbolResult | SetSymbolImageResult | RemoveSymbolImageResult;

/** The image first, so that an icon chosen with it is what shows in the end. */
function stepsOf(
  actor: Actor,
  target: SymbolTarget,
  { removesImage, ...change }: WantedSymbol,
  content: Uint8Array | null,
): ((version: number) => Promise<Result>)[] {
  return [
    ...(content
      ? [
          (version: number) =>
            setSymbolImage(actor, target, { version, content }),
        ]
      : removesImage
        ? [(version: number) => removeSymbolImage(actor, target, version)]
        : []),
    ...(Object.keys(change).length > 0
      ? [
          (version: number) =>
            changeSymbol(actor, target, { version, ...change }),
        ]
      : []),
  ];
}

/** Stores what the window shows as "Neu", unless somebody else chose something since it was opened. */
export async function saveSymbolAction(
  target: SymbolTarget,
  seen: SeenSymbol,
  wanted: WantedSymbol,
  form: FormData,
): Promise<SymbolAnswer> {
  const actor = await getSessionActor(await headers());
  if (!actor) return { status: "refused", message: SIGNED_OUT };
  const asked = z
    .tuple([TARGET, SEEN, CHANGE])
    .safeParse([target, seen, wanted]);
  const image = form.get("image");
  if (!asked.success || (image !== null && !(image instanceof File))) {
    return { status: "refused", message: MESSAGES.not_found };
  }
  const [object, before, change] = asked.data;
  const content = image && new Uint8Array(await image.arrayBuffer());
  const steps = stepsOf(actor, object, change, content);
  let symbol = await getSymbol(actor, object);
  if (!symbol) return { status: "refused", message: MESSAGES.not_found };
  let done = 0;
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    if (done === 0 && !isAsSeen(symbol, before)) {
      return { status: "refused", message: TAKEN, symbol };
    }
    let isBehind = false;
    while (!isBehind && done < steps.length) {
      let result: Result;
      try {
        result = await steps[done]!(symbol.version);
      } catch (error) {
        if (!(error instanceof StorageLimitError)) throw error;
        // Only the image takes storage, and it is the first step.
        return { status: "refused", message: STORAGE_LIMIT_MESSAGE, symbol };
      }
      if (result.status === "changed") {
        symbol = result.symbol;
        done++;
      } else if (result.status === "version_conflict") {
        isBehind = true;
      } else {
        refresh();
        return {
          status: "refused",
          message: messagesOf(object.kind)[result.status],
          symbol,
          hasImage: content !== null && done > 0,
        };
      }
    }
    if (!isBehind) {
      refresh();
      return { status: "saved", symbol };
    }
    const now = await getSymbol(actor, object);
    if (!now) return { status: "refused", message: MESSAGES.not_found };
    symbol = now;
  }
  refresh();
  return {
    status: "refused",
    message: BUSY,
    symbol,
    hasImage: content !== null && done > 0,
  };
}
