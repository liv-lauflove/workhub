#!/usr/bin/env bash
set -euo pipefail

work=$(mktemp -d)
context="$work/context"
tag="workhub-context-test:${work##*/}"
container="workhub-runtime-${work##*/}"
stages=(base dev builder runner)

cleanup() {
  docker rm -f "$container" >/dev/null 2>&1 || true
  for stage in "${stages[@]}"; do
    docker image rm "$tag-$stage" >/dev/null 2>&1 || true
  done
  rm -rf -- "$work"
}
trap cleanup EXIT

# Build only committed files and dummy fixtures, even when run from a developer checkout.
mkdir "$context"
git archive HEAD | tar -x -C "$context"
fixtures=(
  .env.local src/.env.docker-check public/docker-check.pem credentials.json
  .git/workhub-fixture .next/cache/workhub-fixture node_modules/workhub-fixture
  audit-output/workhub-fixture
)
for path in "${fixtures[@]}"; do
  mkdir -p "$(dirname "$context/$path")"
  printf 'WORKHUB_DUMMY_FIXTURE=1\n' > "$context/$path"
done

# Export exactly what Docker permits COPY to read from this build context.
docker buildx build --file - --output "type=local,dest=$work/filtered" "$context" <<'DOCKERFILE'
FROM scratch
COPY . /
DOCKERFILE
cmp "$context/package.json" "$work/filtered/package.json"
cmp "$context/public/file.svg" "$work/filtered/public/file.svg"
for path in "${fixtures[@]}"; do
  if [[ -e "$work/filtered/$path" ]]; then
    echo "Dummy fixture entered the build context: $path" >&2
    exit 1
  fi
done

for stage in "${stages[@]}"; do
  docker buildx build --load --target "$stage" --tag "$tag-$stage" \
    --build-arg NEXT_PUBLIC_SUPABASE_URL=https://workhub.invalid \
    --build-arg NEXT_PUBLIC_SUPABASE_ANON_KEY=dummy-public-key \
    --build-arg NEXT_PUBLIC_SITE_URL=http://localhost:3000 "$context"
  docker run --rm --network none "$tag-$stage" sh -ec '
    for path do
      if [ -e "/app/$path" ]; then
        echo "Dummy fixture present in image: $path" >&2
        exit 1
      fi
    done' sh "${fixtures[@]}"
done

docker run --rm --network none "$tag-dev" sh -ec '
  expected=$(node -p "require(process.argv[1]).packageManager" ./package.json)
  test "pnpm@$(pnpm --version)" = "$expected"'
docker run --detach --network none --name "$container" "$tag-runner" >/dev/null
test "$(docker exec "$container" id -u)" -ne 0
for attempt in {1..30}; do
  if docker exec "$container" wget -qO- http://127.0.0.1:3000/file.svg > "$work/response.svg"; then
    cmp "$context/public/file.svg" "$work/response.svg"
    echo "Docker context, image stages, and non-root standalone server passed."
    exit 0
  fi
  sleep 1
done
docker logs "$container" >&2
echo "Standalone server did not serve public/file.svg." >&2
exit 1
