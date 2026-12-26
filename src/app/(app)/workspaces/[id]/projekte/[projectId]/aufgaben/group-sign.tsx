import type { ReactNode } from "react";
import { Avatar } from "@/app/_ui/actor";
import { fieldOf } from "@/app/_ui/display-options";
import { statusMark, StatusSign } from "@/app/_ui/status";
import { Sign } from "@/app/_ui/symbol";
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
    return <Sign kind="project" id={value} color={color} />;
  }
  return by === "zustaendig" ||
    fieldOf(source.fields, by)?.type === "person" ? (
    <Avatar name={name} id={value} />
  ) : null;
}
