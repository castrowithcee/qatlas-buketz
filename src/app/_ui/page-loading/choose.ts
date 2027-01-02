import { isInspectionPath } from "@/lib/auth/routes";
import { within } from "../nav-entries";
import { askedView, type AnyPresentation } from "../presentations";
import { placeOf, shapeOf } from "./shapes";
import { firstViewOf, type Spot } from "./spot";

export type Choice = {
  spot: Spot;
  pathname: string;
  presentation: AnyPresentation | undefined;
};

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
  const { pathname } = target;
  const shape = shapeOf(pathname);
  if (!shape || isInspectionPath(pathname)) return null;
  const asked = askedView(target.searchParams);

  const part = spots.find(
    ({ level, path, isBelow }) =>
      level === "part" &&
      (isBelow ? within(pathname, path!) : pathname === path),
  );
  if (part?.views) {
    const { shown, first, known } = part.views;
    const view = asked.view ?? first.view;
    const presentation = asked.presentation ?? first.presentation;
    const isSame = view === shown.view && presentation === shown.presentation;
    // One that has just been made of what is shown is not known yet.
    return isSame || !known.includes(view)
      ? null
      : { spot: part, pathname, presentation };
  }
  if (pathname === here) return null;
  const presentation = asked.presentation ?? firstViewOf(pathname);
  if (part) return { spot: part, pathname, presentation };

  const place = shape.isInPlace && placeOf(pathname)?.path;
  const level =
    place && place === placeOf(here)?.path && !hasOwnHead ? "place" : "page";
  const spot =
    spots.find((one) => one.level === level) ??
    spots.find((one) => one.level === "page");
  return spot ? { spot, pathname, presentation } : null;
}
