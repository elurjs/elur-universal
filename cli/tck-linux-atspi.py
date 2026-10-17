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
#   tck-linux-atspi.py keys <k1+k2+…>         → XTest: pulsa en orden, suelta al revés
#                                              (keysyms X: Control_L+k, Return, Left)
#   tck-linux-atspi.py longpress <x> <y> <ms> → b1 mantenido ms milisegundos
#   tck-linux-atspi.py drag <x1> <y1> <x2> <y2> <pasos> → b1 + movimiento real
#   tck-linux-atspi.py doaction <app> <name> <i> → Action.doAction(i) en el nodo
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
        info["sensitive"] = acc.getState().contains(pyatspi.STATE_SENSITIVE)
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
    try:
        act = acc.queryAction()
        n_act = act.nActions
        if n_act:
            info["actions"] = [act.getName(i) for i in range(n_act)]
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


def cmd_doaction(app, name, idx):
    acc = find_named(app, name)
    if not acc:
        sys.exit("nodo no encontrado: " + name)
    acc.queryAction().doAction(int(idx))
    print(json.dumps({"done": int(idx)}))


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


# ADR-0179 — entrada sostenida (long-press, drag, combos) por XTest: los
# eventos sintéticos de AT-SPI no mantienen botón/modificador entre
# llamadas. Van a la ventana con foco X (el harness la activa antes).
def _xtest():
    from Xlib import X, XK, display
    from Xlib.ext import xtest
    return X, XK, xtest, display.Display()


def cmd_keys(combo):
    X, XK, xtest, d = _xtest()
    codes = []
    for name in combo.split("+"):
        sym = XK.string_to_keysym(name)
        code = d.keysym_to_keycode(sym)
        if not code:
            sys.exit("keysym sin keycode: " + name)
        codes.append(code)
    for c in codes:
        xtest.fake_input(d, X.KeyPress, c)
        d.sync()
        time.sleep(0.03)
    for c in reversed(codes):
        xtest.fake_input(d, X.KeyRelease, c)
        d.sync()
        time.sleep(0.03)
    print(json.dumps({"keys": combo}))


def cmd_longpress(x, y, ms):
    X, _XK, xtest, d = _xtest()
    xtest.fake_input(d, X.MotionNotify, x=int(x), y=int(y))
    d.sync()
    time.sleep(0.05)
    xtest.fake_input(d, X.ButtonPress, 1)
    d.sync()
    time.sleep(int(ms) / 1000.0)
    xtest.fake_input(d, X.ButtonRelease, 1)
    d.sync()
    print(json.dumps({"longpress": [int(x), int(y), int(ms)]}))


def cmd_drag(x1, y1, x2, y2, steps):
    X, _XK, xtest, d = _xtest()
    x1, y1, x2, y2, steps = int(x1), int(y1), int(x2), int(y2), max(1, int(steps))
    xtest.fake_input(d, X.MotionNotify, x=x1, y=y1)
    d.sync()
    time.sleep(0.05)
    xtest.fake_input(d, X.ButtonPress, 1)
    d.sync()
    time.sleep(0.05)
    for i in range(1, steps + 1):
        xtest.fake_input(d, X.MotionNotify, x=x1 + (x2 - x1) * i // steps,
                         y=y1 + (y2 - y1) * i // steps)
        d.sync()
        time.sleep(0.02)
    xtest.fake_input(d, X.ButtonRelease, 1)
    d.sync()
    print(json.dumps({"drag": [x1, y1, x2, y2, steps]}))


def main():
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    cmd = sys.argv[1]
    if cmd == "keys":
        return cmd_keys(sys.argv[2])
    if cmd == "longpress":
        return cmd_longpress(*sys.argv[2:5])
    if cmd == "drag":
        return cmd_drag(*sys.argv[2:7])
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
    if cmd == "doaction":
        return cmd_doaction(app, sys.argv[3], sys.argv[4])
    if cmd == "type":
        return cmd_type(app, sys.argv[3], sys.argv[4])
    if cmd == "resize":
        return cmd_resize(app, sys.argv[3], sys.argv[4])
    sys.exit("cmd desconocido: " + cmd)


if __name__ == "__main__":
    main()
