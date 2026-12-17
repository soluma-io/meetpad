-- The audit log stays append-only (ADR-0017) with one exception (ADR-0024): deleting an organization
-- deletes its audit log too. The deleting transaction names the organization in
-- `app.audit_delete_organization`. Rows then go only for the table's owner, and only that
-- organization's. UPDATE and TRUNCATE are refused as before, and so is everything the app role
-- tries: it is not the owner, whatever it sets.
DROP TRIGGER "audit_event_no_update_delete" ON "audit_event";--> statement-breakpoint
CREATE TRIGGER "audit_event_no_update" BEFORE UPDATE ON "audit_event" FOR EACH STATEMENT EXECUTE FUNCTION "audit_event_append_only"();--> statement-breakpoint
-- A cascade from "organization" runs as the table's owner, whoever deleted the organization: so the
-- role that logged in (session_user) must be the owner as well, or a member of it.
CREATE FUNCTION "audit_event_delete_allowed"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  table_owner oid := (SELECT relowner FROM pg_class WHERE oid = TG_RELID);
BEGIN
  IF coalesce(current_setting('app.audit_delete_organization', true), '') = ''
     OR NOT pg_has_role(current_user, table_owner, 'MEMBER')
     OR NOT pg_has_role(session_user, table_owner, 'MEMBER') THEN
    RAISE EXCEPTION 'audit_event is append-only';
  END IF;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE FUNCTION "audit_event_delete_named"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD."organization_id" IS DISTINCT FROM current_setting('app.audit_delete_organization', true) THEN
    RAISE EXCEPTION 'audit_event is append-only';
  END IF;
  RETURN OLD;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "audit_event_no_delete" BEFORE DELETE ON "audit_event" FOR EACH STATEMENT EXECUTE FUNCTION "audit_event_delete_allowed"();--> statement-breakpoint
CREATE TRIGGER "audit_event_delete_named" BEFORE DELETE ON "audit_event" FOR EACH ROW EXECUTE FUNCTION "audit_event_delete_named"();
