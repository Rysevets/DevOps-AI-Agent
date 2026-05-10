export interface ActiveTargetDescriptor {
  environment: string;
  name: string;
  host: string;
  path: string;
  label: string;
  summary: string;
  selectionRequired: boolean;
}

export function describeActiveTarget(taskState: Record<string, unknown> | null | undefined): ActiveTargetDescriptor {
  const environment = stringValue(taskState?.active_target_environment);
  const name = stringValue(taskState?.active_target_name);
  const host = stringValue(taskState?.active_target_host);
  const path = stringValue(taskState?.active_target_path);
  const label = [environment || name, host, path].filter(Boolean).join(" · ");
  const summary = host && path ? `${host} · ${path}` : host || path || "";
  return {
    environment,
    name,
    host,
    path,
    label,
    summary,
    selectionRequired: Boolean(taskState?.target_selection_required)
  };
}

function stringValue(value: unknown) {
  return typeof value === "string" && value.trim() ? value.trim() : "";
}
