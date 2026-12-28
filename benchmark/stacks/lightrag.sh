# LightRAG 1.5.8. One server has one workspace, so each language has its server.
health=http://127.0.0.1:9623/health
stack() { docker compose --project-name benchmark -f stacks/lightrag.yaml "$@"; }
start() { stack up --detach --quiet-pull; }
