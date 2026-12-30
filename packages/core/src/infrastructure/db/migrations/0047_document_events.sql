ALTER TABLE "documents" ADD COLUMN "failure" jsonb;--> statement-breakpoint
CREATE INDEX "webhook_endpoints_active" ON "webhook_endpoints" USING btree ("workspace_id") WHERE "webhook_endpoints"."active";--> statement-breakpoint

-- One event for each active endpoint of the workspace, in the transaction that changes the document
-- (#350). It is a trigger because documents are also written by the worker, the trash, the connectors
-- and the removal of a collection. The reconciler of the worker sends what is written here.
--
-- The trash counts as removed: `document.deleted` leaves when a document goes in, and not again when it
-- is removed for good, and `document.created` leaves when it comes back.
CREATE FUNCTION "looprag_write_document_events"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  document "documents" := CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  events text[] := '{}';
  happened_at timestamptz := clock_timestamp();
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.deleted_at IS NULL THEN events := '{document.created}'; END IF;
  ELSIF TG_OP = 'DELETE' THEN
    IF OLD.deleted_at IS NULL THEN events := '{document.deleted}'; END IF;
  ELSIF OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL THEN
    events := '{document.deleted}';
  ELSIF OLD.deleted_at IS NOT NULL AND NEW.deleted_at IS NULL THEN
    events := '{document.created}';
  -- `deleting` lasts until the end of its transaction, and `document.deleted` tells it.
  ELSIF NEW.deleted_at IS NULL AND NEW.status <> OLD.status AND NEW.status <> 'deleting' THEN
    events := '{document.status_changed}';
    IF NEW.status IN ('ready', 'failed') THEN events := events || ('document.' || NEW.status); END IF;
  END IF;

  IF events = '{}' THEN RETURN NULL; END IF;

  INSERT INTO webhook_deliveries (id, endpoint_id, event_type, payload, created_at)
  SELECT 'whd_' || replace(gen_random_uuid()::text, '-', ''), endpoint.id, event.type,
         jsonb_build_object(
           'event_id', 'evt_' || replace(gen_random_uuid()::text, '-', ''),
           'event_type', event.type,
           'data', jsonb_build_object(
                     'document_id', document.id,
                     'collection', document.collection_id,
                     'occurred_at', to_char(happened_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
                   || CASE WHEN event.type = 'document.status_changed'
                           THEN jsonb_build_object('old_status', OLD.status, 'new_status', NEW.status)
                           WHEN event.type = 'document.failed' AND document.failure IS NOT NULL
                           THEN jsonb_build_object('failure', document.failure)
                           ELSE '{}' END),
         -- A microsecond apart, so that they leave in this order.
         happened_at + event.place * interval '1 microsecond'
    FROM webhook_endpoints AS endpoint
   CROSS JOIN unnest(events) WITH ORDINALITY AS event(type, place)
   WHERE endpoint.workspace_id = document.workspace_id AND endpoint.active;
  RETURN NULL;
END $$;--> statement-breakpoint
CREATE TRIGGER "documents_write_events"
  AFTER INSERT OR DELETE OR UPDATE OF status, deleted_at ON "documents"
  FOR EACH ROW EXECUTE FUNCTION "looprag_write_document_events"();
