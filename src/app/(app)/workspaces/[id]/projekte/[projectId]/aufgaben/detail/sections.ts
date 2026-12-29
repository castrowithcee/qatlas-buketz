import { AddSection } from "./add-section";
import { AttachmentsSection } from "./attachments-section";
import { ChatSection } from "./chat-section";
import { CommentsSection } from "./comments-section";
import type { TaskSection } from "./context";
import { DependenciesSection } from "./dependencies-section";
import { DescriptionSection } from "./description-section";
import { EntriesSection } from "./entries-section";
import { LinksSection } from "./links-section";
import { ProjectsSection } from "./projects-section";
import { SubtasksSection } from "./subtasks-section";

/** The sections of a task below its values, in their order. */
export const TASK_SECTIONS: readonly TaskSection[] = [
  DescriptionSection,
  SubtasksSection,
  DependenciesSection,
  LinksSection,
  EntriesSection,
  ChatSection,
  AttachmentsSection,
  AddSection,
  ProjectsSection,
  CommentsSection,
];
