import type { BaseField, ExportTarget } from "@/lib/bases";
import { targetKey } from "@/lib/bases/export-target";
import {
  namedPieces,
  replacePieces,
  type NamedPiece,
} from "@/lib/inspection/copy-content";
import { parseAnyAddress } from "@/lib/links/address";
import { HIDDEN_TARGET } from "@/lib/pages/format/types";

/**
 * What the texts, views and apps of a base lead to, and how the export writes them for an account that does not see
 * all of it. Without database access.
 */

const BASE_ADDRESS =
  /^\/workspaces\/[0-9a-f-]{36}\/bases\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})(?:[/?#]|$)/i;

function targetOf(piece: NamedPiece, instance: URL): ExportTarget | null {
  if (piece.target || piece.address === null) return piece.target;
  const known = parseAnyAddress(piece.address, instance);
  if (known) return known;
  if (!URL.canParse(piece.address, instance)) return null;
  const { origin, pathname } = new URL(piece.address, instance);
  const base =
    origin === instance.origin ? BASE_ADDRESS.exec(pathname)?.[1] : undefined;
  return base ? { kind: "base", id: base.toLowerCase() } : null;
}

/** Every reference, mention and own address in a Markdown text. */
export const textTargets = (text: string, instance: URL): ExportTarget[] =>
  namedPieces(text).flatMap((piece) => targetOf(piece, instance) ?? []);

/** The text without those that are not seen. Their words go as well, they are mostly the title of the target. */
export const hideInText = (
  text: string,
  instance: URL,
  seen: ReadonlySet<string>,
): string =>
  replacePieces(text, (piece) => {
    const target = targetOf(piece, instance);
    if (!target || seen.has(targetKey(target))) return piece.text;
    if (!piece.target) return HIDDEN_TARGET;
    const name = target.kind === "account" ? "mention" : "ref";
    return `:${name}[${HIDDEN_TARGET}]{${target.kind}="${HIDDEN_TARGET}"}`;
  });

/**
 * What the values of a condition on a field are: ids of what a link leads to, or concealed when the account does not
 * know what the field reads. Every other field has values that whoever sees the table reads.
 */
export type ConditionKind = "entry" | "task" | "project" | "page" | "concealed";

export function conditionKind({
  type,
  link,
  lookup,
  formula,
}: Pick<
  BaseField,
  "type" | "link" | "lookup" | "formula"
>): ConditionKind | null {
  if (type === "link") return link!.kind;
  const isConcealed =
    (type === "lookup" && !lookup?.aggregation) ||
    (type === "formula" && !formula?.result);
  return isConcealed ? "concealed" : null;
}

type Condition = { fieldId: string; values: unknown[] };
const isCondition = (value: object): value is Condition =>
  "fieldId" in value &&
  typeof value.fieldId === "string" &&
  "comparison" in value &&
  "values" in value &&
  Array.isArray(value.values);

function visitConditions(
  value: unknown,
  visit: (condition: Condition) => void,
): void {
  if (typeof value !== "object" || value === null) return;
  if (isCondition(value)) visit(value);
  for (const inside of Object.values(value)) visitConditions(inside, visit);
}

/** What the conditions anywhere in the options of a view or the document of an app compare links with. */
export function conditionTargets(
  value: unknown,
  kinds: ReadonlyMap<string, ConditionKind>,
): ExportTarget[] {
  const targets: ExportTarget[] = [];
  visitConditions(value, ({ fieldId, values }) => {
    const kind = kinds.get(fieldId.toLowerCase());
    if (!kind || kind === "concealed") return;
    for (const id of values) {
      if (typeof id === "string") targets.push({ kind, id });
    }
  });
  return targets;
}

/** Writes HIDDEN_TARGET into these conditions, in place, for all that is not seen. */
export function hideInConditions(
  value: unknown,
  kinds: ReadonlyMap<string, ConditionKind>,
  seen: ReadonlySet<string>,
): void {
  visitConditions(value, (condition) => {
    const kind = kinds.get(condition.fieldId.toLowerCase());
    if (!kind) return;
    condition.values = condition.values.map((id) =>
      id === null ||
      (kind !== "concealed" &&
        typeof id === "string" &&
        seen.has(targetKey({ kind, id })))
        ? id
        : HIDDEN_TARGET,
    );
  });
}
