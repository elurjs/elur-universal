#!/usr/bin/env python3
"""Markdown → DOCX profesional para el documento maestro.

La versión sale del H1 del .md (`# … v5.10`) — nunca se escribe aquí.

Identidad visual heredada de v4.1: paleta azul (1E3A5F/2D5A8F), Calibri,
portada tipográfica, divisor de partes, pie de página con numeración,
tablas con cabecera repetida, código con fondo gris, diagramas mermaid
renderizados a PNG."""
import re
import sys
import os
import subprocess
import tempfile
from datetime import datetime, timezone
from docx import Document
from docx.shared import Pt, RGBColor, Inches
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.enum.table import WD_TABLE_ALIGNMENT
from docx.oxml.ns import qn
from docx.oxml import OxmlElement

INK    = RGBColor(0x1E, 0x3A, 0x5F)   # azul profundo — H1, portada, cabeceras de tabla
ACCENT = RGBColor(0x2D, 0x5A, 0x8F)   # azul medio — H2
H3COL  = RGBColor(0x1A, 0x1A, 0x2E)   # casi negro azulado — H3
H4COL  = RGBColor(0x4F, 0x81, 0xBD)   # azul claro — H4
BODY   = RGBColor(0x26, 0x26, 0x26)
MUTED  = RGBColor(0x5A, 0x5A, 0x6E)
CODE   = RGBColor(0xB0, 0x30, 0x60)

DOC_VERSION = None
DOC_TITLE = None


def set_version(src):
    """Fija DOC_VERSION/DOC_TITLE desde el H1 del fuente."""
    global DOC_VERSION, DOC_TITLE
    with open(src, encoding="utf-8") as f:
        m = re.match(r"^# .*\bv(\d+\.\d+)\s*$", f.readline())
    if not m:
        sys.exit("md2docx: el H1 del fuente debe terminar en 'vX.Y'")
    DOC_VERSION = m.group(1)
    DOC_TITLE = "Elur Universal — Documento Maestro v" + DOC_VERSION
PART_SUBS = {
    "PARTE I":   "Especificación normativa de la arquitectura",
    "PARTE II":  "Conformidad, evidencia y matriz de soporte",
    "PARTE III": "Decisiones, comparativa, riesgos y roadmap",
    "APÉNDICES": "Glosario · referencias · registro de decisiones · contratos formales",
}


def add_runs(par, text):
    """Inline: **bold**, *italic*, `code`."""
    parts = re.split(r"(\*\*[^*]+\*\*|\*[^*]+\*|`[^`]+`)", text)
    for p in parts:
        if not p:
            continue
        if p.startswith("**") and p.endswith("**"):
            r = par.add_run(p[2:-2]); r.bold = True
        elif p.startswith("*") and p.endswith("*") and len(p) > 2:
            r = par.add_run(p[1:-1]); r.italic = True
            r.font.color.rgb = MUTED
        elif p.startswith("`") and p.endswith("`") and len(p) > 2:
            r = par.add_run(p[1:-1])
            r.font.name = "Consolas"; r.font.size = Pt(9)
            r.font.color.rgb = CODE
        else:
            par.add_run(p)


def shade_cell(cell, hexcolor):
    tcPr = cell._tc.get_or_add_tcPr()
    shd = OxmlElement("w:shd")
    shd.set(qn("w:val"), "clear"); shd.set(qn("w:fill"), hexcolor)
    tcPr.append(shd)


def cell_margins(tbl, top=40, bottom=40, left=64, right=64):
    tblPr = tbl._tbl.tblPr
    m = OxmlElement("w:tblCellMar")
    for tag, v in (("top", top), ("bottom", bottom), ("left", left), ("right", right)):
        e = OxmlElement(f"w:{tag}")
        e.set(qn("w:w"), str(v)); e.set(qn("w:type"), "dxa")
        m.append(e)
    tblPr.append(m)


def repeat_header(row):
    trPr = row._tr.get_or_add_trPr()
    th = OxmlElement("w:tblHeader")
    th.set(qn("w:val"), "true")
    trPr.append(th)


PAGE_W = Inches(6.7)   # ancho útil (8.5" - 2×0.9" margen)


