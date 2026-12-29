import type { MenuEntry } from "./block-menu";

/** The name of an entry. A colour is shown as a sample of itself. */
export function EntryLabel({ entry }: { entry: MenuEntry }) {
  const { label, color } = entry;
  if (!color) return label;
  const { part, value } = color;
  return (
    <>
      <span
        aria-hidden="true"
        className="border-control rounded-control grid size-full place-items-center border font-semibold"
        style={{
          color: part === "background" ? undefined : `var(--ink-${value})`,
          background: part === "text" ? undefined : `var(--mark-${value})`,
        }}
      >
        A
      </span>
      <span className="sr-only">{label}</span>
    </>
  );
}
