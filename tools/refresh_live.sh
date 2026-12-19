#!/bin/zsh
# Keep the live page on the run that is going: every few minutes, rebuild the paired view of what both worlds have
# finished (tools/partial_view.py), its analysis, replay.json and the crowd, and put them in place together.
# The page keeps the run it has until the new one covers MIN ticks and MIN_VISITS paired visits: a few recorded ticks
# would loop every few seconds, with nobody on stage yet (no visit has finished in both worlds) and the trains
# jumping at every loop. Stops after the run has finished and one last build was made from its final files.
#   tools/refresh_live.sh [runs/full-YYYYMMDD-HHMM] [MIN ticks, default 36] [seconds between builds, default 180] [MIN_VISITS, default 300]
cd "${0:A:h}/.." || exit 1
RUN=${1:-$(ls -td runs/full-2*/ | head -1)}; RUN=${RUN%/}
MIN=${2:-36}; EVERY=${3:-180}; MIN_VISITS=${4:-300}
STAGE=web/live/.staging; mkdir -p $STAGE
echo "refresh_live: $RUN, switch at $MIN ticks and $MIN_VISITS visits, every $EVERY s"
field() { print -r -- "$1" | tail -1 | python3 -c "import json,sys; print(json.loads(sys.stdin.read()).get('$2', 0))" 2>/dev/null || echo 0; }
while true; do
  part=$(python3 tools/partial_view.py "$RUN") || { sleep "$EVERY"; continue; }
  ticks=$(field "$part" ticks); visits=$(field "$part" visits); final=$(field "$part" final)
  if (( ticks >= MIN && visits >= MIN_VISITS )) || [[ $final == True ]]; then
    if python3 tools/analyse.py "$RUN/live" > /dev/null \
      && LIVE_OUT=$STAGE python3 tools/build_replay.py "$RUN/live" > /dev/null \
      && python3 - "$RUN" "$STAGE" <<'PY'
import importlib.util, json, os, sys
run, stage = sys.argv[1], sys.argv[2]
spec = importlib.util.spec_from_file_location('build_people', 'tools/build_people.py')   # its own file, run unchanged,
m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m); m.OUT = stage     # writing into the staging folder
import contextlib, io
with contextlib.redirect_stdout(io.StringIO()): m.main(os.path.join(run, 'live'))
p = os.path.join(stage, 'people.json'); d = json.load(open(p)); d['run'] = os.path.basename(run)   # the view folder is "live"
r = json.load(open(os.path.join(stage, 'replay.json')))
assert d['visits'] and r['run'] == d['run'], 'crowd and replay disagree'
json.dump(d, open(p, 'w'), separators=(',', ':'))
PY
    then
      mv -f $STAGE/replay.json web/live/replay.json && mv -f $STAGE/people.json web/live/people.json
      echo "$(date +%H:%M) page on $RUN: $(print -r -- "$part" | tail -1)"
      # the explainer reads the run folder itself (real Snap scores once Savant writes copy; the result once final)
      [[ -f web/live3d/story/build-data.py ]] && python3 web/live3d/story/build-data.py > /dev/null 2>&1
    else
      echo "$(date +%H:%M) build failed; the page keeps what it had"
    fi
  else
    echo "$(date +%H:%M) waiting: $ticks ticks and $visits visits finished in both worlds"
  fi
  [[ $final == True ]] && break
  sleep "$EVERY"
done
echo "refresh_live: run finished, last build done"
