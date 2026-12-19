"""Static file server for web/ (the live page and the data it loads), with a deep listen queue so a browser's
parallel module requests are not dropped.

  python3 tools/serve.py [port] [host]      defaults: 24620 and 127.0.0.1; the environment variable SERVE_HOST sets the host too
"""
import functools, http.server, os, sys

port = int(sys.argv[1]) if len(sys.argv) > 1 else 24620
host = sys.argv[2] if len(sys.argv) > 2 else os.environ.get('SERVE_HOST', '127.0.0.1')
root = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'web')


class Server(http.server.ThreadingHTTPServer):
    request_queue_size = 128


class Handler(http.server.SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header('Cache-Control', 'no-store')    # the replay files change while a run is going
        super().end_headers()

    def log_message(self, *a):
        pass


Server((host, port), functools.partial(Handler, directory=root)).serve_forever()
