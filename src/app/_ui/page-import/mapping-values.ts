import type { TypeDecision } from "@/lib/import/pages";

/** The mapping form as changes. Only what differs from what it showed counts. */
export function mappingChanges(form: FormData) {
  const text = (name: string) => String(form.get(name) ?? "");
  const types: TypeDecision[] = [];
  for (let n = 0; form.has(`source.${n}`); n++) {
    const target = text(`target.${n}`);
    if (target !== text(`initial.${n}`)) {
      types.push({ source: text(`source.${n}`), target: target || null });
    }
  }
  return {
    version: Number(form.get("version")),
    types,
    defaultType: text("defaultType") || null,
    parentId: text("parentId") || null,
    keepOriginals: form.get("keepOriginals") !== null,
  };
}

/** What to overwrite, undefined for nothing. */
export function overwriteChoice(
  form: FormData,
): "different" | number[] | undefined {
  if (form.get("all") !== null) return "different";
  const chosen = form.getAll("chosen").map(Number);
  return chosen.length > 0 ? chosen : undefined;
}
