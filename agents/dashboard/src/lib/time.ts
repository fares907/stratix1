const RTF = new Intl.RelativeTimeFormat("ar-EG", { numeric: "auto" });

/** «قبل 5 دقائق»، «أمس» */
export function ago(iso: string): string {
  const minutes = Math.round((Date.parse(iso) - Date.now()) / 60_000);
  if (minutes > -1) return "دلوقتي";
  if (minutes > -60) return RTF.format(minutes, "minute");
  if (minutes > -60 * 24) return RTF.format(Math.round(minutes / 60), "hour");
  return RTF.format(Math.round(minutes / 1440), "day");
}
