// Reads settings from the environment. Never logs values.
export interface Config {
  port: number;
  warehouseId: string | undefined;
  // Display names for workspace IDs. Falls back to the ID.
  workspaceLabels: Map<string, string>;
  // The workspace the app runs in, when the platform tells it.
  workspaceId: string | undefined;
}

// "id=label,id=label". Blank entries and entries without a label are ignored.
export function parseWorkspaceLabels(raw: string | undefined): Map<string, string> {
  const out = new Map<string, string>();
  for (const part of (raw ?? "").split(",")) {
    const i = part.indexOf("=");
    if (i < 1) continue;
    const id = part.slice(0, i).trim();
    const label = part.slice(i + 1).trim();
    if (id && label) out.set(id, label);
  }
  return out;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  return {
    port: Number(env.DATABRICKS_APP_PORT ?? env.PORT ?? 8000),
    warehouseId: env.WAREHOUSE_ID || undefined,
    workspaceLabels: parseWorkspaceLabels(env.WORKSPACE_LABELS),
    workspaceId: env.DATABRICKS_WORKSPACE_ID || undefined,
  };
}

// Names only, never values. Used by the task 0 route to record which
// variables the platform injects into the app.
export function envVariableNames(env: NodeJS.ProcessEnv = process.env): string[] {
  return Object.keys(env).sort();
}
