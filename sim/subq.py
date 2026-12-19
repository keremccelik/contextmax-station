"""Small SubQ clients for the simulation: Snap (decisions) and Savant (chat completions).

The API key is read from the environment variable SUBQ_API_KEY, else from the file named by SUBQ_API_KEY_FILE, else
from ~/.config/subq/api-key. It is never printed, logged or copied.
"""
import concurrent.futures as cf, http.client, json, os, threading, time

DEFAULT_KEY_FILE = '~/.config/subq/api-key'
HOST = 'api.subq.ai'
SNAP_MODEL, SAVANT_MODEL = 'subq-snap-1.3', 'subq-savant-1.4'
# One decision never holds a run for long: the answer has a length limit, a request is given up after SAVANT_TIMEOUT_S,
# and a new try starts only within SAVANT_RETRY_S of the first. The caller records a failure and the screens stay as they are.
SAVANT_MAX_TOKENS, SAVANT_TIMEOUT_S, SAVANT_RETRY_S = 24000, 420, 240


def _key():
    key = os.environ.get('SUBQ_API_KEY', '').strip()
    if not key:
        try:
            with open(os.path.expanduser(os.environ.get('SUBQ_API_KEY_FILE') or DEFAULT_KEY_FILE)) as fh: key = fh.read().strip()
        except OSError: pass
    if not key: raise RuntimeError('No SubQ API key: set SUBQ_API_KEY, or SUBQ_API_KEY_FILE, or create ~/.config/subq/api-key')
    return key


class Snap:
    def __init__(self, concurrency=16):
        self._k, self._local, self.concurrency = _key(), threading.local(), concurrency
        self.calls, self.ms, self._lock = 0, 0.0, threading.Lock()

    def _conn(self):
        c = getattr(self._local, 'c', None)
        if c is None: c = self._local.c = http.client.HTTPSConnection(HOST, timeout=90)
        return c

    def ask(self, state, questions):
        body = json.dumps({'model': SNAP_MODEL, 'state': state, 'questions': questions}, ensure_ascii=False).encode()
        last = None
        for attempt in range(8):
            t0 = time.perf_counter()
            try:
                c = self._conn()
                c.request('POST', '/v1/systemone', body, {'Authorization': 'Bearer ' + self._k, 'Content-Type': 'application/json'})
                r = c.getresponse(); raw = r.read()
            except Exception as e:
                self._local.c = None; last = repr(e); time.sleep(0.5 * (attempt + 1)); continue
            if r.status == 200:
                with self._lock: self.calls += 1; self.ms += (time.perf_counter() - t0) * 1000
                return json.loads(raw)['answers']
            last = f'HTTP {r.status}: {raw[:300].decode(errors="replace")}'
            if r.status in (429, 500, 502, 503, 504): time.sleep(2 * (attempt + 1)); continue
            break
        raise RuntimeError(last)

    def many(self, items):
        """items: list of (state, questions) -> list of answers (or {'error': ...})."""
        def run(it):
            try: return self.ask(*it)
            except Exception as e: return {'error': str(e)}
        with cf.ThreadPoolExecutor(self.concurrency) as pool:
            return list(pool.map(run, items))


class Savant:
    def __init__(self, effort='low'):
        self._k, self.effort = _key(), effort

    def ask(self, system, user, schema, name='decision'):
        body = json.dumps({'model': SAVANT_MODEL, 'reasoning_effort': self.effort, 'max_completion_tokens': SAVANT_MAX_TOKENS,
                           'messages': [{'role': 'system', 'content': system}, {'role': 'user', 'content': user}],
                           'response_format': {'type': 'json_schema', 'json_schema': {'name': name, 'strict': True, 'schema': schema}}}).encode()
        last, start = None, time.time()
        for attempt in range(40):          # the account allows a few concurrent requests; a busy answer is retried
            if attempt and time.time() - start > SAVANT_RETRY_S: break
            t0 = time.time()
            try:
                c = http.client.HTTPSConnection(HOST, timeout=SAVANT_TIMEOUT_S)
                c.request('POST', '/v1/chat/completions', body, {'Authorization': 'Bearer ' + self._k, 'Content-Type': 'application/json'})
                r = c.getresponse(); raw = r.read()
            except Exception as e:
                last = repr(e); time.sleep(10); continue
            if r.status == 200:
                res = json.loads(raw)
                try: return json.loads(res['choices'][0]['message']['content']), res.get('usage', {}), round(time.time() - t0, 1)
                except (ValueError, TypeError, LookupError): last = 'the answer was cut off or was not JSON'; continue
            last = f'HTTP {r.status}: {raw[:300].decode(errors="replace")}'
            if r.status in (429, 500, 502, 503, 504): time.sleep(15); continue
            break
        raise RuntimeError(last)
