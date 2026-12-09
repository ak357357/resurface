/** Copy a measurement report as plain text, so it can be pasted into a mail or a drawing note. */
import type { App } from "../app/App";

export function reportText(title: string, rows: [string, string][], notes: string[] = []): string {
  const w = Math.max(0, ...rows.map((r) => r[0].length));
  return [title, ...rows.map(([k, v]) => `${k.padEnd(w)}  ${v}`), ...notes, `Resurface · ${new Date().toLocaleDateString()}`].join("\n");
}

export async function copyReport(app: App, text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    app.toast("success", "Report copied");
  } catch {
    app.toast("error", "Could not copy the report");
  }
}
