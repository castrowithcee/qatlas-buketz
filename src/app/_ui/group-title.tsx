import type { ReactNode } from "react";

/** The name of a group of a list or table, with its sign and how much is in it. */
export function GroupTitle({
  sign,
  name,
  label,
  count,
  oneLine = false,
}: {
  sign?: ReactNode;
  name: string;
  /** Stands in place of the name. */
  label?: ReactNode;
  /** Undefined where nobody knows. */
  count?: number;
  /** A long name is cut off, for lines that all have the same height. */
  oneLine?: boolean;
}) {
  if (oneLine) {
    return (
      <>
        {sign}
        <span data-tip={name} className="min-w-0 truncate">
          {name}
        </span>
        <span className="text-faint font-normal tabular-nums">{count}</span>
      </>
    );
  }
  return (
    <>
      {sign}
      <span className="min-w-0 break-words">
        {label ?? name}{" "}
        <span className="text-faint ml-0.5 font-normal tabular-nums">
          {count}
        </span>
      </span>
    </>
  );
}
