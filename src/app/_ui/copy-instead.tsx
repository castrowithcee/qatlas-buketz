import { NewReaders } from "./new-readers";
import type { PlaceReader } from "@/lib/places/target";

/** Why something is not moved, for whoever does not manage the place it lies in. */
export const COPY_ONLY =
  "In einen persönlichen Bereich oder aus ihm heraus verschiebt nur, wer den bisherigen Ort verwaltet, damit für andere nichts unbemerkt verschwindet.";

/** The answer to a move that the account may only do as a copy. */
export type CopyOffer = {
  status: "copy";
  /** Who would see the copy and does not see the original. */
  newReaders: PlaceReader[];
};

/** Takes the place of the preview of a move. */
export function CopyInstead({
  offer: { newReaders },
  what,
  name,
}: {
  offer: CopyOffer;
  /** As the object of a sentence. */
  what: string;
  /** Of the target. */
  name: string;
}) {
  return (
    <section
      aria-label="Kopieren statt verschieben"
      className="border-line rounded-box flex flex-col gap-2 border p-3"
    >
      <p>{COPY_ONLY}</p>
      <p className="wrap-anywhere">
        {`Du kannst ${what} nach „${name}“ kopieren. Das Original bleibt mit früheren Versionen und Verlauf, wo es ist.`}
      </p>
      <NewReaders readers={newReaders} />
    </section>
  );
}
