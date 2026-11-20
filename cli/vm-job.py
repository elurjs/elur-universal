#!/usr/bin/env python3
# cli/vm-job.py — cliente del job server (cli/vm-job-server.py).
#   vm-job.py <vm> "<cmd>" [timeout] → imprime la salida del job
#   vm-job.py <vm> <archivo.ps1> [timeout] → sube el .ps1 por base64 y
#       lo ejecuta con -file (evita quoting de cmd y patrones
#       iex/irm bloqueados por ASR en algunos guests)
import sys, os, base64, json, urllib.request, time

JOB = os.environ.get("ELUR_VM_JOB", "http://localhost:8899")

def submit(vm, cmd):
    req = urllib.request.Request(JOB + "/submit",
        data=json.dumps({"vm": vm, "cmd": cmd}).encode(),
        headers={"Content-Type": "application/json"})
    return json.loads(urllib.request.urlopen(req, timeout=10).read())["id"]

def fetch(key, timeout=90):
    t = time.time()
    while time.time() - t < timeout:
        r = urllib.request.urlopen(JOB + "/fetch/" + key,
                                   timeout=10).read().decode()
        if r != "<pending>":
            return r
        time.sleep(0.6)
    return "<timeout>"

def run(vm, cmd, timeout):
    jid = submit(vm, cmd)
    return fetch(f"{vm}/{jid}", timeout)

def main():
    vm, arg = sys.argv[1], sys.argv[2]
    timeout = float(sys.argv[3]) if len(sys.argv) > 3 else 90
    if os.path.isfile(arg):
        data = open(arg, "rb").read()
        b64 = base64.b64encode(data).decode()
        dst = rf"C:\Users\elur\job{os.getpid()}.ps1"
        wr = (f"powershell -c \"[IO.File]::WriteAllText('{dst}',"
              f"[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('{b64}')))\"")
        run(vm, wr, 30)
        print(run(vm, f"powershell -ep bypass -file {dst}", timeout))
    else:
        print(run(vm, arg, timeout))

if __name__ == "__main__":
    main()
