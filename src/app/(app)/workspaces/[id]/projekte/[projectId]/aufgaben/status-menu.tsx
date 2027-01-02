import type { StatusMark } from "@/app/_ui/status";
import type { Color, StatusCategory } from "@/lib/catalogs";

export type StatusChoice = {
  id: string;
  name: string;
  active?: boolean;
  category: StatusCategory;
  mark: StatusMark;
  color?: Color;
  listId?: string;
};
