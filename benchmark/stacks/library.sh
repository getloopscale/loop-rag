# A library has no server: it runs inside the measuring process, in an environment of its own, because
# the libraries ask for versions of the same packages that do not go together.
health=http://127.0.0.1:8090
stack() { :; }
start() {
  local environment
  environment=$(mktemp -d)/venv
  uv venv --quiet --python 3.12 "$environment"
  (umask 022 && VIRTUAL_ENV=$environment uv pip sync --quiet --exclude-newer 2026-12-22 \
    --link-mode copy --torch-backend cpu "stacks/requirements/$system.txt")
  measuring=("$environment/bin/python")
}
