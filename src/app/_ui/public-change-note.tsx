import type { PublicChange } from "@/lib/shares/public-moving";

/** Stands for what was shown to change for public links. */
export const seenPublic = ({ ending, hidden, opened }: PublicChange) => [
  ending,
  hidden,
  opened,
];

export const changesPublic = ({ ending, hidden, opened }: PublicChange) =>
  ending > 0 || hidden || opened;

/** What a move or restoration does to public links, in its preview. */
export function PublicChangeNote(change: PublicChange) {
  const { ending, hidden, opened } = change;
  if (!changesPublic(change)) return null;
  return (
    <div className="bg-notice-soft rounded-control flex flex-col gap-1 p-2">
      {opened && (
        <p className="font-semibold">Wird öffentlich lesbar, auch ohne Konto</p>
      )}
      {ending > 0 && (
        <p>
          {ending === 1
            ? "1 öffentliche Freigabe endet dadurch."
            : `${ending} öffentliche Freigaben enden dadurch.`}
        </p>
      )}
      {(ending > 0 || hidden) && (
        <p>Der öffentliche Link zeigt es dann nicht mehr.</p>
      )}
    </div>
  );
}
