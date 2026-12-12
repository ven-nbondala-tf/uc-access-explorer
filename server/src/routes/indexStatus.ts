import { Router } from "express";
import { indexStatus, rebuildIndex, treeCatalogs } from "../index/store.js";

export const indexRoutes = Router();

indexRoutes.get("/api/index/status", (_req, res) => {
  res.json(indexStatus());
});

// Rebuilds the in-memory index by reading Databricks again. It changes nothing in Databricks.
indexRoutes.post("/api/index/rebuild", (_req, res) => {
  void rebuildIndex();
  res.status(202).json({ started: true });
});

indexRoutes.get("/api/tree/catalogs", (req, res) => {
  res.json(treeCatalogs(req.query.internal === "1"));
});
