# -*- coding: utf-8 -*-
"""
tools/make-research-docx.py —— 把 Markdown 版调研报告转成 Word。
2026-12-19

用法：python tools/make-research-docx.py
输入：docs/GitHub同类项目对照-2026-12-19.md
输出：docs/GitHub同类项目对照-2026-12-19.docx

只用 python-docx，不引其他依赖。
"""
import re
import sys
import os

from docx import Document
from docx.shared import Pt, RGBColor, Cm
from docx.enum.table import WD_TABLE_ALIGNMENT
from docx.oxml.ns import qn

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, 'docs', 'GitHub同类项目对照-2026-12-19.md')
DST = os.path.join(ROOT, 'docs', 'GitHub同类项目对照-2026-12-19.docx')

CN_FONT = '微软雅黑'
CODE_FONT = 'Consolas'
BACKTICK = chr(96)


def set_cn_font(run, name=CN_FONT):
    run.font.name = name
    rPr = run._element.get_or_add_rPr()
    rFonts = rPr.find(qn('w:rFonts'))
    if rFonts is None:
        rFonts = rPr.makeelement(qn('w:rFonts'), {})
        rPr.append(rFonts)
    rFonts.set(qn('w:eastAsia'), name)
    rFonts.set(qn('w:ascii'), name)
    rFonts.set(qn('w:hAnsi'), name)


def pick_style(doc, *names):
    for n in names:
        try:
            return doc.styles[n]
        except KeyError:
            continue
    return None


def add_rich(par, text, size=10.5, base_bold=False):
    """把 **粗体**、`代码`、[链接](url) 渲染成 Word 样式。"""
    for i, chunk in enumerate(text.split('**')):
        bold = (i % 2 == 1) or base_bold
        parts = re.split('(' + BACKTICK + '[^' + BACKTICK + ']+' + BACKTICK + ')', chunk)
        for part in parts:
            if not part:
                continue
            if part.startswith(BACKTICK) and part.endswith(BACKTICK) and len(part) >= 2:
                r = par.add_run(part[1:-1])
                rpr = r._element.get_or_add_rPr()
                rf = rpr.find(qn('w:rFonts'))
                if rf is None:
                    rf = rpr.makeelement(qn('w:rFonts'), {})
                    rpr.append(rf)
                rf.set(qn('w:eastAsia'), CODE_FONT)
                rf.set(qn('w:ascii'), CODE_FONT)
                r.font.size = Pt(size - 0.5)
                r.font.color.rgb = RGBColor(0xA0, 0x30, 0x30)
                r.bold = bold
            else:
                for seg in re.split(r'(\[[^\]]+\]\([^)]+\))', part):
                    if not seg:
                        continue
                    m = re.match(r'^\[([^\]]+)\]\(([^)]+)\)$', seg)
                    if m:
                        r = par.add_run(m.group(1))
                        r.underline = True
                        r.font.color.rgb = RGBColor(0x1F, 0x5C, 0x99)
                        r.bold = bold
                        set_cn_font(r)
                    else:
                        r = par.add_run(seg)
                        r.bold = bold
                        set_cn_font(r)
                        r.font.size = Pt(size)


def parse_table(lines):
    rows = []
    for ln in lines:
        cells = [c.strip() for c in ln.strip().strip('|').split('|')]
        if all(re.fullmatch(r':?-{2,}:?', c or '') for c in cells):
            continue
        rows.append(cells)
    return rows


def main():
    if not os.path.exists(SRC):
        print('找不到源文件: ' + SRC)
        sys.exit(1)
    with open(SRC, encoding='utf-8') as f:
        lines = f.read().split(chr(10))

    doc = Document()
    style = doc.styles['Normal']
    style.font.name = CN_FONT
    style.font.size = Pt(10.5)
    style.element.rPr.rFonts.set(qn('w:eastAsia'), CN_FONT)

    sec = doc.sections[0]
    sec.left_margin = Cm(2.0)
    sec.right_margin = Cm(2.0)
    sec.top_margin = Cm(2.2)
    sec.bottom_margin = Cm(2.2)

    st_block = pick_style(doc, 'Intense Quote', 'Quote', 'Block Text')
    st_bullet = pick_style(doc, 'List Bullet', 'List Paragraph')
    st_bullet2 = pick_style(doc, 'List Bullet 2', 'List Paragraph')
    st_number = pick_style(doc, 'List Number', 'List Paragraph')

    sizes = {1: 18, 2: 15, 3: 12.5, 4: 11}
    i = 0
    while i < len(lines):
        ln = lines[i].rstrip()

        if ln.startswith('|') and i + 1 < len(lines) and lines[i+1].startswith('|'):
            block = []
            while i < len(lines) and lines[i].startswith('|'):
                block.append(lines[i])
                i += 1
            rows = parse_table(block)
            if rows:
                ncol = max(len(r) for r in rows)
                t = doc.add_table(rows=0, cols=ncol)
                t.style = 'Light Grid Accent 1'
                t.alignment = WD_TABLE_ALIGNMENT.CENTER
                t.autofit = True
                for ri, row in enumerate(rows):
                    cells = t.add_row().cells
                    for ci in range(ncol):
                        txt = row[ci] if ci < len(row) else ''
                        cell = cells[ci]
                        cell.text = ''
                        p = cell.paragraphs[0]
                        p.paragraph_format.space_after = Pt(1)
                        add_rich(p, txt, size=9, base_bold=(ri == 0))
                doc.add_paragraph()
            continue

        if ln.startswith('#'):
            level = len(ln) - len(ln.lstrip('#'))
            text = ln.lstrip('#').strip()
            p = doc.add_paragraph()
            add_rich(p, text, size=sizes.get(level, 11))
            p.style = doc.styles['Heading %d' % min(level, 4)]
            for r in p.runs:
                set_cn_font(r)
                r.font.color.rgb = RGBColor(0x1A, 0x1A, 0x1A)
            i += 1
            continue

        if ln.strip() == '---':
            i += 1
            continue

        if ln.startswith('>'):
            text = ln.lstrip('>').strip()
            if text == '':
                i += 1
                continue
            p = doc.add_paragraph()
            add_rich(p, text, size=10)
            if st_block is not None:
                p.style = st_block
            p.paragraph_format.left_indent = Pt(24)
            for r in p.runs:
                set_cn_font(r)
                r.font.size = Pt(10)
                r.italic = True
                r.font.color.rgb = RGBColor(0x44, 0x44, 0x44)
            i += 1
            continue

        m = re.match(r'^(\s*)([-*])\s+(.*)$', ln)
        if m:
            indent, bullet, text = m.groups()
            p = doc.add_paragraph()
            add_rich(p, text, size=10)
            st = st_bullet if len(indent) < 2 else st_bullet2
            if st is not None:
                p.style = st
            for r in p.runs:
                set_cn_font(r)
            i += 1
            continue

        m = re.match(r'^(\s*)(\d+)\.\s+(.*)$', ln)
        if m:
            text = m.group(3)
            p = doc.add_paragraph()
            add_rich(p, text, size=10)
            if st_number is not None:
                p.style = st_number
            for r in p.runs:
                set_cn_font(r)
            i += 1
            continue

        if ln.strip() == '':
            i += 1
            continue

        p = doc.add_paragraph()
        add_rich(p, ln.strip(), size=10.5)
        for r in p.runs:
            set_cn_font(r)
        i += 1

    doc.save(DST)
    print('已生成: ' + DST)
    print('段落 %d，表格 %d' % (len(doc.paragraphs), len(doc.tables)))


if __name__ == '__main__':
    main()
