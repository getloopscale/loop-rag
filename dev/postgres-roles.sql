-- The two runtime roles looprag's contract requires, for LOCAL DEVELOPMENT ONLY.
--
-- Mounted by docker-compose.yaml into /docker-entrypoint-initdb.d/, so it runs once, when
-- the volume is created. On an existing volume, apply it by hand (it is idempotent):
--
--   psql postgresql://looprag:looprag@localhost:5432/looprag -f dev/postgres-roles.sql
--
-- WHY. The user compose creates (`looprag`) is a superuser, and a superuser ignores the row
-- level security of migration 0027. The server refuses to boot as one, and the worker
-- refuses any role that is not a contained member of `rag_worker` (loopscale#474).
--
-- Privileges are NOT granted here. The migrate command grants both roles on every run,
-- so creating a role before or after migrating makes no difference.
--
-- The passwords below are development defaults. A real deployment provisions these roles
-- with its own secrets.
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rag_app') THEN
        CREATE ROLE rag_app LOGIN PASSWORD 'rag_app' NOSUPERUSER NOBYPASSRLS;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rag_worker') THEN
        CREATE ROLE rag_worker LOGIN PASSWORD 'rag_worker' NOSUPERUSER NOBYPASSRLS;
    END IF;
END $$;
