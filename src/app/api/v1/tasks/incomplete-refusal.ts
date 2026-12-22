import { ApiError } from "@/lib/api/errors";
import type { IncompleteTask } from "@/lib/tasks";

const NAMED = 10;

/** Refuses to set a task done while required fields are empty. */
export function refuseIncomplete({ missing }: IncompleteTask): never {
  const named = missing
    .slice(0, NAMED)
    .map(({ id, name, projects, hiddenProject }) => {
      const by = projects.map((project) => `"${project.name}"`);
      if (hiddenProject) by.push("a further project");
      return `"${name}" (customFields.${id}, required in ${by.join(", ")})`;
    });
  if (missing.length > NAMED) named.push(`${missing.length - NAMED} more`);
  throw new ApiError({
    status: 409,
    code: "required_fields_missing",
    message: `Nothing was changed. The task cannot be done while required fields are empty: ${named.join(", ")}.`,
    field: "status",
    next: "Send values for these fields as customFields, together with this status or before it. missingFields of an existing task tells their types and options.",
  });
}
