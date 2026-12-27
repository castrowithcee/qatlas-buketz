import { Icon } from "../icons";

/** Stands where the avatar would, for what the app did by itself. */
export function SystemSign() {
  return (
    <span
      aria-hidden="true"
      className="bg-accent-soft text-accent inline-flex size-[1.375rem] shrink-0 items-center justify-center rounded-[0.4375rem]"
    >
      <Icon name="settings" className="size-3.5" />
    </span>
  );
}
