#!/usr/bin/env bash
# Fetch only what MxReview reads: the merge base and the head commit, each as one snapshot, without
# the repository's history. A Mendix app's history can be gigabytes (every commit can rewrite many
# .mxunit files), while a review needs two trees.
#
#   src/ci/fetch.sh <remote-url> <base-sha-or-ref> <head-sha> <work-dir>
#
# Prints the merge base's SHA on stdout and leaves a bare repository at <work-dir>/snap holding both
# commits. Two steps:
#   1. <work-dir>/meta: the two commits' history without trees or files (--filter=tree:0), deepened
#      until git can name the merge base: 200 commits, then 2000, then all of it. Commits alone are
#      small, so even "all of it" is cheap.
#   2. <work-dir>/snap: the merge base and the head at depth 1: their trees, and of their files only
#      the ones MxReview reads (the model, the theme, and what the change touches).
# Authentication: set MXREVIEW_GIT_AUTH to a complete HTTP header ("AUTHORIZATION: basic ...");
# it is passed to git per command, never written to a config file or a URL.
set -euo pipefail
url=$1 base=$2 head=$3 dir=$4
mkdir -p "$dir"
g() { local repo=$1; shift; if [ -n "${MXREVIEW_GIT_AUTH:-}" ]; then git -C "$repo" -c http.extraheader="$MXREVIEW_GIT_AUTH" "$@"; else git -C "$repo" "$@"; fi; }

meta=$dir/meta snap=$dir/snap
rm -rf "$meta" "$snap"
git init -q --bare "$meta"
git init -q --bare "$snap"

git -C "$meta" remote add origin "$url"
mb=''
for depth in 200 2000 all; do
  if [ "$depth" = all ] && [ "$(git -C "$meta" rev-parse --is-shallow-repository)" = false ]; then break; fi
  if [ "$depth" = all ]; then g "$meta" fetch -q --no-tags --filter=tree:0 --unshallow origin "$base" "$head"
  else g "$meta" fetch -q --no-tags --filter=tree:0 --depth="$depth" origin "$base" "$head"; fi
  # FETCH_HEAD lists the fetched commits in the order asked: base first, head second
  bs=$(sed -n 1p "$meta/FETCH_HEAD" | cut -f1) hs=$(sed -n 2p "$meta/FETCH_HEAD" | cut -f1)
  [ -n "$hs" ] || hs=$bs
  if mb=$(git -C "$meta" merge-base "$bs" "$hs" 2>/dev/null); then break; fi
  echo "mxreview: no merge base within $depth commits of history, fetching more" >&2
done
[ -n "$mb" ] || { echo "mxreview: $base and $head have no common history" >&2; exit 1; }

# The two snapshots' trees first (--filter=blob:none), then in one request only the files MxReview
# reads: the .mpr and mprcontents/, the theme (theme/, themesource/), and every file the change
# touches. vendorlib/, widgets/, documentation and the like stay on the server. Anything else git
# needs later is fetched on demand (the snapshot repository is a partial clone of origin).
git -C "$snap" remote add origin "$url"
g "$snap" fetch -q --no-tags --depth=1 --filter=blob:none origin "$mb" "$hs"
want=$dir/want
{
  for c in "$mb" "$hs"; do
    git -C "$snap" ls-tree -r "$c" | awk -F'\t' '
      { split($1, m, " "); p = $2 }
      m[2] == "blob" && (p ~ /\.mpr$/ || p ~ /(^|\/)mprcontents\// || p ~ /^theme\// || p ~ /^themesource\//) { print m[3] }'
  done
  git -C "$snap" diff-tree -r --no-renames "$mb" "$hs" | awk '{ if ($3 !~ /^0+$/) print $3; if ($4 !~ /^0+$/) print $4 }'
} | sort -u > "$want"
g "$snap" -c fetch.negotiationAlgorithm=noop fetch -q --no-tags --no-write-fetch-head --filter=blob:none origin --stdin < "$want"
echo "mxreview: merge base ${mb:0:7}, head ${hs:0:7}; fetched $(wc -l < "$want") files, $(du -sh "$snap" | cut -f1) for the two snapshots and $(du -sh "$meta" | cut -f1) of history" >&2
echo "$mb"
