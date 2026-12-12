#!/usr/bin/env bash
# Deploys the app with a bundle: bundle deploy, then bundle run.
# It creates no secrets and changes no grants. The owner's setup steps are
# printed at the end (see docs/setup-auditor.md).
set -euo pipefail
cd "$(dirname "$0")/.."

if [ -f .env ]; then set -a; . ./.env; set +a; fi
: "${BUNDLE_VAR_warehouse_id:?Set BUNDLE_VAR_warehouse_id in .env (see .env.example)}"

npm install
npm run build
databricks bundle deploy
databricks bundle run uc_access_explorer

echo
echo "Deployed. Now do the setup steps in docs/setup-auditor.md as the workspace owner."
