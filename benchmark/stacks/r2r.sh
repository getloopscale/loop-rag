# R2R 3.6.5 with its own compose file and settings (`light` mode: the server and PostgreSQL).
health=http://127.0.0.1:7272/v3/health
sources=$(mktemp -d)
stack() { docker compose --project-name benchmark -f "$sources/docker/compose.yaml" -f stacks/r2r.yaml --profile postgres "$@"; }
start() {
  git -c advice.detachedHead=false clone --quiet --depth 1 --branch v3.6.5 https://github.com/SciPhi-AI/R2R "$sources"
  [ "$(git -C "$sources" rev-parse HEAD)" = 191501190864e0762b9084ba96d066372456012c ]
  cp stacks/r2r.toml "$sources/docker/user_configs/benchmark.toml"
  stack up --detach --quiet-pull postgres r2r
}
