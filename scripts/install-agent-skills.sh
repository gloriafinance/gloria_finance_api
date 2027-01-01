#!/usr/bin/env bash
set -euo pipefail

# Development-only. Installs reviewed, pinned public upstream skills.
# No package managers, hooks, API keys, or runtime dependencies are installed.
root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
dest="$root/.agents/skills"
claude="$root/.claude/skills"
mode="${1:-install}"
if [[ "$mode" != install && "$mode" != --check ]]; then
  printf 'Usage: bash scripts/install-agent-skills.sh [--check]\n' >&2
  exit 2
fi
declare -a specs=(
  'hallmark|https://github.com/Nutlope/hallmark.git|04977e15f3dfd6ee4b74c887dac3eb52665d6c92|skills/hallmark'
  'frontend-design|https://github.com/anthropics/claude-plugins-official.git|c9308d8f85c0dd11919e9c9620743e5246980241|plugins/frontend-design/skills/frontend-design'
  'ponytail|https://github.com/DietrichGebert/ponytail.git|c01848810e995f356b91dfcf5d1d24fa8c5dda67|skills/ponytail'
)

if [[ "$mode" == --check ]]; then
  status=0
  for spec in "${specs[@]}"; do
    IFS='|' read -r name url revision path <<< "$spec"
    if [[ -f "$dest/$name/SKILL.md" && -f "$dest/$name/.upstream-revision" && "$(cat "$dest/$name/.upstream-revision")" == "$revision" && -f "$claude/$name/SKILL.md" && -f "$claude/$name/.upstream-revision" && "$(cat "$claude/$name/.upstream-revision")" == "$revision" ]]; then
      printf '%s: pinned revision %s\n' "$name" "$revision"
    else
      printf '%s: not installed at the pinned revision in both agents\n' "$name" >&2
      status=1
    fi
  done
  exit "$status"
fi

command -v git >/dev/null
mkdir -p "$dest" "$claude"
scratch="$(mktemp -d)"
trap 'rm -rf -- "$scratch"' EXIT
export GIT_TERMINAL_PROMPT=0

normalize_manifest() {
  # Keep upstream body/references intact; Codex accepts these fields under metadata.
  local manifest="$1" skill="$2"
  case "$skill" in
    hallmark)
      awk 'BEGIN{n=0} /^---$/{n++; print; next}
        n==1 && /^argument-hint:/ {next}
        n==1 && /^version:/ {next}
        n==1 && /^description:/ {sub(/redesign <path>/,"redesign path")}
        n==1 && /^metadata:$/ {print; print "  upstream-version: \"2.0.0\""; print "  argument-hint: \"<prompt> | redesign <path> | audit <path>\""; next}
        {print}' "$manifest" > "$manifest.tmp"
      mv -- "$manifest.tmp" "$manifest"
      ;;
    ponytail)
      awk 'BEGIN{n=0} /^---$/{n++; print; next}
        n==1 && /^argument-hint:/ {print "metadata:"; print "  " $0; next}
        {print}' "$manifest" > "$manifest.tmp"
      mv -- "$manifest.tmp" "$manifest"
      ;;
  esac
}

for spec in "${specs[@]}"; do
  IFS='|' read -r name url revision path <<< "$spec"
  target="$dest/$name"
  if [[ -e "$target" || -L "$target" ]]; then
    if [[ ! -f "$target/SKILL.md" || ! -f "$target/.upstream-revision" || "$(cat "$target/.upstream-revision")" != "$revision" ]]; then
      printf 'Existing %s is not managed at this revision. Preserved; review it before changing.\n' "$target" >&2
      exit 1
    fi
    printf '%s already installed.\n' "$name"
  else
    checkout="$scratch/$name"
    git init --quiet "$checkout"
    git -C "$checkout" remote add origin "$url"
    git -C "$checkout" sparse-checkout init --cone
    git -C "$checkout" sparse-checkout set "$path"
    git -C "$checkout" -c core.hooksPath=/dev/null -c credential.helper= fetch --quiet --no-tags --depth=1 --filter=blob:none origin "$revision"
    [[ "$(git -C "$checkout" rev-parse FETCH_HEAD)" == "$revision" ]]
    git -C "$checkout" -c core.hooksPath=/dev/null checkout --detach --quiet FETCH_HEAD
    [[ -f "$checkout/$path/SKILL.md" ]]
    if [[ -n "$(find "$checkout/$path" -type l -print -quit)" ]]; then
      printf 'Unexpected symlink in upstream %s; stopping.\n' "$name" >&2
      exit 1
    fi
    staged="$scratch/installed-$name"
    mkdir -p "$staged"
    cp -R "$checkout/$path/." "$staged/"
    if [[ ! -f "$staged/LICENSE" && ! -f "$staged/LICENSE.txt" && -f "$checkout/LICENSE" ]]; then
      cp "$checkout/LICENSE" "$staged/LICENSE"
    fi
    normalize_manifest "$staged/SKILL.md" "$name"
    printf '%s\n' "$revision" > "$staged/.upstream-revision"
    mv -- "$staged" "$target"
    printf 'Installed %s at %s\n' "$name" "$revision"
  fi
  # Both agent hosts can discover the same local skill; don't replace other skills.
  if [[ -e "$claude/$name" || -L "$claude/$name" ]]; then
    if [[ ! -f "$claude/$name/.upstream-revision" || "$(cat "$claude/$name/.upstream-revision")" != "$revision" ]]; then
      printf 'Existing Claude skill %s preserved; review before switching.\n' "$name" >&2
      exit 1
    fi
  else
    ln -s "../../.agents/skills/$name" "$claude/$name" 2>/dev/null || cp -R "$target" "$claude/$name"
  fi
done
bash "$0" --check
