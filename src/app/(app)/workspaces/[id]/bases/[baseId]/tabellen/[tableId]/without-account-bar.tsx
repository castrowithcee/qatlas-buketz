import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Button } from "@/app/_ui/button";
import { DeleteWithoutAccount } from "./delete-without-account";
import { useSource } from "./source";
import { WITHOUT_ACCOUNT_PARAM } from "./view-options";

/** Chooses only the entries that somebody added without an account, which then can be deleted together. */
export function WithoutAccountBar({
  isOnly,
  onDeleted,
}: {
  isOnly: boolean;
  onDeleted: () => void;
}) {
  const { place, canEdit } = useSource();
  const router = useRouter();
  const [isPending, start] = useTransition();
  const [isDeleting, setDeleting] = useState(false);

  function toggle() {
    const { pathname, search } = window.location;
    const params = new URLSearchParams(search);
    if (isOnly) params.delete(WITHOUT_ACCOUNT_PARAM);
    else params.set(WITHOUT_ACCOUNT_PARAM, "1");
    const query = params.toString();
    start(() =>
      router.replace(query ? `${pathname}?${query}` : pathname, {
        scroll: false,
      }),
    );
  }
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm noscript:hidden">
      <Button
        icon={isOnly ? "check" : "globe"}
        aria-pressed={isOnly}
        aria-busy={isPending}
        className="aria-pressed:bg-active"
        onClick={toggle}
      >
        Ohne Konto erfasst
      </Button>
      {isOnly && canEdit && (
        <Button look="danger" icon="trash" onClick={() => setDeleting(true)}>
          Gesammelt löschen
        </Button>
      )}
      {isDeleting && (
        <DeleteWithoutAccount
          place={place}
          onClose={() => setDeleting(false)}
          onDeleted={() => {
            onDeleted();
            // Whether there still are any.
            router.refresh();
          }}
        />
      )}
    </div>
  );
}
