import type { MenuEntry } from "./block-menu";

/** The name of an entry, with a sample of its colour. */
export function EntryLabel({ entry }: { entry: MenuEntry }) {
  const { label, color } = entry;
  if (!color) return label;
  return (
    <span className="flex items-center gap-3">
      <span
        aria-hidden="true"
        className="border-control rounded-control grid size-6 shrink-0 place-items-center border font-semibold"
        style={
          color.part === "text"
            ? { color: `var(--ink-${color.value})` }
            : { background: `var(--mark-${color.value})` }
        }
      >
        A
      </span>
      {label}
    </span>
  );
}
