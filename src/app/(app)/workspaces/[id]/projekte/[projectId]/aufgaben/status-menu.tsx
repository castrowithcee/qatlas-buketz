import type { StatusMark } from "@/app/_ui/status";
import type { StatusCategory } from "@/lib/catalogs";

export type StatusChoice = {
  id: string;
  name: string;
  category: StatusCategory;
  mark: StatusMark;
};
