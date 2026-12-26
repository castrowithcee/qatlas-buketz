import type { NodeViewConstructor } from "@tiptap/pm/view";
import type { FormulaPiece, FormulaPlace } from "@/lib/formulas";
import { BASE_FIELD_TYPE_ICONS } from "../field-type-labels";
import type { IconName } from "../icons";
import type { FieldPath } from "./document";

/** How a field is shown now. Flat, so that the editor can tell whether it has changed. */
export type ChipLook = {
  label: string;
  icon: IconName | null;
  /** Text is what it became within quotes. */
  state: "present" | "hidden" | "deleted" | "wrong" | "text";
};

export const TYPE_ICONS = {
  ...BASE_FIELD_TYPE_ICONS,
  formula: "formula",
} as const;
export const CHIP_ICONS: IconName[] = [
  ...new Set<IconName>([...Object.values(TYPE_ICONS), "lock", "warning"]),
];

export function chipLook(
  { schema }: FormulaPlace,
  path: FieldPath,
  isWrong: boolean,
): ChipLook {
  let isHidden = false;
  const steps = path.map((id) => {
    const field = schema.field(id);
    if (isHidden || field?.state === "hidden") {
      isHidden = true;
      return { name: "Keine Berechtigung", state: "hidden" } as const;
    }
    if (!field || field.state === "deleted") {
      const name = field?.name ? `${field.name} (gelöscht)` : "Gelöscht";
      return { name, state: "deleted" } as const;
    }
    // Nothing is known of what is behind a link to a hidden table.
    isHidden = field.link?.kind === "entry" && !field.link.target;
    return { name: field.name, state: "present", type: field.type } as const;
  });
  const is = (state: ChipLook["state"]) =>
    steps.some((it) => it.state === state);
  const last = steps.at(-1);
  const icon: IconName =
    steps.length > 1 || last?.state !== "present"
      ? "link"
      : TYPE_ICONS[last.type];
  const label = steps.map(({ name }) => name).join(".");
  return is("deleted")
    ? { label, icon: "warning", state: "deleted" }
    : isWrong
      ? { label, icon: "warning", state: "wrong" }
      : is("hidden")
        ? { label, icon: "lock", state: "hidden" }
        : { label, icon, state: "present" };
}

/** How a part of a formula is shown. */
export const classOf = (piece: FormulaPiece): string | null => {
  switch (piece.kind) {
    case "bracket":
      return `formula-bracket-${piece.depth % 3}`;
    case "boolean":
      return "formula-number";
    case "text":
      return "formula-string";
    case "comma":
    case "dot":
      return "formula-operator";
    case "space":
    case "bad":
      return null;
    default:
      return `formula-${piece.kind}`;
  }
};

/** Shows a field as its decoration says. A screen reader reads the name alone. */
export const chipView =
  (iconOf: (name: IconName) => Node | null): NodeViewConstructor =>
  ({ type }, _view, _getPos, decorations) => {
    const dom = document.createElement("span");
    dom.className = "formula-chip";
    let shown: ChipLook | undefined;
    const show = (given: typeof decorations) => {
      const look = given.find(({ spec }) => spec.state)?.spec as
        ChipLook | undefined;
      if (!look || look === shown) return;
      shown = look;
      dom.dataset.state = look.state;
      const icon = look.icon && iconOf(look.icon);
      dom.replaceChildren(...(icon ? [icon] : []), look.label);
    };
    show(decorations);
    return {
      dom,
      update(node, next) {
        if (node.type !== type) return false;
        show(next);
        return true;
      },
      ignoreMutation: () => true,
    };
  };
