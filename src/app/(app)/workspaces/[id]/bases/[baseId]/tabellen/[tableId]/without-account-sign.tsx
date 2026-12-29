import { Icon } from "@/app/_ui/icons";
import type { BaseEntry } from "@/lib/bases";

/** Beside the name of an entry that somebody added without an account. */
export function WithoutAccountSign({
  entry: { withoutAccount },
}: {
  entry: Pick<BaseEntry, "withoutAccount">;
}) {
  if (!withoutAccount) return null;
  return (
    <span data-tip="Ohne Konto erfasst" className="text-muted flex shrink-0">
      <Icon name="globe" className="size-3.5" />
      <span className="sr-only"> Ohne Konto erfasst</span>
    </span>
  );
}

/** The same in words, for the open entry. */
export function WithoutAccountLine({
  entry: { withoutAccount },
}: {
  entry: Pick<BaseEntry, "withoutAccount">;
}) {
  if (!withoutAccount) return null;
  const { app } = withoutAccount;
  return (
    <p className="text-muted flex items-center gap-1.5 text-sm">
      <Icon name="globe" className="size-3.5 shrink-0" />
      <span className="min-w-0 wrap-anywhere">
        {app
          ? `Ohne Konto erfasst über die App „${app.name}“`
          : "Ohne Konto erfasst"}
      </span>
    </p>
  );
}
