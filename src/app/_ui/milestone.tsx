import { Icon } from "./icons";

/** Marks a milestone before its title, in words for a screen reader. */
export function MilestoneMark() {
  return (
    <span
      data-tip="Meilenstein"
      className="text-accent mr-1 inline-flex align-text-bottom"
    >
      <Icon name="milestone" />
      <span className="sr-only">Meilenstein: </span>
    </span>
  );
}
