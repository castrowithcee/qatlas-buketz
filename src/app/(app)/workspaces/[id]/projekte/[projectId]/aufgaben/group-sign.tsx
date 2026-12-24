import type { ReactNode } from "react";
import { Avatar } from "@/app/_ui/actor";
import { ColorDot } from "@/app/_ui/color";
import { fieldOf } from "@/app/_ui/display-options";
import { Icon } from "@/app/_ui/icons";
import { statusMark, StatusSign } from "@/app/_ui/status";
import type { ListGroup } from "./list-data";
import type { ViewSource } from "./view-options";

/** What stands for a group or column beside its name. */
export function signOf(
  source: ViewSource,
  by: string,
  { value, name }: Pick<ListGroup, "value" | "name">,
): ReactNode {
  if (typeof value !== "string") return null;
  if (by === "status") {
    const category = source.statuses.find(({ id }) => id === value)?.category;
    return (
      category && (
        <StatusSign mark={statusMark(source.statuses, value, category)} />
      )
    );
  }
  if (by === "projekt") {
    const color = source.projects?.find(({ id }) => id === value)?.color;
    return color ? (
      <ColorDot color={color} />
    ) : (
      <Icon name="projects" className="text-muted size-4" />
    );
  }
  return by === "zustaendig" ||
    fieldOf(source.fields, by)?.type === "person" ? (
    <Avatar name={name} id={value} />
  ) : null;
}
