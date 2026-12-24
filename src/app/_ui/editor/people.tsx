import { useSyncExternalStore } from "react";
import { Chip } from "../chip";
import type { Person, Presence } from "./presence";

const Dot = ({ color }: Pick<Person, "color">) => (
  <span
    aria-hidden="true"
    className="size-3 shrink-0 rounded-full"
    style={{ background: color }}
  />
);

/** Who else has the page open for writing. Opens over the page, so that nothing moves. */
export function People({
  presence,
  label = "Auch auf dieser Seite",
}: {
  presence: Pick<Presence, "subscribe" | "getPeople">;
  label?: string;
}) {
  const people = useSyncExternalStore(presence.subscribe, presence.getPeople);
  if (people.length === 0) return null;
  return (
    <details className="relative ml-auto min-w-0 text-sm">
      <summary className="rounded-control min-h-target min-w-target flex cursor-pointer items-center justify-end gap-1">
        {people.slice(0, 3).map(({ clientId, color }) => (
          <Dot key={clientId} color={color} />
        ))}
        Auch hier: {people.length}
      </summary>
      <ul
        aria-label={label}
        className="border-control bg-surface rounded-box absolute top-full right-0 z-20 flex max-h-[50dvh] w-max max-w-[min(18rem,80vw)] flex-col gap-2 overflow-y-auto border p-3"
      >
        {people.map(({ clientId, kind, name, color }) => (
          <li key={clientId} className="flex items-center gap-2">
            <Dot color={color} />
            {kind === "guest" && <Chip>Gast</Chip>}
            <span className="min-w-0 break-words">{name}</span>
          </li>
        ))}
      </ul>
    </details>
  );
}
