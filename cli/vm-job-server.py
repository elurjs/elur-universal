#!/usr/bin/env python3
# cli/vm-job-server.py — job server del host dev para VMs Windows
# (VirtualBox NAT). El agente guest (cli/vm-agent.ps1) pollea
# /poll/<vm>, ejecuta el cmd recibido y POSTea el resultado a /result.
# El cliente sube por /submit y lee por /fetch/<vm>/<id>.
# /agent/<vm> sirve el agente con el nombre de VM incrustado (el guest
# lo baja una vez con iex(irm http://10.0.2.2:8899/agent/<VM>)).
# /files/<p> sirve archivos del framework — el guest sincroniza
# bundles/fuentes con Invoke-WebRequest contra 10.0.2.2:8899.
#
#   python3 cli/vm-job-server.py [puerto]
import http.server, json, threading, urllib.parse, os, collections, sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8899
queues = collections.defaultdict(collections.deque)   # vm -> deque of (id,cmd)
results = {}                                          # "vm/id" -> out
counter = [0]
lock = threading.Lock()

class H(http.server.BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def _j(self, obj, code=200):
        b = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(b)))
        self.end_headers(); self.wfile.write(b)
    def _t(self, txt, code=200, ct="text/plain"):
        b = txt.encode("utf-8", "replace")
        self.send_response(code)
        self.send_header("Content-Type", ct)
        self.send_header("Content-Length", str(len(b)))
        self.end_headers(); self.wfile.write(b)
    def do_GET(self):
        u = urllib.parse.urlparse(self.path)
        if u.path.startswith("/agent/"):
            vmname = u.path[len("/agent/"):]
            tpl = open(os.path.join(ROOT, "cli", "vm-agent.ps1")).read()
            self._t(tpl.replace("__VM__", vmname).replace("__PORT__", str(PORT)),
                    ct="text/plain")
            return
        if u.path == "/poll":
            vm = urllib.parse.parse_qs(u.query).get("vm", [""])[0]
        elif u.path.startswith("/poll/"):
            vm = u.path.split("/", 2)[2]
        else:
            vm = None
        if vm is not None:
            with lock:
                job = queues[vm].popleft() if queues[vm] else None
            self._j(job if job else {})
            return
        if u.path.startswith("/fetch/"):
            key = u.path[len("/fetch/"):]
            with lock:
                r = results.get(key)
            self._t(r if r is not None else "<pending>")
            return
        if u.path.startswith("/files/"):
            rel = urllib.parse.unquote(u.path[len("/files/"):])
            p = os.path.normpath(os.path.join(ROOT, rel))
            if not p.startswith(ROOT) or not os.path.isfile(p):
                self._t("nf", 404); return
            self.send_response(200)
            self.send_header("Content-Length", str(os.path.getsize(p)))
            self.end_headers()
            with open(p, "rb") as f: self.wfile.write(f.read())
            return
        self._t("ok")
    def do_POST(self):
        ln = int(self.headers.get("Content-Length", 0))
        body = self.rfile.read(ln) if ln else b"{}"
        try: d = json.loads(body)
        except Exception: d = {}
        u = urllib.parse.urlparse(self.path)
        if u.path == "/submit":
            with lock:
                counter[0] += 1
                jid = str(counter[0])
                queues[d.get("vm", "")].append({"id": jid, "cmd": d.get("cmd", "")})
            self._j({"id": jid})
            return
        if u.path == "/result":
            out = d.get("out", "")
            if "out_b64" in d:
                import base64
                try: out = base64.b64decode(d["out_b64"]).decode("utf-8", "replace")
                except Exception: out = d["out_b64"]
            with lock:
                results[d.get("vm", "") + "/" + str(d.get("id", ""))] = out
            self._j({"ok": True})
            return
        self._t("nf", 404)

print(f"[vm-job-server] :{PORT} root={ROOT}", flush=True)
http.server.ThreadingHTTPServer(("0.0.0.0", PORT), H).serve_forever()
