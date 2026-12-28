# RAGFlow 1.1.0 with its own compose files. Infinity is one of its document engines, and the one that
# fits the machine. ALLOW_ANY_HOST lets it call the proxy, which has a private address.
health=http://127.0.0.1:9380/api/v1/system/healthz
sources=$(mktemp -d)
stack() {
  DOC_ENGINE=infinity ALLOW_ANY_HOST=1 \
    docker compose --project-name benchmark --project-directory "$sources/docker" -f "$sources/docker/docker-compose.yml" "$@"
}
start() {
  git -c advice.detachedHead=false clone --quiet --depth 1 --branch v1.1.0 https://github.com/infiniflow/ragflow "$sources"
  [ "$(git -C "$sources" rev-parse HEAD)" = 43ee1ef65c11b15f6979c7a487fed7cc47a3da98 ]
  # Its .env is read by the containers too, and a variable of the shell is not.
  sed -i 's/^DOC_ENGINE=.*/DOC_ENGINE=infinity/' "$sources/docker/.env"
  echo ALLOW_ANY_HOST=1 >> "$sources/docker/.env"
  stack up --detach --quiet-pull
}
