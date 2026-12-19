#!/usr/bin/env python3
"""Build dist/, a static copy of the live page for GitHub Pages, from the working tree (which it never changes).

    python3 tools/build_site.py [out_dir]            # default: <repo>/dist

dist/ mirrors web/ (live3d/, vendor/, live/) so the page's relative URLs keep working. Only what the page loads is copied;
the two symlinks (live3d/replay.json, live3d/export) become real files. Safe to run while tools/refresh_live.sh rewrites
the data: every file is written under a temporary name and renamed, and JSON that does not parse is read again.
"""
import json, os, re, shutil, subprocess, sys, time

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
WEB = os.path.join(REPO, 'web')
OUT = os.path.abspath(sys.argv[1]) if len(sys.argv) > 1 else os.path.join(REPO, 'dist')
SKIP_DIRS = {'ads-archive', 'previous', 'archive', '__pycache__', '.staging', 'export-v1'}    # export-v1 is copied as export/ (its symlink)
SKIP_FILES = {'.DS_Store', 'PROMPTS.md'}
SKIP_EXT = ('.map', '.pyc', '.log', '.py')                  # source maps and build scripts
IMPORTS = [re.compile(p) for p in (r'''\bfrom\s*(['"])([^'"\n]+)\1''', r'''\bimport\s*\(\s*(['"])([^'"\n]+)\1''', r'''\bimport\s+(['"])([^'"\n]+)\1''')]


def json_bytes(path, tries=6):
    for i in range(tries):
        data = open(path, 'rb').read()
        try: json.loads(data); return data
        except ValueError: time.sleep(0.5 * (i + 1))            # caught mid-write by another process: read it again
    sys.exit(f'{path} does not parse as JSON')


def data_pair():
    """replay.json and people.json are swapped in one after the other; the page wants both of the same run."""
    for i in range(6):
        r, p = json_bytes(os.path.join(WEB, 'live', 'replay.json')), json_bytes(os.path.join(WEB, 'live', 'people.json'))
        if json.loads(r).get('run') == json.loads(p).get('run'): return r, p
        time.sleep(1 + i)
    sys.exit('replay.json and people.json are of different runs')


def importmap():
    html = open(os.path.join(WEB, 'live3d', 'index.html'), encoding='utf-8').read()
    return json.loads(re.search(r'<script type="importmap">(.*?)</script>', html, re.S).group(1))['imports']


def resolve(spec, importer, imap):
    if spec.startswith(('./', '../')): return os.path.normpath(os.path.join(os.path.dirname(importer), spec)) if spec.endswith('.js') else None
    for key, target in imap.items():                            # bare names go through the page's import map
        if spec == key or (key.endswith('/') and spec.startswith(key)):
            return os.path.normpath(os.path.join(WEB, 'live3d', target + spec[len(key):]))
    return None


def modules(entries, imap):
    """Every script the page can reach through literal imports, vendor modules included."""
    seen, todo = set(), list(entries)
    while todo:
        f = todo.pop()
        if f in seen: continue
        seen.add(f)
        src = open(f, encoding='utf-8').read()
        for rx in IMPORTS:
            for m in rx.finditer(src):
                t = resolve(m.group(2), f, imap)
                if t and os.path.isfile(t): todo.append(t)
                elif t: print('missing module', m.group(2), 'imported by', os.path.relpath(f, REPO))
    return seen


def tree(src_dir, dest_dir):
    """{destination: source file} for a folder, following a symlinked folder, without review pages and archives."""
    root, found = os.path.realpath(src_dir), {}
    for dp, dns, fns in os.walk(root):
        dns[:] = sorted(d for d in dns if d not in SKIP_DIRS)
        for fn in sorted(fns):
            if fn in SKIP_FILES or fn.endswith(SKIP_EXT) or (fn == 'index.html' and dp != root): continue     # a nested index.html is a review page
            found[os.path.normpath(os.path.join(dest_dir, os.path.relpath(dp, root), fn))] = os.path.join(dp, fn)
    return found


def named_files(sources):
    """web/vendor and web/live files that the page's own html, css and scripts name by path (fonts, the crowd), with the licence notes beside them."""
    found = {}
    for src in sources:
        for m in re.finditer(r'\.\./(vendor|live)/([\w./-]+\.\w+)', open(src, encoding='utf-8').read()):
            f = os.path.join(WEB, m.group(1), m.group(2))
            if not os.path.isfile(f): continue
            for n in [os.path.basename(f)] + sorted(x for x in os.listdir(os.path.dirname(f)) if x.startswith(('LICENSE', 'OFL', 'SOURCE'))):
                found[os.path.relpath(os.path.join(os.path.dirname(f), n), WEB)] = os.path.join(os.path.dirname(f), n)
    return found


