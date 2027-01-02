import { numberFormat } from "@/i18n/formats";
import { SOURCE_LOCALE } from "@/i18n/locales";

export function fileSize(bytes: number): string {
  const units = ["B", "KB", "MB", "GB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${numberFormat(SOURCE_LOCALE, { maximumFractionDigits: unit ? 1 : 0 }).format(value)} ${units[unit]}`;
}
