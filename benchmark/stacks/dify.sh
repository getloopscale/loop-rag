# Dify 1.21.1 with its own compose file and Weaviate, its default store.
health=http://127.0.0.1:80/console/api/setup
sources=$(mktemp -d)
stack() {
  COMPOSE_PROFILES=weaviate,postgresql docker compose --project-name benchmark --project-directory "$sources/docker" \
    -f "$sources/docker/docker-compose.yaml" -f stacks/dify.yaml "$@"
}
start() {
  git -c advice.detachedHead=false clone --quiet --depth 1 --branch 1.21.1 https://github.com/langgenius/dify "$sources"
  [ "$(git -C "$sources" rev-parse HEAD)" = 08a0c35ed107b59bcab589e9bef4e2e77f081825 ]
  cp "$sources/docker/.env.example" "$sources/docker/.env"
  printf '%s\n' "DIFY_AGENT_LOCAL_SANDBOX_AUTH_TOKEN=$(openssl rand -hex 32)" COMPOSE_PROFILES=weaviate,postgresql \
    PLUGIN_PYTHON_ENV_INIT_TIMEOUT=600 CHECK_UPDATE_URL= WEAVIATE_DISABLE_TELEMETRY=true >> "$sources/docker/.env"
  stack up --detach --quiet-pull
}
