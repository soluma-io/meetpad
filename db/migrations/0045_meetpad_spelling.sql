-- The product is now spelled MeetPad. An organization that stored the old built-in name or landing
-- text (they equal the defaults of 0.12 to 0.36) follows the built-in default again (null); every
-- name and text an admin chose, spelled any other way, stays.
UPDATE "organization_settings" SET "app_name" = NULL WHERE "app_name" = 'Meetpad';--> statement-breakpoint
UPDATE "organization_settings" SET "landing_body" = NULL
WHERE "landing_body" = 'Meetpad is open-source scheduling with everything Cal.com does for scheduling, with no team or paid restrictions. Share a link, let people book time with you, and keep your data on your own server.';
