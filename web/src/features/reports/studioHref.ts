/** Адрес студии отчёта. */
export function studioHref(projectId: string, runId: string): string {
  return `/reports/${encodeURIComponent(projectId)}/${encodeURIComponent(runId)}/studio`
}
