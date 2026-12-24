import type { Role } from "@/lib/roles";

export function toAnswer({
  id,
  name,
  level,
  permissions,
  predefined,
  usage,
  version,
}: Role) {
  return { id, name, level, permissions, predefined, usage, version };
}
