#!/bin/sh
# Saves, checks and builds the change in $HERE, and keeps the result under $ROOT/versions/$ID.
# Runs on its own, so closing the app does not stop it. Progress goes to $ROOT/step and $ROOT/phase.
step() {
  printf '%s\n' "$1" > "$ROOT/step"
  printf '\n== %s\n' "$1"
}
finish() {
  printf '%s\n' "$1" > "$ROOT/phase"
  exit "$2"
}
trap 'finish failed 1' HUP INT TERM
cd "$HERE" || finish failed 1

step "Saving the change"
if [ -n "$(git status --porcelain)" ]; then
  git add -A && git commit -q -m "$TITLE" || finish failed 1
fi

step "Installing packages"
pnpm install --frozen-lockfile || finish failed 1
step "Checking the interface"
pnpm typecheck && pnpm test || finish failed 1
step "Checking the git core"
cargo test --workspace || finish failed 1
step "Building"
pnpm tauri build --no-bundle || finish failed 1

step "Starting it once"
mkdir -p "$ROOT/versions/$ID" || finish failed 1
cp "$CARGO_TARGET_DIR/release/gitmur" "$ROOT/versions/$ID/gitmur" || finish failed 1
if ! GITMUR_SMOKE=1 "$ROOT/versions/$ID/gitmur"; then
  echo "The new version did not start."
  rm -rf "$ROOT/versions/$ID"
  finish failed 1
fi
git rev-parse HEAD > "$ROOT/versions/$ID/commit" || finish failed 1
printf '%s\n' "$TITLE" > "$ROOT/versions/$ID/title"
step "Ready"
finish ready 0
