#!/bin/zsh
# Build the static site (tools/build_site.py) and publish it on the gh-pages branch of this repository's origin.
# The branch holds one commit, replaced on every publish, so it never grows.
#   tools/publish_site.sh              publish once
#   tools/publish_site.sh 600          publish, then again every 600 seconds while a run is still going
# While a run is going the page plays what both worlds have finished so far (tools/refresh_live.sh keeps web/live
# current); publishing on a timer carries those new steps to the public page. The loop ends by itself once the
# replay says the run is final.
cd "${0:A:h}/.." || exit 1
ORIGIN=$(git remote get-url origin 2>/dev/null) || { echo "publish_site: this repository has no origin yet"; exit 1; }
NAME=$(git config --local user.name) && MAIL=$(git config --local user.email) || { echo "publish_site: set this repository's own user.name and user.email first"; exit 1; }
EVERY=${1:-0}
while true; do
  if python3 tools/build_site.py > /dev/null; then
    ( cd dist && rm -rf .git && git init -q -b gh-pages \
      && git add -A \
      && TZ=UTC git -c user.name="$NAME" -c user.email="$MAIL" commit -q -m "Site, $(date -u +%Y-%m-%dT%H:%MZ)" \
      && git push -q -f "$ORIGIN" gh-pages ) && echo "$(date +%H:%M) published" || echo "$(date +%H:%M) publish failed"
    rm -rf dist/.git
  else
    echo "$(date +%H:%M) build failed; nothing published"
  fi
  (( EVERY > 0 )) || break
  final=$(python3 -c "import json; d=json.load(open('web/live/replay.json')); p=d.get('partial'); print(not p or bool(p.get('final')))" 2>/dev/null)
  [[ $final == True ]] && { echo "publish_site: the run is final, last publish done"; break; }
  sleep "$EVERY"
done
