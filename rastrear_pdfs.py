#!/usr/bin/env python3
"""Rastreador automático de PDFs oficiais dos editais vigentes.

Visita em paralelo as páginas oficiais dos editais ativos no radar.db que ainda
não possuem link direto para PDF, identifica o PDF principal do edital/regulamento
(ignorando resultados, listas de aprovados e políticas de privacidade) e grava
na coluna `url_pdf` da tabela `editais`. Não consome créditos de IA nem buscador.
"""
import re
import sqlite3
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime
from urllib.parse import urljoin, urlparse

import requests
import urllib3
from bs4 import BeautifulSoup

urllib3.disable_warnings(urllib3.exceptions.InsecureRequestWarning)
try:
    import truststore
    truststore.inject_into_ssl()
except Exception:
    pass

UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"

RE_POSITIVO = re.compile(
    r"edital|regulamento|chamada|chamamento|rerratif|retifica|termo[-_\s]*de[-_\s]*refer|manual|normas|regras|sele[cç][aã]o|diretrizes|guia",
    re.I,
)
RE_NEGATIVO = re.compile(
    r"privacidade|lgpd|cookies|resultado|homologa[cç][aã]o|aprovad|classificad|enquadramento|ata[-_\s]|relatorio[-_\s]anual|estatuto|codigo[-_\s]de[-_\s]etica|compliance|termo[-_\s]de[-_\s]uso|anexo[-_\s]?[2-9]|curriculo|modelo[-_\s]de[-_\s]declaracao",
    re.I,
)


def pontuar_pdf(href, texto_link, host_origem):
    alvo = f"{href} {texto_link}"
    if RE_NEGATIVO.search(alvo):
        return -100
    pts = 0
    if re.search(r"\.pdf(?:\?|$)", href, re.I):
        pts += 10
    elif re.search(r"download|arquivo|documento|/bitstream/|/wp-content/uploads/|/documents/", href, re.I) and "pdf" in alvo.lower():
        pts += 6
    else:
        return -100

    h = (urlparse(href).hostname or "").lower().removeprefix("www.")
    if h == host_origem or (host_origem and h.endswith("." + host_origem)):
        pts += 5
    if re.search(r"edital|regulamento|chamada|chamamento", alvo, re.I):
        pts += 12
    if re.search(r"rerratif|retifica|consolidad|atualizad", alvo, re.I):
        pts += 4
    if RE_POSITIVO.search(alvo):
        pts += 4
    if re.search(r"2026|2027", alvo):
        pts += 3
    if re.search(r"202[0-4]", alvo):
        pts -= 8
    return pts


def buscar_pdf_na_pagina(url):
    if not url or not url.startswith("http"):
        return None
    if re.search(r"\.pdf(?:\?|$)", url, re.I):
        return url

    def _get(verify=True):
        return requests.get(url, headers={"User-Agent": UA}, timeout=(6, 12), verify=verify, allow_redirects=True)

    try:
        r = _get(True)
    except requests.exceptions.SSLError:
        try:
            r = _get(False)
        except Exception:
            return None
    except Exception:
        return None

    if not r.ok:
        return None
    ctype = (r.headers.get("content-type") or "").lower()
    if "pdf" in ctype or r.content[:5] == b"%PDF-":
        return r.url
    if "html" not in ctype:
        return None

    host_origem = (urlparse(r.url).hostname or "").lower().removeprefix("www.")
    sopa = BeautifulSoup(r.text, "html.parser")
    melhor_url, melhor_pts = None, 9

    for a in sopa.find_all("a", href=True):
        href_bruto = a["href"].strip()
        if not href_bruto or href_bruto.startswith(("#", "javascript:", "mailto:")):
            continue
        alvo = urljoin(r.url, href_bruto).split("#")[0]
        if not alvo.startswith("http"):
            continue
        rotulo = a.get_text(" ", strip=True)
        pts = pontuar_pdf(alvo, rotulo, host_origem)
        if pts > melhor_pts:
            melhor_pts = pts
            melhor_url = alvo

    return melhor_url


def rastrear():
    print("📄 Rastreando links diretos de PDFs oficiais nos editais vigentes...")
    con = sqlite3.connect("radar.db")
    con.row_factory = sqlite3.Row
    con.execute(
        "CREATE TABLE IF NOT EXISTS editais_pdfs("
        "edital_id TEXT PRIMARY KEY, url_pdf TEXT NOT NULL, atualizado_em TEXT NOT NULL)"
    )
    con.commit()

    hoje = datetime.now().strftime("%Y-%m-%d")
    agora_iso = datetime.now().isoformat(timespec="seconds")
    rows = con.execute(
        """
        SELECT e.id, e.titulo, e.url, p.url_pdf
        FROM editais e
        LEFT JOIN editais_pdfs p ON p.edital_id = e.id
        WHERE (e.prazo >= ? OR e.prazo IS NULL)
          AND (p.url_pdf IS NULL OR p.url_pdf = '')
          AND e.url LIKE 'http%'
        """,
        (hoje,),
    ).fetchall()

    # Marca de imediato os que já apontam direto para .pdf
    pendentes = []
    diretos = 0
    for r in rows:
        if re.search(r"\.pdf(?:\?|$)", r["url"] or "", re.I):
            con.execute(
                "INSERT OR REPLACE INTO editais_pdfs VALUES(?,?,?)",
                (r["id"], r["url"], agora_iso),
            )
            diretos += 1
        else:
            pendentes.append((r["id"], r["titulo"], r["url"]))
    con.commit()

    # Deduplica URLs repetidas para visitar cada página uma única vez
    urls_unicas = list({u for _, _, u in pendentes})
    print(f"🔎 {len(urls_unicas)} páginas oficiais serão verificadas em busca do PDF do edital (já diretos: {diretos})...")

    mapa_pdf = {}
    with ThreadPoolExecutor(max_workers=8) as pool:
        futuros = {pool.submit(buscar_pdf_na_pagina, u): u for u in urls_unicas}
        for fut in as_completed(futuros):
            u = futuros[fut]
            try:
                pdf = fut.result()
                if pdf:
                    mapa_pdf[u] = pdf
            except Exception:
                pass

    atualizados = 0
    for eid, titulo, u in pendentes:
        pdf = mapa_pdf.get(u)
        if pdf:
            con.execute(
                "INSERT OR REPLACE INTO editais_pdfs VALUES(?,?,?)",
                (eid, pdf, agora_iso),
            )
            atualizados += 1
            print(f"  ✅ PDF encontrado: {titulo[:65]} -> {pdf}")

    con.commit()
    con.close()
    print(f"🎉 Rastreamento concluído: {diretos + atualizados} editais com PDF oficial vinculado ({atualizados} novos PDFs descobertos).")


if __name__ == "__main__":
    rastrear()
