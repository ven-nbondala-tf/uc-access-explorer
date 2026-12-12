// Tables that Databricks creates behind the scenes. The REST list APIs do not return them,
// and information_schema does. They are not objects anyone grants access to, so the index
// and the tree leave them out.
//   __materialization_mat_<uuid>_<suffix>  backing table of a materialized view or metric view
//                                           (the suffix can be a letter or the view name, REST lists some of these)
//   event_log_<uuid>                       event log of a pipeline
const UUID = "[0-9a-f]{8}_[0-9a-f]{4}_[0-9a-f]{4}_[0-9a-f]{4}_[0-9a-f]{12}";
const MATERIALIZATION = new RegExp(`^__materialization_mat_${UUID}_.+$`);
const EVENT_LOG = new RegExp(`^event_log_${UUID}$`);

export function isInternalTable(name: string): boolean {
  return MATERIALIZATION.test(name) || EVENT_LOG.test(name);
}
