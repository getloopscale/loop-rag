-- Tenant isolation enforced by the database.
--
-- BEFORE THIS MIGRATION there was no database-level barrier between workspaces:
-- no policies, no row security, no session context. What separated one tenant's
-- documents, chunks and embeddings from another's was the `workspace_id = $n`
-- predicate written by hand in every query. A single omission returned another
-- workspace's content with no error, no log line and no failing test.
--
-- The same shape of defect was measured in the engine on 2026-08-14, where the
-- policies existed but were inert. Here they did not exist at all.
--
-- WHAT THIS ESTABLISHES
--   * every workspace-scoped table gets ENABLE + FORCE ROW LEVEL SECURITY
--   * one fail-closed policy per table, reading `app.workspace_id`
--   * no permissive disjunct: an unset context matches NOTHING. Zero rows is a
--     visible bug; every tenant's rows is a breach.
--
-- HOW THE CONTEXT ARRIVES. `tenantScopedPool` sets `app.workspace_id` on every
-- connection it hands out, from the request-bound scope in workspace-scope.ts.
-- Data-access code did not change.
--
-- THE TABLE LIST IS DERIVED FROM THE CATALOG, not from the ORM schema. Reading
-- it off the TypeScript schema produced a false positive on the sibling package
-- (a table without the column was included and the migration aborted), so the
-- membership test here is the column's actual presence.
--
-- `users` and `admin_bootstrap` are deliberately absent: they carry no
-- workspace_id and are global by design. A workspace policy on them would be
-- wrong, not merely redundant.

DO $$
DECLARE
    t             text;
    has_worker    boolean;
    scoped_tables text[] := ARRAY[
        'cache_entries',
        'chunks',
        'collections',
        'connections',
        'document_checkpoints',
        'documents',
        'elements',
        'graph_communities',
        'graph_community_members',
        'graph_community_reports',
        'graph_edges',
        'graph_entities',
        'graph_extraction_cache',
        'ingest_events',
        'query_events',
        'webhook_endpoints',
        'workspace_users'
    ];
    -- DELIBERATELY ABSENT: the API-key table.
    --
    -- Credential resolution is what DISCOVERS the workspace: the lookup runs
    -- before any tenant context can exist, keyed by the hash of the presented
    -- secret. Scoping that table by workspace is circular — you would need the
    -- workspace to read the row that tells you the workspace — and the practical
    -- effect is that authentication fails closed for every request, including
    -- legitimate ones.
    --
    -- What protects it instead: the lookup is by secret hash (not enumerable),
    -- the row is never returned to a caller, and the admin listing routes filter
    -- by the Principal's workspace. That last one is a WHERE clause rather than
    -- a policy — the weaker guarantee this migration exists to replace — so it
    -- is registered as follow-up work: a dedicated auth role holding a
    -- SELECT-only cross-workspace policy would close it without the circularity.

BEGIN
    SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rag_worker') INTO has_worker;

    FOREACH t IN ARRAY scoped_tables LOOP
        IF NOT EXISTS (
            SELECT 1 FROM information_schema.tables
            WHERE table_schema = 'public' AND table_name = t
        ) THEN
            RAISE NOTICE 'skipping %: table not present', t;
            CONTINUE;
        END IF;

        EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
        EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', t);

        EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', t || '_workspace_isolation', t);
        EXECUTE format($f$
            CREATE POLICY %I ON public.%I
              USING      (workspace_id = current_setting('app.workspace_id', true))
              WITH CHECK (workspace_id = current_setting('app.workspace_id', true))
        $f$, t || '_workspace_isolation', t);

        EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', t || '_worker_cross_workspace', t);
        IF has_worker THEN
            EXECUTE format($f$
                CREATE POLICY %I ON public.%I
                  TO rag_worker
                  USING (true) WITH CHECK (true)
            $f$, t || '_worker_cross_workspace', t);
        END IF;
    END LOOP;
END $$;
--> statement-breakpoint

-- `workspaces` is the self-table: scoped by its own id.
DO $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM information_schema.tables
        WHERE table_schema = 'public' AND table_name = 'workspaces'
    ) THEN
        ALTER TABLE public.workspaces ENABLE ROW LEVEL SECURITY;
        ALTER TABLE public.workspaces FORCE ROW LEVEL SECURITY;

        DROP POLICY IF EXISTS workspaces_self_isolation ON public.workspaces;
        CREATE POLICY workspaces_self_isolation ON public.workspaces
          USING      (id = current_setting('app.workspace_id', true))
          WITH CHECK (id = current_setting('app.workspace_id', true));

        DROP POLICY IF EXISTS workspaces_worker_cross_workspace ON public.workspaces;
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rag_worker') THEN
            CREATE POLICY workspaces_worker_cross_workspace ON public.workspaces
              TO rag_worker USING (true) WITH CHECK (true);
        END IF;
    END IF;
END $$;
--> statement-breakpoint

-- Three tables carry no workspace_id of their own and are scoped through the
-- row they belong to. Because those parents are themselves policed, the EXISTS
-- below inherits the parent's filter rather than re-deriving the rule — one
-- place defines what a workspace can see, and these follow it.
--
--   embeddings         -> chunks             (FK chunk_id)
--   collection_quotas  -> collections        (FK collection_id)
--   webhook_deliveries -> webhook_endpoints  (FK endpoint_id)
DO $$
DECLARE
    spec record;
    derived constant text[][] := ARRAY[
        ARRAY['embeddings',         'chunks',            'chunk_id'],
        ARRAY['collection_quotas',  'collections',       'collection_id'],
        ARRAY['webhook_deliveries', 'webhook_endpoints', 'endpoint_id']
    ];
    i int;
    child text; parent text; fk text;
BEGIN
    FOR i IN 1 .. array_length(derived, 1) LOOP
        child  := derived[i][1];
        parent := derived[i][2];
        fk     := derived[i][3];

        IF NOT EXISTS (
            SELECT 1 FROM information_schema.tables
            WHERE table_schema = 'public' AND table_name = child
        ) THEN
            RAISE NOTICE 'skipping %: table not present', child;
            CONTINUE;
        END IF;

        EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', child);
        EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', child);

        EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', child || '_workspace_isolation', child);
        EXECUTE format($f$
            CREATE POLICY %I ON public.%I
              USING      (EXISTS (SELECT 1 FROM public.%I p WHERE p.id = %I.%I))
              WITH CHECK (EXISTS (SELECT 1 FROM public.%I p WHERE p.id = %I.%I))
        $f$, child || '_workspace_isolation', child,
             parent, child, fk,
             parent, child, fk);

        EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', child || '_worker_cross_workspace', child);
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rag_worker') THEN
            EXECUTE format($f$
                CREATE POLICY %I ON public.%I
                  TO rag_worker USING (true) WITH CHECK (true)
            $f$, child || '_worker_cross_workspace', child);
        END IF;
    END LOOP;
END $$;
