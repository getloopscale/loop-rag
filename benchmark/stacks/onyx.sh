# Onyx 6.0.1 with its own compose file: the services that answer questions about files. The web page,
# the MCP server and the local model servers stay off, because the models are behind the proxy.
health=http://127.0.0.1:8080/health
sources=$(mktemp -d)
compose=$sources/deployment/docker_compose
stack() {
  IMAGE_TAG=v6.0.1 docker compose --project-name benchmark --project-directory "$compose" \
    -f "$compose/docker-compose.yml" -f stacks/onyx.yaml "$@"
}
start() {
  git -c advice.detachedHead=false clone --quiet --depth 1 --branch v6.0.1 https://github.com/onyx-dot-app/onyx "$sources"
  [ "$(git -C "$sources" rev-parse HEAD)" = ba25282066cd095f1c6bc0445833f4be448809d0 ]
  printf '%s\n' IMAGE_TAG=v6.0.1 FILE_STORE_BACKEND=postgres DISABLE_TELEMETRY=true DISABLE_MODEL_SERVER=true \
    "USER_AUTH_SECRET=$(openssl rand -hex 32)" > "$compose/.env"
  stack up --detach --quiet-pull api_server background relational_db opensearch cache
}
