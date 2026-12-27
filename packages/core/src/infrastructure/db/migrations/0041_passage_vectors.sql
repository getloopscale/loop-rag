-- The search ranks the passages of one customer, and the vector index covered all of them together:
-- a customer with a small share of the table got few of its passages back, or none (#217).
--
-- The vectors get a table of their own, partitioned by workspace, at half precision and stored
-- inside the row: ranking every passage of a customer is then fast enough for most of them. The
-- vector index has only the rows with `in_index`, which are the ones of large workspaces.
--
-- `embeddings` stays, with every write of this release and of the previous one, and a trigger copies
-- them. The previous release can still run on this database. It then ranks a large collection
-- without an index: the same results or better, and slower.
ALTER TABLE "chunks" ADD CONSTRAINT "chunks_workspace_id_id_unique" UNIQUE("workspace_id","id");--> statement-breakpoint
DROP INDEX "chunks_workspace_id";--> statement-breakpoint
CREATE TABLE "passage_vectors" (
	"workspace_id" text NOT NULL,
	"collection_id" text NOT NULL,
	"document_id" text NOT NULL,
	"chunk_id" text NOT NULL,
	"provider" text NOT NULL,
	"model" text NOT NULL,
	"in_index" boolean DEFAULT false NOT NULL,
	"vector" halfvec(1536) STORAGE PLAIN NOT NULL,
	CONSTRAINT "passage_vectors_workspace_id_chunk_id_provider_model_pk" PRIMARY KEY("workspace_id","chunk_id","provider","model"),
	CONSTRAINT "passage_vectors_chunk_fk" FOREIGN KEY ("workspace_id","chunk_id") REFERENCES "public"."chunks"("workspace_id","id") ON DELETE cascade ON UPDATE no action
) PARTITION BY HASH ("workspace_id");--> statement-breakpoint
DO $$
DECLARE
  part text;
BEGIN
  FOR n IN 0..31 LOOP
    EXECUTE format('CREATE TABLE %I PARTITION OF passage_vectors FOR VALUES WITH (MODULUS 32, REMAINDER %s)',
                   'passage_vectors_p' || lpad(n::text, 2, '0'), n);
  END LOOP;
END $$;--> statement-breakpoint
CREATE FUNCTION copy_passage_vector() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO passage_vectors (workspace_id, collection_id, document_id, chunk_id, provider, model, vector)
  SELECT c.workspace_id, c.collection_id, c.document_id, c.id, NEW.provider, NEW.model, NEW.vector::halfvec(1536)
    FROM chunks c WHERE c.id = NEW.chunk_id
  ON CONFLICT (workspace_id, chunk_id, provider, model) DO UPDATE SET vector = EXCLUDED.vector;
  RETURN NULL;
END $$;--> statement-breakpoint
CREATE TRIGGER "embeddings_copy_passage_vector" AFTER INSERT OR UPDATE OF "vector" ON "embeddings"
  FOR EACH ROW EXECUTE FUNCTION copy_passage_vector();--> statement-breakpoint
-- The owner of the tables is under their policies too, and this copy crosses every workspace.
ALTER TABLE "chunks" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "embeddings" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
INSERT INTO passage_vectors (workspace_id, collection_id, document_id, chunk_id, provider, model, vector)
SELECT c.workspace_id, c.collection_id, c.document_id, c.id, e.provider, e.model, e.vector::halfvec(1536)
  FROM chunks c JOIN embeddings e ON e.chunk_id = c.id
 ORDER BY c.workspace_id, c.collection_id, c.document_id, c.index;--> statement-breakpoint
ALTER TABLE "chunks" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "embeddings" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE INDEX "passage_vectors_scope" ON "passage_vectors" USING btree ("workspace_id","collection_id","in_index");--> statement-breakpoint
CREATE INDEX "passage_vectors_nearest" ON "passage_vectors" USING hnsw ("vector" halfvec_cosine_ops) WHERE in_index;--> statement-breakpoint
DROP INDEX "embeddings_vector_hnsw";--> statement-breakpoint
-- The same policies go on each partition, because the grants reach them too and a query can name one.
DO $$
DECLARE
  target text;
BEGIN
  FOR target IN
    SELECT 'passage_vectors' UNION ALL SELECT 'passage_vectors_p' || lpad(n::text, 2, '0') FROM generate_series(0, 31) n
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', target);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', target);
    EXECUTE format($f$
      CREATE POLICY %I ON %I
        USING      (workspace_id = current_setting('app.workspace_id', true))
        WITH CHECK (workspace_id = current_setting('app.workspace_id', true))
    $f$, target || '_workspace_isolation', target);
    -- The worker chooses the workspaces that go to the vector index.
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rag_worker') THEN
      EXECUTE format('CREATE POLICY %I ON %I TO rag_worker USING (true) WITH CHECK (true)',
                     target || '_worker_cross_workspace', target);
    END IF;
  END LOOP;
END $$;
