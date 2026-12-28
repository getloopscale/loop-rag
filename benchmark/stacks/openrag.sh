# OpenRAG 0.8.2 with its own compose file. Docling runs on the host, as its documentation asks.
health=http://127.0.0.1:3000/api/health
sources=$(mktemp -d)
stack() {
  docker compose --project-name benchmark --project-directory "$sources" -f "$sources/docker-compose.yml" -f stacks/openrag.yaml "$@"
}
start() {
  git -c advice.detachedHead=false clone --quiet --depth 1 --branch v0.8.2 https://github.com/langflow-ai/openrag "$sources"
  [ "$(git -C "$sources" rev-parse HEAD)" = baad02c24df775b48b35ae6b8f093de2283fe1fc ]
  cp "$sources/.env.example" "$sources/.env"
  printf '%s\n' OPENRAG_VERSION=0.8.2 INGEST_SAMPLE_DATA=false LANGFLOW_SUPERUSER=admin \
    "OPENSEARCH_PASSWORD=Aa1!$(openssl rand -hex 12)" "LANGFLOW_SUPERUSER_PASSWORD=Aa1!$(openssl rand -hex 12)" \
    "LANGFLOW_SECRET_KEY=$(openssl rand -base64 32 | tr '+/' '-_')" >> "$sources/.env"
  (cd "$sources" && mkdir -p langflow-data keys config data openrag-documents && chmod 777 langflow-data keys config data &&
    uv sync --quiet && uv run python scripts/docling_ctl.py start --port 5001 --timeout 900)
  stack up --detach --quiet-pull opensearch langflow openrag-backend openrag-frontend
}
