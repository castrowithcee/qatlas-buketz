import { conversionStateText } from "@/app/_ui/base-conversion-text";
import type { BaseFieldConversion } from "@/lib/bases";

/** Above the entries, because a phone and the list have no headings that could say it. */
export function ConversionNotes({
  fields,
}: {
  fields: {
    id: string;
    name: string;
    conversion?: BaseFieldConversion | null;
  }[];
}) {
  return fields.map(
    ({ id, name, conversion }) =>
      conversion && (
        <p key={id} className="text-muted text-sm">
          {name}: {conversionStateText(conversion)}. Werte, die noch ausstehen,
          fehlen bis dahin.
        </p>
      ),
  );
}
