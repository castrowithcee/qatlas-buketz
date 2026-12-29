/** What the menus of a link offer, the small one as well as that of the block. */

import type { EditorState } from "@tiptap/pm/state";
import type { Change } from "../change";
import { LINK_ACTION, linkContext, type LinkAction } from "./context";
import { addressOf, toForm, type Form, type FoundLink } from "./convert";

export type LinkEntry = {
  id: string;
  label: string;
  /** With it one of the forms, and whether it is the current one. */
  checked?: boolean;
  change: Change;
};

const FORMS: [Form, string][] = [
  ["card", "Karte"],
  ["chip", "Chip"],
  ["link", "Einfacher Link"],
];

const keep: Change = () => true;

const act =
  (action: LinkAction | null): Change =>
  (tr) => {
    if (!action) return false;
    tr.setMeta(LINK_ACTION, action);
    return true;
  };

export function linkEntries(state: EditorState, found: FoundLink): LinkEntry[] {
  if (!linkContext(state.schema)) return [];
  const address = addressOf(state.schema, found);
  const isForeign =
    !found.own &&
    found.href !== undefined &&
    /^https?:/i.test(found.href) &&
    new URL(found.href).origin !== location.origin;
  return [
    ...FORMS.filter(
      ([form]) =>
        found.form !== "shortId" &&
        (form !== "card" || state.schema.nodes.bookmark),
    ).map(([form, label]) => ({
      id: `link-${form}`,
      label,
      checked: form === found.form,
      change: form === found.form ? keep : toForm(found, form),
    })),
    {
      id: "link-open",
      label: "Öffnen",
      change: act(address ? { open: address } : null),
    },
    ...(isForeign && found.form !== "link"
      ? [
          {
            id: "link-reload",
            label: "Vorschau aktualisieren",
            change: act({ reload: found.href }),
          },
        ]
      : []),
  ];
}
