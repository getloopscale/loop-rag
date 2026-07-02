CREATE TABLE "admin_bootstrap" (
	"id" integer PRIMARY KEY NOT NULL,
	"consumed" boolean DEFAULT false NOT NULL,
	"consumed_at" timestamp with time zone
);

--> statement-breakpoint
INSERT INTO "admin_bootstrap" ("id", "consumed") VALUES (1, false) ON CONFLICT ("id") DO NOTHING;
