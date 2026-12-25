import { refresh } from "next/cache";
import type { AnyPresentation } from "./presentations";
import {
  refusal,
  type SavedViewAnswer,
  type SavedViewRequest,
  type ViewRefusal,
} from "./saved-view";

type Refused = { status: Exclude<ViewRefusal, "invalid"> };
type Change<Shown> = { version: number } & (
  | { name: string }
  | { presentation: Shown; options: object }
  | { after: string | null }
  | { shared: boolean }
);

/** The operations behind the saved views of a page, for whoever sends the request. */
export type ViewOperations<Shown extends AnyPresentation> = {
  /** What the views belong to, in the accusative. */
  place: string;
  presentations: readonly Shown[];
  canBeShared: boolean;
  /** The display options as the address writes them; null when the place is gone. */
  readOptions: (
    query: URLSearchParams,
    presentation: Shown,
  ) => Promise<object | null>;
  create: (input: {
    name: string;
    presentation: Shown;
    options: object;
  }) => Promise<
    { status: "created"; view: { id: string; name: string } } | Refused
  >;
  change: (
    viewId: string,
    change: Change<Shown>,
  ) => Promise<
    | {
        status: "changed";
        view: { name: string; own: boolean; shared: boolean };
      }
    | Refused
  >;
  remove: (
    viewId: string,
    version: number,
  ) => Promise<{ status: "removed" } | Refused>;
};

/**
 * Carries out what the bar asks for, within the server action of the page. Creating and removing
 * leave the refresh to the client, which changes the address first.
 */
export async function answerViewRequest<Shown extends AnyPresentation>(
  { place, ...operations }: ViewOperations<Shown>,
  request: SavedViewRequest,
): Promise<SavedViewAnswer> {
  const no = (status: ViewRefusal) => refusal(status, place);
  const content = async (input: {
    presentation: AnyPresentation;
    query: string;
  }) => {
    const presentation = operations.presentations.find(
      (one) => one === input.presentation,
    );
    if (!presentation) return null;
    const options = await operations.readOptions(
      new URLSearchParams(String(input.query)),
      presentation,
    );
    return options && { presentation, options };
  };

  if (request.intent === "create") {
    const shown = await content(request);
    if (!shown) return no("invalid");
    const result = await operations.create({
      name: String(request.name),
      ...shown,
    });
    if (result.status === "not_found") return no("invalid");
    if (result.status !== "created") return no(result.status);
    return {
      ok: true,
      message: `Ansicht „${result.view.name}“ gespeichert.`,
      viewId: result.view.id,
    };
  }

  const viewId = String(request.viewId);
  const { version } = request;
  if (!Number.isSafeInteger(version)) return no("invalid");

  if (request.intent === "remove") {
    const result = await operations.remove(viewId, version);
    if (result.status === "removed") {
      return { ok: true, message: "Ansicht gelöscht.", left: true };
    }
    if (result.status === "version_conflict") refresh();
    return no(result.status);
  }

  let change: Change<Shown>;
  if (request.intent === "rename") {
    change = { version, name: String(request.name) };
  } else if (request.intent === "save") {
    const shown = await content(request);
    if (!shown) return no("invalid");
    change = { version, ...shown };
  } else if (request.intent === "move") {
    const { after } = request;
    if (after !== null && typeof after !== "string") return no("invalid");
    change = { version, after };
  } else if (
    operations.canBeShared &&
    (request.intent === "share" || request.intent === "unshare")
  ) {
    change = { version, shared: request.intent === "share" };
  } else return no("invalid");

  const result = await operations.change(viewId, change);
  if (result.status !== "changed") {
    // Not for a missing view: the refresh would remove what the person entered.
    if (
      result.status === "version_conflict" ||
      result.status === "invalid_after"
    ) {
      refresh();
    }
    return no(result.status);
  }
  const { name, own, shared } = result.view;
  const done = {
    rename: `Ansicht in „${name}“ umbenannt.`,
    save: `Ansicht „${name}“ gespeichert.`,
    move: `Ansicht „${name}“ verschoben.`,
    share: `Ansicht „${name}“ ist für ${place} geteilt.`,
    unshare: `Ansicht „${name}“ wird nicht mehr geteilt.`,
  }[request.intent];
  // Somebody else's view that is no longer shared cannot be shown any more.
  if (!own && !shared) return { ok: true, message: done, left: true };
  refresh();
  return { ok: true, message: done };
}
