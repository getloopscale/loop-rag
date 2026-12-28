# LoopRag from this commit, built by the image job of the service.
health=http://127.0.0.1:8787/v1/healthz
stack() { docker compose --project-name benchmark -f ../docker-compose.yaml -f stacks/looprag.yaml "$@"; }
start() { stack up --build --detach --quiet-pull; }
