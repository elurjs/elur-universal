#!/usr/bin/env python3
# cli/tck-linux-atspi.py — probe AT-SPI del harness T6 Linux (ADR-0176).
# Observa el host por la API de accesibilidad real de la plataforma
# (equivalente al uiautomator dump de Android): árbol, roles, nombres,
# extents en coordenadas de pantalla, texto editable y atributos.
#
# Uso:
#   tck-linux-atspi.py dump <app-substr>      → JSON [{name,role,x,y,w,h,text}]
#   tck-linux-atspi.py focus <app> <name>     → grabFocus en el nodo
#   tck-linux-atspi.py type <app> <name> <s>  → insertText vía EditableText
#   tck-linux-atspi.py click <x> <y>          → click real b1 en (x,y)
#   tck-linux-atspi.py wheel <x> <y> <n>      → n notches de rueda (b5=abajo)
#   tck-linux-atspi.py shot <x> <y> <w> <h> <out.png>
#   tck-linux-atspi.py resize <app> <w> <h>   → setSize en la ventana
#
# Todo emite JSON por stdout; errores a stderr + exit 1.

import json
import sys
import time

import pyatspi
from pyatspi import XY_SCREEN, XY_WINDOW


def find_app(substr):
    desktop = pyatspi.Registry.getDesktop(0)
    needle = substr.lower()
    for _ in range(40):  # hasta ~8s de polling — el boot GTK tarda
        for i in range(desktop.childCount):
            app = desktop.getChildAtIndex(i)
            if app and needle in (app.name or "").lower():
                return app
        time.sleep(0.2)
    return None


def node_info(acc, depth=0):
    info = {"name": acc.name or "", "role": acc.getRoleName() or "", "depth": depth}
    try:
        comp = acc.queryComponent()
        ext = comp.getExtents(XY_SCREEN)
        info.update({"x": ext.x, "y": ext.y, "w": ext.width, "h": ext.height})
    except Exception:
        pass
    try:
        # GTK4 no reporta posición SCREEN (siempre 0,0) — XY_WINDOW sí
        # funciona; el harness la combina con el origen X11 de la ventana.
        wext = acc.queryComponent().getExtents(XY_WINDOW)
        info.update({"wx": wext.x, "wy": wext.y})
    except Exception:
        pass
    try:
        txt = acc.queryText()
        info["text"] = txt.getText(0, txt.characterCount)
    except Exception:
        pass
    try:
        attrs = acc.queryText().getAttributeRun(0)
        if attrs:
            info["attrs"] = dict(attrs)
    except Exception:
        pass
    return info


def walk(acc, depth, out):
    if depth > 24 or acc is None:
        return
    try:
        out.append(node_info(acc, depth))
        for i in range(acc.childCount):
            walk(acc.getChildAtIndex(i), depth + 1, out)
    except Exception:
        return


def find_named(app, name):
    stack = [app]
    while stack:
        acc = stack.pop()
        if acc is None:
            continue
        try:
            if (acc.name or "") == name:
                return acc
            for i in range(acc.childCount):
                stack.append(acc.getChildAtIndex(i))
        except Exception:
            continue
    return None


def cmd_dump(app, _rest):
    out = []
    walk(app, 0, out)
    print(json.dumps(out))


def cmd_focus(app, name):
    acc = find_named(app, name)
    if not acc:
        sys.exit("nodo no encontrado: " + name)
    try:
        acc.queryComponent().grabFocus()
    except Exception:
        pass
    try:
        acc.queryAction().doAction(0)
    except Exception:
        pass
    print(json.dumps({"focused": name}))


def cmd_type(app, name, text):
    acc = find_named(app, name)
    if not acc:
        sys.exit("nodo no encontrado: " + name)
    try:
        acc.queryComponent().grabFocus()
    except Exception:
        pass
    ed = acc.queryEditableText()
    n = 0
    try:
        n = acc.queryText().characterCount
    except Exception:
        pass
    ed.insertText(n, text, len(text))
    print(json.dumps({"typed": text, "offset": n}))


def cmd_click(x, y):
    # Los eventos de botón actúan donde esté el puntero — "abs" lo mueve.
    pyatspi.Registry.generateMouseEvent(int(x), int(y), "abs")
    time.sleep(0.05)
    pyatspi.Registry.generateMouseEvent(int(x), int(y), "b1p")
    pyatspi.Registry.generateMouseEvent(int(x), int(y), "b1r")
    print(json.dumps({"clicked": [int(x), int(y)]}))


def cmd_wheel(x, y, n):
    pyatspi.Registry.generateMouseEvent(int(x), int(y), "abs")
    time.sleep(0.05)
    for _ in range(int(n)):
        pyatspi.Registry.generateMouseEvent(int(x), int(y), "b5p")
        pyatspi.Registry.generateMouseEvent(int(x), int(y), "b5r")
        time.sleep(0.12)
    print(json.dumps({"wheeled": [int(x), int(y), int(n)]}))


def cmd_shot(x, y, w, h, out):
    from PIL import ImageGrab
    im = ImageGrab.grab(bbox=(int(x), int(y), int(x) + int(w), int(y) + int(h)))
    im.save(out)
    print(json.dumps({"shot": out, "size": list(im.size)}))


def cmd_resize(app, w, h):
    # La ventana top-level es el primer hijo con role frame/application
    for i in range(app.childCount):
        win = app.getChildAtIndex(i)
        if win is None:
            continue
        try:
            comp = win.queryComponent()
            comp.setSize(int(w), int(h))
            print(json.dumps({"resized": [int(w), int(h)]}))
            return
        except Exception:
            continue
    sys.exit("sin ventana redimensionable")


def main():
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    cmd = sys.argv[1]
    if cmd == "click":
        return cmd_click(sys.argv[2], sys.argv[3])
    if cmd == "wheel":
        return cmd_wheel(sys.argv[2], sys.argv[3], sys.argv[4])
    if cmd == "shot":
        return cmd_shot(*sys.argv[2:7])
    app = find_app(sys.argv[2])
    if not app:
        sys.exit("app no encontrada: " + sys.argv[2])
    if cmd == "dump":
        return cmd_dump(app, sys.argv[3:])
    if cmd == "focus":
        return cmd_focus(app, sys.argv[3])
    if cmd == "type":
        return cmd_type(app, sys.argv[3], sys.argv[4])
    if cmd == "resize":
        return cmd_resize(app, sys.argv[3], sys.argv[4])
    sys.exit("cmd desconocido: " + cmd)


if __name__ == "__main__":
    main()
