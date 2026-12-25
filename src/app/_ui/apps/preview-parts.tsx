import type {
  AppPreviewEntries,
  AppPreviewField,
  AppPreviewTable,
  AppPreviewWay,
  AppPublicNews,
} from "@/lib/apps";

/** What the previews of an app say before something of it becomes visible to others. */

function wayText(way: AppPreviewWay): string {
  if (!("through" in way)) {
    return {
      value: "Wird angezeigt",
      name: "Benennt die Einträge",
      form: "Steht in einem Formular, mit seinen Auswahlmöglichkeiten",
    }[way.kind];
  }
  const { name } = way.through;
  return {
    lookup: `Wert über das Nachschlagefeld „${name}“`,
    formula: `Formel „${name}“ rechnet damit`,
    link: `„${name}“ nennt den Namen verknüpfter Einträge`,
  }[way.kind as "lookup" | "formula" | "link"];
}

/** The fields by table. `audienceOf` says for whom each one is, unless it is the same for all of them. */
export function PreviewTables({
  tables,
  audienceOf,
}: {
  tables: AppPreviewTable[];
  audienceOf?: (field: AppPreviewField) => string;
}) {
  return tables.map((table) => (
    <section key={table.tableId} aria-label={table.name}>
      <h4 className="font-semibold">{table.name}</h4>
      <ul className="flex flex-col gap-1.5 pt-1">
        {table.fields.map((field) => {
          const { fieldId, name, ways, hiddenSources } = field;
          const audience = audienceOf ? ` für ${audienceOf(field)}` : "";
          return (
            <li
              key={fieldId + audience}
              className="border-line border-l-2 pl-3"
            >
              <span className="font-semibold">{name}</span>
              {audience}
              <span className="text-muted block">
                {ways.map(wayText).join(". ")}
              </span>
              {hiddenSources && (
                <span className="text-notice block">
                  Rechnet auch mit Feldern, die du nicht siehst.
                </span>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  ));
}

/** Why there are more entries, where others saw some before. */
export const MORE_ENTRIES: Record<
  Exclude<AppPreviewEntries["reason"], "table">,
  string
> = {
  own: "nicht mehr nur die eigenen Einträge",
  list: "einzelne Einträge statt nur Summen und Zahlen",
  filter: "mehr Einträge, weil ein Filter fehlt oder anders ist",
};

export const isPublicNews = (news: AppPublicNews) =>
  [news.pages, news.forms, news.visible, news.entries].some(
    ({ length }) => length > 0,
  );

/** What everybody gets to read without an account. */
export function PublicNews({
  news: { pages, visible, entries },
}: {
  news: AppPublicNews;
}) {
  // Several blocks of a page can show the same entries.
  const windows = new Set(
    entries.map(
      ({ tableName, pageName, reason }) =>
        `„${tableName}“ auf der Seite „${pageName}“${reason === "table" ? "" : `: ${MORE_ENTRIES[reason]}`}`,
    ),
  );
  return (
    <>
      {pages.length > 0 && (
        <section>
          <h4 className="font-semibold">
            {pages.length === 1 ? "1 Seite" : `${pages.length} Seiten`}
          </h4>
          <p>{pages.map(({ name }) => name).join(", ")}</p>
        </section>
      )}
      {windows.size > 0 && (
        <section>
          <h4 className="font-semibold">Einträge</h4>
          <ul className="flex list-disc flex-col gap-1 pl-5">
            {[...windows].map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </section>
      )}
      {visible.length > 0 && (
        <section className="flex flex-col gap-2">
          <h4 className="font-semibold">Felder</h4>
          <PreviewTables tables={visible} />
        </section>
      )}
    </>
  );
}
