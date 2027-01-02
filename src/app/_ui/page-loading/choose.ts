import { isInspectionPath, SEARCH_PATH } from "@/lib/auth/routes";
import { within } from "../nav-entries";
import { askedView, type AnyPresentation } from "../presentations";
import { ID, placeOf } from "./place-frame";
import { shapeOf } from "./shapes";
import { firstViewOf, type Spot } from "./spot";

export type Choice = {
  spot: Spot;
  pathname: string;
  presentation: AnyPresentation | undefined;
  params: URLSearchParams;
};

const TASK = new RegExp(`/projekte/${ID}/aufgaben/${ID}$`, "i");

/** Whether the router opens the task at `pathname` over the shown page, which stays behind it. */
export function opensOver(pathname: string, here: string): boolean {
  const project = TASK.test(pathname) && placeOf(pathname)?.path;
  if (!project) return false;
  const mine = project.replace(/\/projekte\/.*/, "/aufgaben");
  // Neither the form for a new task nor the history of one is a view, see TaskPane.
  const isView = TASK.test(here) || !within(here, `${project}/aufgaben`);
  return (
    here === mine || here === SEARCH_PATH || (within(here, project) && isView)
  );
}

/**
 * Where the form of the page at `target` appears, and in which presentation. Null: what is shown stays, because it is
 * the same page with other parameters, or because nobody has given that page a form.
 */
export function choose(
  target: URL,
  /** The path of the shown page. */
  here: string,
  spots: readonly Spot[],
  /** The shown page has a head of its own in place of that of its place. */
  hasOwnHead: boolean,
): Choice | null {
  const { pathname, searchParams: params } = target;
  const shape = shapeOf(pathname);
  if (!shape || isInspectionPath(pathname)) return null;
  const asked = askedView(params);

  const part = spots.find(
    ({ level, path, isBelow }) =>
      level === "part" &&
      (isBelow
        ? within(pathname, path!) && shapeOf(here)?.Frame === shape.Frame
        : pathname === path),
  );
  if (part?.views) {
    const { shown, first, known } = part.views;
    const view = asked.view ?? first.view;
    const presentation = asked.presentation ?? first.presentation;
    const isSame = view === shown.view && presentation === shown.presentation;
    // One that has just been made of what is shown is not known yet.
    return isSame || !known.includes(view)
      ? null
      : { spot: part, pathname, presentation, params };
  }
  if (pathname === here) return null;
  const presentation = asked.presentation ?? firstViewOf(pathname);
  if (part) return { spot: part, pathname, presentation, params };

  const place = shape.isInPlace && placeOf(pathname)?.path;
  const level =
    place && place === placeOf(here)?.path && !hasOwnHead ? "place" : "page";
  const spot =
    spots.find((one) => one.level === level) ??
    spots.find((one) => one.level === "page");
  return spot ? { spot, pathname, presentation, params } : null;
}
