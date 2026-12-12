import { describe, expect, it } from "vitest";
import { Limiter, isRateLimited, withRetry } from "../src/databricks/limiter.js";

describe("Limiter", () => {
  it("never runs more than 3 calls at once", async () => {
    const limiter = new Limiter(3);
    let active = 0;
    let peak = 0;
    const task = async () => {
      active++;
      peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, 10));
      active--;
    };
    await Promise.all(Array.from({ length: 12 }, () => limiter.run(task)));
    expect(peak).toBe(3);
  });
});

describe("withRetry", () => {
  const noSleep = async () => {};
  it("retries on 429 and then succeeds", async () => {
    let n = 0;
    const result = await withRetry(
      async () => {
        if (++n < 3) throw Object.assign(new Error("Too Many Requests"), { status: 429 });
        return "ok";
      },
      { sleep: noSleep },
    );
    expect(result).toBe("ok");
    expect(n).toBe(3);
  });
  it("does not retry other errors", async () => {
    let n = 0;
    await expect(
      withRetry(async () => { n++; throw new Error("403 forbidden"); }, { sleep: noSleep }),
    ).rejects.toThrow("403");
    expect(n).toBe(1);
  });
  it("gives up after the retry cap", async () => {
    let n = 0;
    await expect(
      withRetry(async () => { n++; throw Object.assign(new Error("429"), { status: 429 }); }, { retries: 2, sleep: noSleep }),
    ).rejects.toThrow();
    expect(n).toBe(3);
  });
  it("recognises a 429 by message", () => {
    expect(isRateLimited(new Error("request failed: 429"))).toBe(true);
    expect(isRateLimited(new Error("not found"))).toBe(false);
  });
});

describe("SDK errors", () => {
  it("treats a 429 nested under httpErr as rate limited", async () => {
    const { isRateLimited, statusOf } = await import("../src/databricks/limiter.js");
    const err = Object.assign(new Error(""), { httpErr: { statusCode: 429 } });
    expect(statusOf(err)).toBe(429);
    expect(isRateLimited(err)).toBe(true);
    expect(isRateLimited(Object.assign(new Error(""), { httpErr: { statusCode: 403 } }))).toBe(false);
  });
});
