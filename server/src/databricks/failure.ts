import { statusOf } from "./limiter.js";

export const REASON_403 = "the app's service principal cannot read this object's metadata";

// What a failed call means, in words the screen can show. HTTP 403 comes from the caller's own visibility
// (checked live: the same call gave an answer to one caller and 403 to another), so it is not an answer
// about the principal.
export function failureReason(e: unknown): string {
  const err = e as { message?: string };
  const status = statusOf(e);
  if (status === 403) return REASON_403;
  if (status === 429) return "rate limited (HTTP 429) after retries";
  const msg = String(err?.message ?? "").replace(/['"`][^'"`]*['"`]/g, "<name>").replace(/\s+/g, " ").slice(0, 100);
  return status ? `HTTP ${status}${msg ? ` ${msg}` : ""}` : msg || "the call failed";
}

