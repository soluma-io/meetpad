ALTER TABLE "hosted_account" ADD COLUMN "seat_amount" integer;--> statement-breakpoint
ALTER TABLE "hosted_account" ADD COLUMN "seat_currency" text;--> statement-breakpoint
ALTER TABLE "hosted_account" ADD COLUMN "seat_interval" text;--> statement-breakpoint
ALTER TABLE "hosted_account" ADD CONSTRAINT "hosted_account_seat_interval" CHECK ("hosted_account"."seat_interval" IN ('monthly', 'yearly'));