def _col_widths(rows, ncols):
    """Ancho por columna proporcional al contenido — la suma queda en
    PAGE_W: los pisos por palabra larga se reescalan si juntos no caben
    (sin esto la tabla centrada desborda la página por ambos lados)."""
    maxs = [0] * ncols
    wordmax = [0] * ncols   # segmento irrompible más largo — piso
    for r in rows:
        for j in range(ncols):
            if j < len(r):
                t = r[j]
                # Writer corta línea en espacio, guion y barra — el
                # segmento irrompible real es más corto que la palabra
                w = max((len(seg) for seg in re.split(r"[\s\-/]+", t)),
                        default=0)
                wordmax[j] = max(wordmax[j], w)
                maxs[j] = max(maxs[j], min(len(t), max(w, len(t) // 3)))
    total = sum(maxs) or 1
    # piso: la palabra más larga debe caber (~0.078" por char a 8.5pt);
    # la cabecera es bold — mismo cómputo con factor 1.25
    for j in range(ncols):
        if j < len(rows[0]):
            hw = max((len(seg) for seg in re.split(r"[\s\-/]+", rows[0][j])),
                     default=0)
            wordmax[j] = max(wordmax[j], int(hw * 1.25))
    floors = [Inches(0.078 * wordmax[j] + 0.12) for j in range(ncols)]
    if sum(floors) > PAGE_W:
        fscale = PAGE_W / sum(floors)
        floors = [int(f * fscale) for f in floors]
    widths = [max(int(PAGE_W * m / total), floors[j])
              for j, m in enumerate(maxs)]
    wsum = sum(widths)
    if wsum > PAGE_W:
        # recorta solo el excedente sobre los pisos
        slack = [w - f for w, f in zip(widths, floors)]
        ssum = sum(slack)
        if ssum > 0:
            keep = (ssum - (wsum - PAGE_W)) / ssum
            widths = [f + int(s * keep) for f, s in zip(floors, slack)]
        else:
            widths = list(floors)
    else:
        widths = [int(w * PAGE_W / wsum) for w in widths]
    diff = int(PAGE_W) - sum(widths)
    if diff:
        widths[widths.index(max(widths))] += diff
    return widths


def flush_table(doc, rows):
    """Tabla con cabecera azul + texto blanco, repetida al partir página."""
    if not rows:
        return
    ncols = max(len(r) for r in rows)
    widths = _col_widths(rows, ncols)
    tbl = doc.add_table(rows=len(rows), cols=ncols)
    tbl.style = "Table Grid"
    tbl.alignment = WD_TABLE_ALIGNMENT.CENTER
    tbl.autofit = False
    # tblW explícito tras tblStyle (orden OOXML) — sin él el renderer
    # puede re-autofitar ignorando gridCol/tcW
    tblPr = tbl._tbl.tblPr
    tw = OxmlElement("w:tblW")
    tw.set(qn("w:w"), str(int(sum(widths) / 635)))   # EMU → twips
    tw.set(qn("w:type"), "dxa")
    style_el = tblPr.find(qn("w:tblStyle"))
    if style_el is not None:
        style_el.addnext(tw)
    else:
        tblPr.insert(0, tw)
    cell_margins(tbl)
    repeat_header(tbl.rows[0])
    # anchos fijos por columna
    tblGrid = tbl._tbl.find(qn("w:tblGrid"))
    if tblGrid is not None:
        for gc, w in zip(tblGrid.findall(qn("w:gridCol")), widths):
            gc.set(qn("w:w"), str(int(w / 635)))   # EMU → twips
    for i, row in enumerate(rows):
        for j in range(ncols):
            cell = tbl.rows[i].cells[j]
            cell.width = widths[j]
            text = row[j] if j < len(row) else ""
            par = cell.paragraphs[0]
            add_runs(par, text)
            for r in par.runs:
                r.font.size = Pt(8.5)
            if i == 0:
                for r in par.runs:
                    r.bold = True
                    r.font.color.rgb = RGBColor(0xFF, 0xFF, 0xFF)
                shade_cell(cell, "1E3A5F")
            elif i % 2 == 0:
                shade_cell(cell, "F2F5FA")
    doc.add_paragraph().paragraph_format.space_after = Pt(2)


def render_mermaid(code, outdir, idx):
    src = os.path.join(outdir, f"diagram-{idx}.mmd")
    png = os.path.join(outdir, f"diagram-{idx}.png")
    with open(src, "w", encoding="utf-8") as f:
        f.write(code)
    r = subprocess.run(
        ["npx", "-y", "@mermaid-js/mermaid-cli", "-i", src, "-o", png,
         "-b", "white", "-s", "2"],
        capture_output=True, text=True, timeout=180,
    )
    if r.returncode != 0 or not os.path.exists(png):
        print("mermaid render falló:", r.stderr[-500:])
        return None
    return png


def cover_title(doc):
    """Bloque tipográfico de portada."""
    for _ in range(5):
        doc.add_paragraph()
    p = doc.add_paragraph(); p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    r = p.add_run("ELUR UNIVERSAL")
    r.font.size = Pt(34); r.bold = True; r.font.color.rgb = INK
    p = doc.add_paragraph(); p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    r = p.add_run("Arquitectura Técnica")
    r.font.size = Pt(20); r.font.color.rgb = ACCENT
    p = doc.add_paragraph(); p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    r = p.add_run("Documento Maestro de Diseño — v" + DOC_VERSION)
    r.font.size = Pt(13); r.font.color.rgb = MUTED
    doc.add_paragraph()
    p = doc.add_paragraph(); p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    r = p.add_run("Una especificación abierta de UI multiplataforma,\n"
                  "con hosts de referencia y un kit de conformidad")
    r.font.size = Pt(12); r.italic = True; r.font.color.rgb = BODY
    doc.add_paragraph()


def cover_meta_table(doc, rows):
    """Tabla de metadatos de portada: 2 col, sin bordes, etiqueta en negrita."""
    data = [r for r in rows[1:] if len(r) >= 2]
    tbl = doc.add_table(rows=len(data), cols=2)
    tbl.alignment = WD_TABLE_ALIGNMENT.CENTER
    cell_margins(tbl, top=60, bottom=60, left=120, right=120)
    tbl.columns[0].width = Inches(1.9)
    tbl.columns[1].width = Inches(4.6)
    for i, (k, v) in enumerate(data):
        c0, c1 = tbl.rows[i].cells
        c0.width = Inches(1.9); c1.width = Inches(4.6)
        r = c0.paragraphs[0].add_run(k)
        r.bold = True; r.font.size = Pt(9.5); r.font.color.rgb = INK
        p1 = c1.paragraphs[0]
        add_runs(p1, v)
        for r in p1.runs:
            r.font.size = Pt(9.5); r.font.color.rgb = BODY
        shade_cell(c0, "EEF2F8")
    doc.add_page_break()


def part_divider(doc, text):
    """Página divisoria de parte: centrada, tipografía grande."""
    doc.add_page_break()
    for _ in range(8):
        doc.add_paragraph()
    parts = text.split("—", 1)
    main = parts[0].strip()
    p = doc.add_paragraph(); p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    r = p.add_run(main)
    r.font.size = Pt(28); r.bold = True; r.font.color.rgb = INK
    if len(parts) > 1:
        p = doc.add_paragraph(); p.alignment = WD_ALIGN_PARAGRAPH.CENTER
        r = p.add_run(parts[1].strip().title())
        r.font.size = Pt(16); r.font.color.rgb = ACCENT
    sub = PART_SUBS.get(main)
    if sub:
        doc.add_paragraph()
        p = doc.add_paragraph(); p.alignment = WD_ALIGN_PARAGRAPH.CENTER
        r = p.add_run(sub)
        r.font.size = Pt(11); r.italic = True; r.font.color.rgb = MUTED
    doc.add_page_break()


def add_page_break_before(par):
    par.paragraph_format.page_break_before = True


def add_footer(section):
    """Pie: 'Elur Universal — Documento Maestro vX.Y · Página N' centrado."""
    footer = section.footer
    footer.is_linked_to_previous = False
    p = footer.paragraphs[0] if footer.paragraphs else footer.add_paragraph()
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    r = p.add_run(DOC_TITLE + " · Página ")
    r.font.size = Pt(8.5); r.font.color.rgb = MUTED
    # campo PAGE
    fld = OxmlElement("w:fldSimple")
    fld.set(qn("w:instr"), " PAGE ")
    rPr_run = OxmlElement("w:r")
    rpr = OxmlElement("w:rPr")
    sz = OxmlElement("w:sz"); sz.set(qn("w:val"), "17")
    col = OxmlElement("w:color"); col.set(qn("w:val"), "5A5A6E")
    rpr.append(sz); rpr.append(col)
    rPr_run.append(rpr)
    t = OxmlElement("w:t"); t.text = "1"
    rPr_run.append(t)
    fld.append(rPr_run)
    p._p.append(fld)


def setup_styles(doc):
    st = doc.styles["Normal"]
    st.font.name = "Calibri"; st.font.size = Pt(10.5)
    st.font.color.rgb = BODY
    st.paragraph_format.space_after = Pt(6)
    st.paragraph_format.line_spacing = 1.15

    def hstyle(name, size, color, before=18, after=8):
        s = doc.styles[name]
        s.font.name = "Calibri"; s.font.size = Pt(size)
        s.font.bold = True; s.font.color.rgb = color
        s.paragraph_format.space_before = Pt(before)
        s.paragraph_format.space_after = Pt(after)
        s.paragraph_format.keep_with_next = True

    hstyle("Heading 1", 20, INK, before=0, after=14)
    hstyle("Heading 2", 14, ACCENT)
    hstyle("Heading 3", 11.5, H3COL, before=12, after=6)
    hstyle("Heading 4", 10.5, H4COL, before=10, after=4)

    for lname in ("List Bullet", "List Number"):
        try:
            s = doc.styles[lname]
            s.font.name = "Calibri"; s.font.size = Pt(10.5)
            s.font.color.rgb = BODY
            s.paragraph_format.space_after = Pt(3)
        except KeyError:
            pass


def convert(src, dst):
    set_version(src)
    doc = Document()
    # La evidencia citada en el contenido debe ser ≤ la fecha del
    # artefacto — sin esto el docx conserva la fecha de la plantilla y
    # contradice el principio de trazabilidad (P8).
    now = datetime.now(timezone.utc)
    doc.core_properties.created = now
    doc.core_properties.modified = now
    for s in doc.sections:
        s.left_margin = Inches(0.9); s.right_margin = Inches(0.9)
        s.top_margin = Inches(0.8); s.bottom_margin = Inches(0.8)
        add_footer(s)
    setup_styles(doc)

    lines = open(src, encoding="utf-8").read().split("\n")
    in_code = False
    code_lang = ""
    code_buf = []
    table_rows = []
    para_buf = []
    mermaid_idx = 0
    in_comment = False
    tmpdir = tempfile.mkdtemp(prefix="v5docx-")
    cover_done = False
    first_table_pending = False

    def flush_para():
        if para_buf:
            p = doc.add_paragraph()
            add_runs(p, " ".join(x.strip() for x in para_buf))
            para_buf.clear()

    def flush_table_rows():
        nonlocal table_rows, first_table_pending
        if not table_rows:
            return
        if first_table_pending:
            cover_meta_table(doc, table_rows)
            first_table_pending = False
        else:
            flush_table(doc, table_rows)
        table_rows = []

    def flush_code():
        nonlocal code_buf, code_lang, mermaid_idx
        if not code_buf:
            return
        ok_image = False
        if code_lang == "mermaid":
            png = render_mermaid("\n".join(code_buf), tmpdir, mermaid_idx)
            mermaid_idx += 1
            if png:
                from PIL import Image as _Img
                w, h = _Img.open(png).size
                width = min(Inches(6.3), Inches(5.6) * w / h)
                p = doc.add_paragraph()
                p.alignment = WD_ALIGN_PARAGRAPH.CENTER
                p.add_run().add_picture(png, width=width)
                ok_image = True
        if not ok_image:
            p = doc.add_paragraph()
            r = p.add_run("\n".join(code_buf))
            r.font.name = "Consolas"; r.font.size = Pt(8.5)
            p.paragraph_format.left_indent = Inches(0.3)
            p.paragraph_format.space_before = Pt(4)
            p.paragraph_format.space_after = Pt(4)
            shading = OxmlElement("w:shd")
            shading.set(qn("w:val"), "clear"); shading.set(qn("w:fill"), "F4F6F8")
            p._p.get_or_add_pPr().append(shading)
            pbdr = OxmlElement("w:pBdr")
            left = OxmlElement("w:left")
            left.set(qn("w:val"), "single"); left.set(qn("w:sz"), "12")
            left.set(qn("w:color"), "2D5A8F"); left.set(qn("w:space"), "8")
            pbdr.append(left)
            p._p.get_or_add_pPr().append(pbdr)
        code_buf = []
        code_lang = ""

    for line in lines:
        raw = line.rstrip("\n")
        if raw.strip().startswith("```"):
            if in_code:
                in_code = False
                flush_code()
            else:
                flush_para(); flush_table_rows()
                in_code = True
                code_lang = raw.strip()[3:].strip().lower()
            continue
        if in_code:
            code_buf.append(raw)
            continue

        # Comentarios HTML (marcadores docgen incl.) — transparentes:
        # inline dentro de celdas/párrafos; una línea solo-comentario no
        # separa tabla ni párrafo (sin esto cortan las tablas en dos).
        if in_comment or "<!--" in raw:
            out, rest = "", raw
            while rest:
                if in_comment:
                    end = rest.find("-->")
                    if end < 0:
                        rest = ""
                    else:
                        rest = rest[end + 3:]
                        in_comment = False
                else:
                    start = rest.find("<!--")
                    if start < 0:
                        out += rest
                        rest = ""
                    else:
                        out += rest[:start]
                        rest = rest[start + 4:]
                        in_comment = True
            if not out.strip():
                continue
            raw = out

        s = raw.strip()

        if s.startswith("|") and s.endswith("|"):
            flush_para()
            # split solo en pipes NO escapados; luego des-escapa \|
            cells = [c.strip().replace("\\|", "|")
                     for c in re.split(r"(?<!\\)\|", s[1:-1])]
            if re.match(r"^[\s:\-|]+$", s) and set(s) <= set("| :-–—\\"):
                continue
            table_rows.append(cells)
            continue
        else:
            flush_table_rows()

        if not s:
            flush_para()
            continue
        if s == "---":
            flush_para()
            continue

        m = re.match(r"^(#{1,4})\s+(.*)", s)
        if m:
            flush_para()
            level = len(m.group(1))
            # Los títulos no llevan runs con estilo: el code span se
            # rinde como texto plano en vez de mostrar los backticks.
            text = m.group(2).replace("`", "")
            if not cover_done:
                # primer H1 → portada
                cover_title(doc)
                first_table_pending = True
                cover_done = True
                continue
            if level == 1:
                if text.startswith("PARTE") or text.startswith("APÉNDICES"):
                    part_divider(doc, text)
                else:
                    h = doc.add_heading(text, level=1)
                    add_page_break_before(h)
            elif level == 2:
                if re.match(r"^\d+\.\s", text):
                    # capítulo numerado → jerarquía H1 (20pt, INK) + página nueva
                    h = doc.add_heading(text, level=1)
                    add_page_break_before(h)
                elif re.match(r"^[A-Z]\.\s", text):
                    # sección de apéndice → H2 + página nueva
                    h = doc.add_heading(text, level=2)
                    add_page_break_before(h)
                else:
                    doc.add_heading(text, level=2)
            elif level == 3:
                doc.add_heading(text, level=3)
            else:
                doc.add_heading(text, level=4)
            continue

        m = re.match(r"^[-*]\s+(.*)", s)
        if m:
            flush_para()
            p = doc.add_paragraph(style="List Bullet")
            add_runs(p, m.group(1))
            continue

        m = re.match(r"^(\d+)\.\s+(.*)", s)
        if m:
            flush_para()
            # Numeración literal del fuente — el estilo "List Number" de
            # Word continúa la secuencia entre listas distintas del
            # documento (los números del markdown quedan re-numerados y
            # pierden su valor de cita).
            p = doc.add_paragraph()
            p.paragraph_format.left_indent = Inches(0.3)
            p.paragraph_format.first_line_indent = Inches(-0.3)
            p.paragraph_format.space_after = Pt(3)
            add_runs(p, f"{m.group(1)}. {m.group(2)}")
            continue

        para_buf.append(s)

    flush_para(); flush_table_rows(); flush_code()

    # propiedades del documento
    cp = doc.core_properties
    cp.title = DOC_TITLE
    cp.author = "Deiver Vasquez"
    cp.subject = "Arquitectura técnica — Elur Universal"

    doc.save(dst)


if __name__ == "__main__":
    convert(sys.argv[1], sys.argv[2])
    print("ok")
