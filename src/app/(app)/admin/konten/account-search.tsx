"use client";

import { Button } from "@/app/_ui/button";
import { controlClass } from "@/app/_ui/choice";
import { useSearchAddress } from "@/app/_ui/search/use-search-address";
import { ADMIN_ACCOUNTS_PATH } from "@/lib/auth/routes";
import { accountQuery, type AccountQuery } from "./query";

const FILTERS = [
  { status: null, label: "Alle" },
  { status: "gaeste", label: "Gäste" },
  { status: "gesperrt", label: "Gesperrt" },
  { status: "geloescht", label: "Gelöscht" },
] as const;

/** Search and filter of the account list. Both stand in the address, from which the server reads. */
export function AccountSearch({
  loaded,
}: {
  loaded: Pick<AccountQuery, "text" | "status">;
}) {
  const address = useSearchAddress(ADMIN_ACCOUNTS_PATH, loaded, accountQuery);
  const { status } = address.state;
  return (
    <div data-wide className="flex min-w-0 flex-col gap-2">
      <div
        role="search"
        className="flex min-w-0 flex-col gap-2 md:flex-row md:flex-wrap md:items-center md:justify-between"
      >
        <input
          type="search"
          aria-label="Konto suchen"
          placeholder="Name, Adresse oder Workspace"
          autoComplete="off"
          maxLength={200}
          value={address.text}
          className={`${controlClass} md:max-w-sm md:flex-1 md:basis-60`}
          onChange={(event) => address.type(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") address.put(address.text);
          }}
        />
        <div
          role="group"
          aria-label="Zeigen"
          className="flex flex-wrap gap-1 noscript:hidden"
        >
          {FILTERS.map((filter) => (
            <Button
              key={filter.label}
              look="quiet"
              aria-pressed={status === filter.status}
              className="aria-pressed:bg-active aria-pressed:outline-control -outline-offset-1 aria-pressed:outline"
              onClick={() => address.change({ status: filter.status })}
            >
              {filter.label}
            </Button>
          ))}
        </div>
      </div>
      {/* No button stands for it, only an earlier address does. */}
      <p role="status" className="text-muted text-[0.8125rem] empty:hidden">
        {address.searching
          ? "Suche läuft …"
          : status === "aktiv" && "Nur aktive Konten"}
      </p>
    </div>
  );
}
