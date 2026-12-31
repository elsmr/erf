from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

VISITS = Path("/data/visits")


class Hello(BaseHTTPRequestHandler):
    def do_GET(self):
        visits = int(VISITS.read_text()) + 1 if VISITS.exists() else 1
        VISITS.write_text(str(visits))
        self.send_response(200)
        self.end_headers()
        self.wfile.write(f"Hello, world! Visit {visits}\n".encode())


HTTPServer(("", 8080), Hello).serve_forever()
