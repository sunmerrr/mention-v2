CREATE TABLE "monitoring_sent_briefings" (
	"delivery_id" text PRIMARY KEY NOT NULL,
	"day" date NOT NULL,
	"format" text NOT NULL,
	"message_id" text NOT NULL,
	"sent_at" timestamp with time zone NOT NULL,
	"sent_content" text NOT NULL,
	"report" jsonb
);
--> statement-breakpoint
-- Receipts are authoritative. A refreshed preview alone is never a delivery.
CREATE FUNCTION archive_confirmed_briefings(snapshot_id integer) RETURNS void
LANGUAGE sql AS $$
  INSERT INTO monitoring_sent_briefings(delivery_id, day, format, message_id, sent_at, sent_content, report)
  SELECT d.body->>'id', (d.body->>'day')::date,
    CASE d.table_name WHEN 'briefing_image_deliveries' THEN 'image' ELSE 'text' END,
    d.body->>'message_id', (d.body->>'updated_at')::timestamptz, d.body->>'text', r.report
  FROM migration_native_records d
  LEFT JOIN LATERAL (
    SELECT (b.body->>'payload')::jsonb AS report FROM migration_native_records b
    WHERE b.snapshot_pk = d.snapshot_pk AND b.table_name = 'daily_briefings'
      AND b.body->>'day' = d.body->>'day'
      AND b.body->>'digest' = CASE WHEN d.table_name = 'briefing_image_deliveries'
        THEN (d.body->>'text')::jsonb->>'report_digest' ELSE d.body->>'report_digest' END
    ORDER BY b.pk LIMIT 1
  ) r ON true
  WHERE d.snapshot_pk = snapshot_id AND d.table_name IN ('briefing_image_deliveries','briefing_deliveries')
    AND d.body->>'state' = 'succeeded' AND d.body->>'message_id' ~ '^[1-9][0-9]*$'
  ON CONFLICT (delivery_id) DO UPDATE SET report = excluded.report
  WHERE monitoring_sent_briefings.report IS NULL AND excluded.report IS NOT NULL
    AND monitoring_sent_briefings.message_id = excluded.message_id
    AND monitoring_sent_briefings.sent_content = excluded.sent_content;
$$;
--> statement-breakpoint
CREATE FUNCTION archive_imported_briefings() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM archive_confirmed_briefings(NEW.pk);
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER archive_imported_briefings AFTER UPDATE OF complete ON migration_native_snapshots
FOR EACH ROW WHEN (NEW.complete AND NOT OLD.complete) EXECUTE FUNCTION archive_imported_briefings();
--> statement-breakpoint
SELECT archive_confirmed_briefings(pk) FROM migration_native_snapshots WHERE complete ORDER BY pk;
--> statement-breakpoint
-- Rotation is transactional with publication. The migration high-water mark protects
-- historical generations for a separate, explicitly approved cleanup.
CREATE FUNCTION rotate_monitoring_generation() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE retired integer;
BEGIN
  SELECT generation_pk INTO retired FROM monitoring_projection_state WHERE key='previous';
  INSERT INTO monitoring_projection_state(key,generation_pk) VALUES ('previous',OLD.generation_pk)
    ON CONFLICT(key) DO UPDATE SET generation_pk=excluded.generation_pk,updated_at=now();
  IF retired IS NULL OR retired <= TG_ARGV[0]::integer OR EXISTS
    (SELECT FROM monitoring_projection_state WHERE generation_pk=retired) THEN RETURN NEW; END IF;
  DELETE FROM monitoring_labels l USING monitoring_conversations c
    WHERE l.conversation_pk=c.pk AND c.generation_pk=retired;
  DELETE FROM monitoring_summaries WHERE generation_pk=retired;
  DELETE FROM monitoring_conversations WHERE generation_pk=retired;
  DELETE FROM monitoring_generations WHERE pk=retired;
  RETURN NEW;
END $$;
--> statement-breakpoint
DO $$
DECLARE baseline integer;
BEGIN
  PERFORM pg_advisory_xact_lock(271812,1);
  SELECT coalesce(max(pk),0) INTO baseline FROM monitoring_generations;
  INSERT INTO monitoring_projection_state(key,generation_pk)
    SELECT 'previous',max(g.pk) FROM monitoring_generations g
      JOIN monitoring_projection_state a ON a.key='active' AND g.pk<a.generation_pk
    HAVING max(g.pk) IS NOT NULL ON CONFLICT(key) DO NOTHING;
  EXECUTE format('CREATE TRIGGER rotate_monitoring_generation AFTER UPDATE OF generation_pk ON monitoring_projection_state
    FOR EACH ROW WHEN (NEW.key=''active'' AND OLD.generation_pk<>NEW.generation_pk)
    EXECUTE FUNCTION rotate_monitoring_generation(%L)',baseline);
END $$;
