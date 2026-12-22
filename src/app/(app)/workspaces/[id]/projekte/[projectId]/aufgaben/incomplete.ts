import type { RequiredField } from "@/lib/fields";

/** Why a task cannot be done, with the empty required fields and who requires them. */
export function incompleteMessage(
  missing: Pick<RequiredField, "name" | "projects" | "hiddenProject">[],
  next: string,
): string {
  const fields = missing.map(({ name, projects, hiddenProject }) => {
    const by = projects.map((project) => `„${project.name}“`);
    if (hiddenProject) by.push("einem weiteren Projekt");
    return `„${name}“ (Pflicht in ${by.join(" und ")})`;
  });
  return `Die Aufgabe lässt sich noch nicht erledigen, weil Pflichtfelder leer sind: ${fields.join(", ")}. ${next}`;
}
