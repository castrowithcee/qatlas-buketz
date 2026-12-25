import { Sheet } from "../sheet";
import { AppValue } from "./value";
import { nameOf, type ShownEntry } from "./values";

/** All that a view shows of one of its entries, where a line or a card has no room for it. */
export function EntrySheet({
  blockId,
  shown,
  onClose,
}: {
  blockId: string;
  shown: ShownEntry;
  onClose: () => void;
}) {
  return (
    <Sheet title={nameOf(shown)} onClose={onClose} footer={null} full>
      <dl className="flex flex-col gap-3">
        {shown.fields.slice(1).map((field) => (
          <div key={field.id} className="min-w-0">
            <dt className="text-muted text-[0.8125rem] wrap-anywhere">
              {field.name}
            </dt>
            <dd className="min-w-0 wrap-anywhere">
              <AppValue blockId={blockId} shown={shown} field={field} />
            </dd>
          </div>
        ))}
      </dl>
    </Sheet>
  );
}
