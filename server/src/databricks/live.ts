import { runSelect, sqlString } from "./sql.js";
import type { ObjectType } from "../index/types.js";

// Builds the query that reads one object's inherited rows straight from the views.
export function inheritedRowsQuery(type: ObjectType, fullName: string): string {
  const p = fullName.split(".");
  const [c, s, n] = [p[0], p[1], p[2]];
  const cols = "grantee, privilege_type, inherited_from";
  const notDirect = "inherited_from <> 'NONE'";
  switch (type) {
    case "catalog":
      return `SELECT ${cols} FROM system.information_schema.catalog_privileges WHERE catalog_name = ${sqlString(c)} AND ${notDirect}`;
    case "schema":
      return `SELECT ${cols} FROM system.information_schema.schema_privileges WHERE catalog_name = ${sqlString(c)} AND schema_name = ${sqlString(s)} AND ${notDirect}`;
    case "table":
    case "view":
      return `SELECT ${cols} FROM system.information_schema.table_privileges WHERE table_catalog = ${sqlString(c)} AND table_schema = ${sqlString(s)} AND table_name = ${sqlString(n)} AND ${notDirect}`;
    case "volume":
      return `SELECT ${cols} FROM system.information_schema.volume_privileges WHERE volume_catalog = ${sqlString(c)} AND volume_schema = ${sqlString(s)} AND volume_name = ${sqlString(n)} AND ${notDirect}`;
    case "connection":
      return `SELECT ${cols} FROM system.information_schema.connection_privileges WHERE connection_name = ${sqlString(c)} AND ${notDirect}`;
    case "external_location":
      return `SELECT ${cols} FROM system.information_schema.external_location_privileges WHERE external_location_name = ${sqlString(c)} AND ${notDirect}`;
    case "storage_credential":
      return `SELECT ${cols} FROM system.information_schema.storage_credential_privileges WHERE storage_credential_name = ${sqlString(c)} AND ${notDirect}`;
    case "secret":
      throw new Error("Secrets have no privileges view");
    case "function":
      return `SELECT ${cols} FROM system.information_schema.routine_privileges WHERE routine_catalog = ${sqlString(c)} AND routine_schema = ${sqlString(s)} AND routine_name = ${sqlString(n)} AND ${notDirect}`;
  }
}

export async function liveInheritedRows(warehouseId: string, type: ObjectType, fullName: string) {
  const res = await runSelect(warehouseId, inheritedRowsQuery(type, fullName));
  return res.rows.map((r) => ({ grantee: String(r[0]), privilege: String(r[1]), source: String(r[2]) }));
}
