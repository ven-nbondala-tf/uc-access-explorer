import { GrantsClient } from "@databricks/sdk-uc-grants/v1";
import { call } from "./limiter.js";
import type { Grant } from "../index/types.js";

export interface EffectivePrivilegeInfo {
  privilege: string;
  holder?: string; // the principal the assignment is for: the group itself, a parent group, or account users
  inheritedFromType?: string;
  inheritedFromName?: string;
}

export type LiveSecurable = "catalog" | "schema" | "table" | "volume" | "function" | "secret" | "connection" | "external_location" | "storage_credential";

type Fetch = (type: LiveSecurable, fullName: string, principal: string) => Promise<EffectivePrivilegeInfo[]>;

let client: GrantsClient | undefined;

// Read-only: the effective permissions of one principal on one securable. For a group
// this includes what its parent groups hold. Every call goes through the shared
// 3-call limit and 429 retry.
const live: Fetch = async (type, fullName, principal) => {
  client ??= new GrantsClient({});
  const c = client;
  const res = await call(() =>
    c.getEffectivePermissions({ securableType: type, securableFullName: fullName, principal } as never),
  );
  const out: EffectivePrivilegeInfo[] = [];
  for (const a of res.privilegeAssignments ?? []) {
    for (const p of a.privileges ?? []) {
      out.push({
        privilege: String(p.privilege ?? "").replace(/_/g, " "),
        holder: a.principal ? String(a.principal) : undefined,
        inheritedFromType: p.inheritedFromType ? String(p.inheritedFromType) : undefined,
        inheritedFromName: p.inheritedFromName ? String(p.inheritedFromName) : undefined,
      });
    }
  }
  return out;
};

// Short cache so reopening an object does not repeat the same calls.
const TTL_MS = 30_000;
const cache = new Map<string, { at: number; value: Promise<EffectivePrivilegeInfo[]> }>();
const EXPIRED = -Infinity;

export function effectivePrivileges(
  type: LiveSecurable,
  fullName: string,
  principal: string,
  fetcher: Fetch = live,
  now = Date.now(),
): Promise<EffectivePrivilegeInfo[]> {
  const key = `${type}|${fullName}|${principal}`;
  const hit = cache.get(key);
  if (hit && now - hit.at < TTL_MS) return hit.value;
  const value = fetcher(type, fullName, principal);
  cache.set(key, { at: now, value });
  // A failed call is not remembered.
  value.catch(() => { const e = cache.get(key); if (e && e.value === value) e.at = EXPIRED; });
  return value;
}

export function clearEffectiveCache() {
  cache.clear();
}

// Read-only: the direct grants on one securable that the information_schema views do not cover.
export async function directGrants(type: "secret", fullName: string): Promise<Grant[]> {
  client ??= new GrantsClient({});
  const c = client;
  const res = await call(() => c.getPermissions({ securableType: type, securableFullName: fullName } as never));
  const out: Grant[] = [];
  for (const a of res.privilegeAssignments ?? []) {
    for (const p of a.privileges ?? []) {
      // getPermissions does not report who granted it, so grantor stays empty.
      out.push({ grantee: String(a.principal), privilege: String(p).replace(/_/g, " "), grantor: "", grantable: false });
    }
  }
  return out;
}

// Read-only: one principal's inherited permissions on one secret. Calling without a principal returns
// only the caller's row, so the check is made per principal. Rows come back attributed to that
// principal, whether it holds them itself or through a parent group.
export async function secretInheritedRows(fullName: string, principal: string): Promise<Array<{ grantee: string; privilege: string; source: string }>> {
  client ??= new GrantsClient({});
  const c = client;
  const res = await call(() => c.getEffectivePermissions({ securableType: "secret", securableFullName: fullName, principal } as never));
  const out: Array<{ grantee: string; privilege: string; source: string }> = [];
  for (const a of res.privilegeAssignments ?? []) {
    for (const p of a.privileges ?? []) {
      if (!p.inheritedFromType) continue;
      out.push({ grantee: principal, privilege: String(p.privilege ?? "").replace(/_/g, " "), source: String(p.inheritedFromType) });
    }
  }
  return out;
}
