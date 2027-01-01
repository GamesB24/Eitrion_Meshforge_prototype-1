# Static dev server for headless tests: / -> frontend, /scenes -> data/scenes, /charsrc -> character source files.
import http.server, os, sys, urllib.parse
ROOT = sys.argv[1]; PORT = int(sys.argv[2])
MAP = [('/probe/', os.path.dirname(os.path.abspath(__file__))), ('/scenes/', os.path.join(ROOT, 'data/scenes')), ('/charsrc/', os.environ.get('CHAR_SRC') or os.path.join(os.path.dirname(os.path.abspath(__file__)), 'source')), ('/', os.path.join(ROOT, 'frontend'))]
class H(http.server.SimpleHTTPRequestHandler):
    def translate_path(self, path):
        path = urllib.parse.unquote(urllib.parse.urlsplit(path).path)
        for pre, d in MAP:
            if path.startswith(pre):
                rel = path[len(pre):]
                p = os.path.join(d, rel)
                if os.path.isdir(p): p = os.path.join(p, 'index.html')
                return p
    def log_message(self, *a): pass
    def end_headers(self):
        self.send_header('Cache-Control', 'no-store'); super().end_headers()
H.extensions_map['.js'] = 'text/javascript'; H.extensions_map['.mjs'] = 'text/javascript'; H.extensions_map['.wasm'] = 'application/wasm'
http.server.ThreadingHTTPServer(('127.0.0.1', PORT), H).serve_forever()
