import Link from "next/link";
import type { FileUse, FileUses } from "@/lib/files/dispensable";
import type { UseReason } from "@/lib/files/rules";
import { InlineSign } from "../symbol";
import { usageTitle, USAGE_NOUNS } from "./usages";

export type ShownUse = FileUse & { href?: string | null };
export type ShownUses = Omit<FileUses, "items"> & { items: ShownUse[] };

export const USE_NOUNS: Record<FileUse["kind"], string> = {
  ...USAGE_NOUNS,
  app: "App",
  base: "Base",
  project: "Projekt",
  teamspace: "Teamspace",
};

const REASONS: Partial<Record<UseReason, string>> = {
  earlier_version: "Wird für eine frühere Fassung gebraucht.",
  trash: "Wird für etwas im Papierkorb gebraucht.",
  pending:
    "Wird gerade für einen Import oder von einem Gast eines Boards gebraucht.",
};

/** Where and why something needs a file, as far as the account may know. */
export function CleanupUses({ uses }: { uses: ShownUses }) {
  const { items, more, hidden, elsewhere, reasons } = uses;
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      {items.length > 0 && (
        <ul aria-label="Verwendet in" className="flex flex-col">
          {items.map((use) => (
            <li key={`${use.kind} ${use.id}`} className="wrap-anywhere">
              {`${USE_NOUNS[use.kind]}: `}
              {use.symbol && (
                <InlineSign
                  kind={use.kind === "board" ? "board" : "page"}
                  id={use.id}
                  symbol={use.symbol}
                />
              )}
              {use.href ? (
                <Link
                  prefetch={false}
                  href={use.href}
                  className="pointer-coarse:min-h-target text-fg inline-flex items-center underline"
                >
                  {usageTitle(use.title)}
                </Link>
              ) : (
                <span className="text-fg">{usageTitle(use.title)}</span>
              )}
              {` (${use.placeName})`}
              {use.reason === "comment" && ", in einem Kommentar"}
              {use.reason === "earlier_version" &&
                ", in einer früheren Fassung"}
            </li>
          ))}
        </ul>
      )}
      {more > 0 && (
        <p>{more === 1 ? "und 1 weitere" : `und ${more} weitere`}</p>
      )}
      {hidden > 0 && (
        <p>
          {hidden === 1
            ? "1 weitere Stelle, die du nicht siehst."
            : `${hidden} weitere Stellen, die du nicht siehst.`}
        </p>
      )}
      {reasons.map(
        (reason) => REASONS[reason] && <p key={reason}>{REASONS[reason]}</p>,
      )}
      {elsewhere && (
        <p>Außerdem an einer Stelle, die hier nicht genannt wird.</p>
      )}
    </div>
  );
}
