CREATE TABLE "funnel_event" (
	"id" text PRIMARY KEY NOT NULL,
	"step" text NOT NULL,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	"organization_id" text DEFAULT COALESCE(NULLIF(current_setting('app.organization_id', true), ''), 'default') NOT NULL,
	CONSTRAINT "funnel_event_organization_id_key" UNIQUE("organization_id","id")
);
--> statement-breakpoint
ALTER TABLE "funnel_event" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "hosted_account" (
	"id" text PRIMARY KEY NOT NULL,
	"plan" text NOT NULL,
	"interval" text DEFAULT 'monthly' NOT NULL,
	"trial_ends_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"customer_id" text,
	"subscription_id" text,
	"subscription_status" text,
	"subscription_item_id" text,
	"seats" integer,
	"current_period_end" timestamp with time zone,
	"cancel_at_period_end" boolean DEFAULT false NOT NULL,
	"ended_at" timestamp with time zone,
	"checkout_session_id" text,
	"checkout_attempt" integer DEFAULT 0 NOT NULL,
	"sent_stages" text[] DEFAULT '{}'::text[] NOT NULL,
	"deletion_notice_at" timestamp with time zone,
	"setup_done" text[] DEFAULT '{}'::text[] NOT NULL,
	"organization_id" text DEFAULT COALESCE(NULLIF(current_setting('app.organization_id', true), ''), 'default') NOT NULL,
	CONSTRAINT "hosted_account_organization_id_key" UNIQUE("organization_id","id"),
	CONSTRAINT "hosted_account_interval" CHECK ("hosted_account"."interval" IN ('monthly', 'yearly'))
);
--> statement-breakpoint
ALTER TABLE "hosted_account" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "signup" (
	"id" text PRIMARY KEY NOT NULL,
	"token_hash" text NOT NULL,
	"email" text NOT NULL,
	"name" text DEFAULT '' NOT NULL,
	"code_hash" text,
	"code_expires_at" timestamp with time zone,
	"code_attempts" integer DEFAULT 0 NOT NULL,
	"verified_at" timestamp with time zone,
	"provider" text,
	"provider_account_id" text,
	"plan" text NOT NULL,
	"interval" text NOT NULL,
	"locale" text NOT NULL,
	"time_zone" text,
	"organization_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "signup" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "funnel_event" ADD CONSTRAINT "funnel_event_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hosted_account" ADD CONSTRAINT "hosted_account_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "signup" ADD CONSTRAINT "signup_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "funnel_event_step_idx" ON "funnel_event" USING btree ("organization_id","step");--> statement-breakpoint
CREATE UNIQUE INDEX "hosted_account_organization_idx" ON "hosted_account" USING btree ("organization_id");--> statement-breakpoint
CREATE UNIQUE INDEX "hosted_account_customer_idx" ON "hosted_account" USING btree ("customer_id");--> statement-breakpoint
CREATE UNIQUE INDEX "signup_token_idx" ON "signup" USING btree ("token_hash");--> statement-breakpoint
CREATE INDEX "signup_email_idx" ON "signup" USING btree ("email");--> statement-breakpoint
CREATE INDEX "signup_expires_idx" ON "signup" USING btree ("expires_at");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "funnel_event" AS PERMISSIVE FOR ALL TO public USING ("organization_id" = current_setting('app.organization_id', true)) WITH CHECK ("organization_id" = current_setting('app.organization_id', true));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "hosted_account" AS PERMISSIVE FOR ALL TO public USING ("organization_id" = current_setting('app.organization_id', true)) WITH CHECK ("organization_id" = current_setting('app.organization_id', true));