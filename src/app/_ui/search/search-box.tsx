import type { ComponentProps } from "react";
import { SEARCH_MAX_LENGTH } from "@/lib/search/language";
import { Icon } from "../icons";

// Also used while the page loads, see page-loading/.

/** Around the field and what narrows the search. */
export const SEARCH_HEAD =
  "border-line bg-bg md:rounded-t-content flex flex-col gap-1.5 border-b px-4 pt-2.5 pb-2.5 md:sticky md:top-(--top-bar) md:z-5 md:px-6 md:pt-4.5";

export const searchLabel = (isTrash: boolean) =>
  isTrash ? "Im Papierkorb suchen" : "Alles durchsuchen";

export function SearchBox({
  path,
  label,
  onSearch,
  children,
  ...field
}: {
  /** Address of the page, without query. */
  path: string;
  label: string;
  onSearch?: () => void;
} & ComponentProps<"input">) {
  return (
    <form
      role="search"
      action={path}
      onSubmit={(event) => {
        event.preventDefault();
        onSearch?.();
      }}
      className="border-control bg-bg not-in-data-pointer:focus-within:border-accent in-data-pointer:focus-within:border-muted not-in-data-pointer:focus-within:ring-accent-soft flex min-h-13 items-center gap-3 rounded-[0.8125rem] border pr-2 pl-4 not-in-data-pointer:focus-within:ring-3"
    >
      <Icon name="search" className="text-muted size-5" />
      <input
        name="q"
        aria-label={label}
        placeholder={label}
        autoComplete="off"
        enterKeyHint="search"
        maxLength={SEARCH_MAX_LENGTH}
        {...field}
        className="placeholder:text-faint min-h-12 min-w-0 flex-1 bg-transparent text-lg outline-none"
      />
      {children}
    </form>
  );
}
