import { Router } from "express";

export const health = Router();
health.get("/api/health", (_req, res) => {
  res.json({ ok: true, name: "uc-access-explorer", mode: "auditor" });
});
