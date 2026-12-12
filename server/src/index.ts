import express from "express";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig } from "./config.js";
import { health } from "./routes/health.js";
import { task0 } from "./routes/task0.js";
import { accessRoutes } from "./routes/access.js";
import { indexRoutes } from "./routes/indexStatus.js";
import { inventoryRoutes } from "./routes/inventory.js";
import { rebuildIndex } from "./index/store.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const webDist = path.resolve(here, "../../web/dist");

const app = express();
app.disable("x-powered-by");
app.use(health);
app.use(task0);
app.use(indexRoutes);
app.use(accessRoutes);
app.use(inventoryRoutes);
app.use(express.static(webDist));

const { port } = loadConfig();
app.listen(port, () => {
  console.log(`uc-access-explorer listening on port ${port}`);
  // Build the index in the background. The server answers while it builds.
  void rebuildIndex();
});
