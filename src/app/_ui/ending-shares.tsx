import type { EndingShares, PageShare } from "@/lib/shares";

/** Stands for the shares that were shown to end. */
export const seenShares = ({ total, shares }: EndingShares) => [
  total,
  ...shares.map(({ id, version }) => `${id}:${version}`).sort(),
];

/** Whom a page or an app is shared with. An account may not see every group. */
export function holderName({ holder }: Pick<PageShare, "holder">): string {
  if (holder.kind === "invitation") return holder.email;
  return holder.name ?? "Gruppe, die du nicht siehst";
}

/** The shares that pages lose by going to another place. Who does not manage them gets their number. */
export function EndingSharesNote({ total, shares }: EndingShares) {
  if (total === 0) return null;
  if (shares.length === 0) {
    return (
      <p>
        {total === 1
          ? "1 Freigabe für einzelne Personen oder Gruppen endet dadurch."
          : `${total} Freigaben für einzelne Personen oder Gruppen enden dadurch.`}
      </p>
    );
  }
  return (
    <>
      <p>
        {total === 1
          ? "Diese Freigabe endet dadurch für die verschobenen Seiten:"
          : "Diese Freigaben enden dadurch für die verschobenen Seiten:"}
      </p>
      <ul aria-label="Freigaben enden" className="list-disc pl-5 wrap-anywhere">
        {shares.map((share) => (
          <li key={share.id}>
            {holderName(share)} ({share.role.name}) an „{share.page.title}“
          </li>
        ))}
      </ul>
    </>
  );
}
