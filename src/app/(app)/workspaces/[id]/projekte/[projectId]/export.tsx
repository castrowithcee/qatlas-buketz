import { Button, buttonClass } from "@/app/_ui/button";
import { Select } from "@/app/_ui/choice";

const DELIMITERS = [
  { id: ";", name: "Semikolon" },
  { id: ",", name: "Komma" },
  { id: "\t", name: "Tabulator" },
];

/** Plain links to the API, which takes the session cookie. */
export function ProjectExport({ projectId }: { projectId: string }) {
  const base = `/api/v1/projects/${projectId}/export`;
  return (
    <section className="flex flex-col items-start gap-2">
      <h2 className="text-base font-semibold">Export</h2>
      <form
        action={`${base}/tasks`}
        method="get"
        className="flex flex-wrap items-end gap-2"
      >
        <Select
          label="Trennzeichen"
          name="delimiter"
          defaultValue=";"
          options={DELIMITERS}
        />
        <Button type="submit">Aufgaben als CSV</Button>
      </form>
      <a href={`${base}/pages`} download className={buttonClass()}>
        Dokumentation als Markdown (ZIP)
      </a>
    </section>
  );
}
