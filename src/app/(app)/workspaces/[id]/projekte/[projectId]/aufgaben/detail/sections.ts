import { AttachmentsSection } from "./attachments-section";
import { CommentsSection } from "./comments-section";
import type { TaskSection } from "./context";
import { DependenciesSection } from "./dependencies-section";
import { DescriptionSection } from "./description-section";
import { DetailsSection } from "./details-section";
import { HistorySection } from "./history-section";
import { LinksSection } from "./links-section";
import { ProjectsSection } from "./projects-section";
import { SubtasksSection } from "./subtasks-section";

/** The sections of a task in their order. */
export const TASK_SECTIONS: readonly TaskSection[] = [
  DetailsSection,
  DescriptionSection,
  LinksSection,
  SubtasksSection,
  DependenciesSection,
  AttachmentsSection,
  CommentsSection,
  ProjectsSection,
  HistorySection,
];
