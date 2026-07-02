ALTER TABLE "chunks" ADD COLUMN "workspace_id" text DEFAULT 'default' NOT NULL;--> statement-breakpoint
ALTER TABLE "document_checkpoints" ADD COLUMN "workspace_id" text DEFAULT 'default' NOT NULL;--> statement-breakpoint
ALTER TABLE "elements" ADD COLUMN "workspace_id" text DEFAULT 'default' NOT NULL;--> statement-breakpoint
--> issue #60 backfill: derive workspace_id from the authoritative parent document (idempotent).
UPDATE "chunks" AS c SET "workspace_id" = d."workspace_id" FROM "documents" d WHERE c."document_id" = d."id";--> statement-breakpoint
UPDATE "elements" AS e SET "workspace_id" = d."workspace_id" FROM "documents" d WHERE e."document_id" = d."id";--> statement-breakpoint
UPDATE "document_checkpoints" AS cp SET "workspace_id" = d."workspace_id" FROM "documents" d WHERE cp."doc_id" = d."id";--> statement-breakpoint
ALTER TABLE "chunks" ADD CONSTRAINT "chunks_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_checkpoints" ADD CONSTRAINT "document_checkpoints_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "elements" ADD CONSTRAINT "elements_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "chunks_workspace_id" ON "chunks" USING btree ("workspace_id");--> statement-breakpoint
CREATE INDEX "document_checkpoints_workspace_id" ON "document_checkpoints" USING btree ("workspace_id");--> statement-breakpoint
CREATE INDEX "elements_workspace_id" ON "elements" USING btree ("workspace_id");