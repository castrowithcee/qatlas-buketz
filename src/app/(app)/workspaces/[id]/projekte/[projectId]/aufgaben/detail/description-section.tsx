import { SafeMarkdown } from "../markdown";
import type { TaskContext } from "./context";

export function DescriptionSection({ task }: TaskContext) {
  if (task.description === "") return null;
  return <SafeMarkdown>{task.description}</SafeMarkdown>;
}