def ignored(jobs):
    """Destinations whose source the repo's .gitignore excludes (checked on the real paths; none if git or the repo is missing)."""
    real = {rel: os.path.relpath(os.path.realpath(src), os.path.realpath(REPO)) for rel, src in jobs.items()}
    try: r = subprocess.run(['git', '-C', REPO, 'check-ignore', '--no-index', '-z', '--stdin'], input='\0'.join(real.values()).encode() + b'\0', capture_output=True)
    except OSError: return set()
    hit = set(r.stdout.decode().split('\0')) if r.returncode in (0, 1) else set()
    return {rel for rel, p in real.items() if p in hit}


def clear(out):
    if os.path.commonpath([out, REPO]) == out or os.path.commonpath([out, WEB]) == WEB: sys.exit(f'refusing to build into {out}')
    if os.path.lexists(out) and (os.path.islink(out) or not os.path.isdir(out)): sys.exit(f'{out} is not a folder')
    if os.path.isdir(out) and os.listdir(out):
        if not os.path.exists(os.path.join(out, '.nojekyll')): sys.exit(f'refusing to empty {out}: this script did not make it')
        for name in os.listdir(out):
            p = os.path.join(out, name)
            shutil.rmtree(p) if os.path.isdir(p) and not os.path.islink(p) else os.remove(p)
    os.makedirs(out, exist_ok=True)


def put(rel, content):
    dest = os.path.join(OUT, rel)
    if os.path.commonpath([OUT, os.path.abspath(dest)]) != OUT: sys.exit('refusing to write outside ' + OUT)
    os.makedirs(os.path.dirname(dest), exist_ok=True)
    tmp = dest + '.part'                                        # renamed into place: a server never sees half a file
    if isinstance(content, bytes):
        with open(tmp, 'wb') as f: f.write(content)
    else: shutil.copyfile(content, tmp)
    os.replace(tmp, dest)
    return os.path.getsize(dest)


def main():
    imap = importmap()
    live3d = os.path.join(WEB, 'live3d')
    scripts = [os.path.join(dp, f) for dp, dns, fns in os.walk(live3d) if not SKIP_DIRS & set(dp.split(os.sep)) for f in fns if f.endswith('.js')]
    jobs = {os.path.relpath(m, WEB): m for m in modules(scripts, imap)}      # the scripts, vendor modules included
    needed = set(jobs) | {'live3d/index.html'}
    for rel, src in (('live3d', 'live3d'), ('live3d/export', 'live3d/export-v1'),
                     ('vendor/three/addons/libs/draco', 'vendor/three/addons/libs/draco')):     # the decoder folder live3d.js points DRACOLoader at
        jobs.update(tree(os.path.join(WEB, src), rel))
    jobs['vendor/three/LICENSE'] = os.path.join(WEB, 'vendor', 'three', 'LICENSE')
    named = named_files([src for rel, src in jobs.items() if rel.startswith('live3d/') and rel.endswith(('.html', '.css', '.js'))])
    jobs.update(named); needed |= set(named)
    drop = ignored(jobs)
    if needed & drop: sys.exit('the page needs files that .gitignore excludes: ' + ', '.join(sorted(needed & drop)))
    jobs = {rel: src for rel, src in jobs.items() if rel not in drop}
    jobs = {rel: (json_bytes(src) if rel.endswith('.json') else src) for rel, src in jobs.items()}
    jobs['live3d/replay.json'], jobs['live/people.json'] = data_pair()      # live3d/replay.json is a symlink to live/replay.json
    clear(OUT)
    open(os.path.join(OUT, '.nojekyll'), 'w').close()           # also the mark that this folder is ours to empty
    put('index.html', ('<!DOCTYPE html>\n<html lang="en"><head><meta charset="utf-8"><title>Halden Cross</title>\n'
                       '<meta http-equiv="refresh" content="0; url=./live3d/">\n<script>location.replace("./live3d/" + location.search + location.hash)</script>\n'
                       '</head><body><p><a href="./live3d/">Open the live page</a></p></body></html>\n').encode())
    total = sum(put(rel, content) for rel, content in sorted(jobs.items())) + len(open(os.path.join(OUT, 'index.html'), 'rb').read())
    print(f'{OUT}: {len(jobs) + 2} files, {total / 1e6:.1f} MB')


if __name__ == '__main__':
    main()
