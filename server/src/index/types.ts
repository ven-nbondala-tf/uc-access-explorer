export type ObjectType = "catalog" | "schema" | "table" | "view" | "volume" | "function" | "connection" | "secret" | "external_location" | "storage_credential";

// Objects that sit directly under the metastore. They inherit nothing and have no USE requirements.
export const TOP_LEVEL: ObjectType[] = ["connection", "external_location", "storage_credential"];
export const isTopLevel = (t: ObjectType) => TOP_LEVEL.includes(t);

// One direct grant row. Only rows with inherited_from = 'NONE' are kept.
export interface Grant {
  grantee: string;
  privilege: string;
  grantor: string;
  grantable: boolean;
}

export interface IndexedObject {
  type: ObjectType;
  fullName: string;
  parent?: string; // full name of the parent object
  owner?: string;
  grants: Grant[];
  // True when the app could not read this object's grants. The empty list then means "not confirmed".
  grantsUnconfirmed?: boolean;
  // External locations and storage credentials only. Read from the bindings API; not confirmed when it failed.
  bindings?: Array<{ workspaceId: number; bindingType?: string }>;
  bindingsFailed?: boolean;
  // External locations only: read with one call each.
  isolationMode?: "ISOLATED" | "OPEN";
  isolationFailed?: boolean;
}

export interface CatalogInfo {
  name: string;
  owner?: string;
  isolationMode?: string;
  catalogType?: string;
  // True when a shared or foreign catalog lists no contents in information_schema.
  // Live per-object checks for these come in phase 2.
  notIndexed?: boolean;
  // True when reading this catalog's contents failed. Its counts are then "not confirmed", not zero.
  failed?: boolean;
  // Only set for isolated catalogs.
  bindings?: Array<{ workspaceId: number; bindingType?: string }>;
}

export interface Index {
  builtAt: string;
  durationMs: number;
  catalogs: Map<string, CatalogInfo>;
  objects: Map<string, IndexedObject>; // key: `${type}:${fullName}`
  metastoreGrants: Grant[];
  timings: { phase: string; ms: number }[];
  perCatalog: { objects: number; grants: number; ms: number; failed: boolean }[];
  queries: number;
  warnings: { catalogType: string; message: string }[];
  hiddenInternalTables: number;
  // Secrets are indexed after the rest. Failures are counted here so the screens can say "not confirmed".
  secretStatus: { schemas: number; listFailed: number; grantsFailed: number; reasons: Record<string, number> };
  // Types of objects outside the catalogs whose views could not be read.
  outsideFailed: string[];
}

export const objectKey = (type: ObjectType, fullName: string) => `${type}:${fullName}`;
