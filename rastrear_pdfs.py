#!/usr/bin/env python3
"""Rastreador automático de PDFs oficiais dos editais vigentes.

Visita em paralelo as páginas oficiais dos editais ativos no radar.db, remove
cabeçalhos/menus/rodapés antes de buscar links, exige comprovação real de que o
arquivo é um Edital/Regulamento/Chamada (ignorando Cartas de Serviços, manuais de
cadastro, guias de ética, relatórios, folhetos e resultados) e grava na tabela
`editais_pdfs`. Não consome créditos de IA nem buscador.
"""
import re
import sqlite3
import unicodedata
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime
from urllib.parse import unquote, urljoin, urlparse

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

RE_EDITAL_OBRIGATORIO = re.compile(
    r"edital|regulamento|chamada|chamamento|rerratif|retifica|termo[-_\s]*de[-_\s]*refer|diretrizes|edital[-_\s]*retificado|elo[-_\s]*conecta|plataforma[-_\s]*inovacao",
    re.I,
)
RE_NEGATIVO = re.compile(
    r"carta[-_\s]*de[-_\s]*servi|manual[-_\s]*cliente|manual[-_\s]*de[-_\s]*cadastro|manualcartaobb|tutorial|"
    r"transparencia|etica|derechos[-_\s]*autor|agentes[-_\s]*financeiros|casos[-_\s]*sucesso|relatorio|"
    r"folheto|webinar|investing[-_\s]*to[-_\s]*shape|apresentacao|cartilha|infografico|comunicado|"
    r"credenciamento[-_\s]*de[-_\s]*fornecedores|privacidade|lgpd|cookies|resultado|homologa[cç][aã]o|"
    r"aprovad|classificad|enquadramento|ata[-_\s]|estatuto|compliance|termo[-_\s]*de[-_\s]*uso|"
    r"anexo[-_\s]?[2-9]|curriculo|modelo[-_\s]*de[-_\s]*declaracao|manual[-_\s]*operacional|guia[-_\s]*de[-_\s]*cadastro",
    re.I,
)
STOPWORDS = {
    "edital", "chamada", "publica", "programa", "para", "startups", "startup",
    "selecao", "inovacao", "aberta", "processo", "seletivo", "fluxo", "continuo",
    "projeto", "projetos", "empresas", "empresa", "brasil", "nacional", "apoio",
    "desenvolvimento", "tecnologia", "tecnologias", "solucoes", "solucao",
    "subvencao", "economica", "fomento", "com", "dos", "das", "nos", "nas",
    "por", "que", "uma", "sobre", "entre", "como", "mais", "ciclo", "edicao",
}


def norm(s):
    s = unicodedata.normalize("NFKD", unquote(str(s or "")))
    s = "".join(c for c in s if not unicodedata.combining(c)).lower()
    return re.sub(r"[^a-z0-9]+", " ", s).strip()


def palavras_titulo(titulo):
    return {w for w in norm(titulo).split() if len(w) >= 4 and w not in STOPWORDS}


def eh_pagina_generica(url):
    p = urlparse(url or "")
    path = p.path.strip("/").lower()
    return path == "" or bool(re.search(r"^(?:pt/)?(?:chamadas|editais|oportunidades|programas|desafios|vagas|controle-de-editais-\d+)$", path))


def pdf_eh_valido_em_si(url_pdf, texto_link="", titulo_edital="", url_origem=""):
    alvo_norm = norm(f"{url_pdf} {texto_link}")
    if RE_NEGATIVO.search(alvo_norm):
        return False
    eh_pdf = bool(re.search(r"\.pdf(?:\?|$)|/@@display-file/file|/editals/documents/", url_pdf or "", re.I))
    if not eh_pdf:
        return False
    # Exige sinal inequívoco de que é um edital/regulamento/chamada (nunca PDF genérico do site)
    if not RE_EDITAL_OBRIGATORIO.search(alvo_norm):
        return False
    # Se a página de origem for uma homepage ou listagem genérica (ex: desafios.enap.gov.br/, fapesp.br/chamadas/),
    # exige que o nome do PDF ou texto do link tenha relação real com o título do edital
    if url_origem and eh_pagina_generica(url_origem) and titulo_edital:
        pt = palavras_titulo(titulo_edital)
        if pt and not (pt & set(alvo_norm.split())):
            return False
    return True


def pontuar_pdf(href, texto_link, host_origem, titulo_edital, url_origem):
    if not pdf_eh_valido_em_si(href, texto_link, titulo_edital, url_origem):
        return -100
    alvo_norm = norm(f"{href} {texto_link}")
    pts = 10
    h = (urlparse(href).hostname or "").lower().removeprefix("www.")
    if h == host_origem or (host_origem and h.endswith("." + host_origem)):
        pts += 5
    if re.search(r"\bedital\b|\bregulamento\b|\bchamada\b|\bchamamento\b", alvo_norm):
        pts += 10
    if re.search(r"rerratif|retifica|consolidad|atualizad", alvo_norm):
        pts += 4
    pt = palavras_titulo(titulo_edital)
    if pt:
        comuns = pt & set(alvo_norm.split())
        pts += min(15, len(comuns) * 5)
    if re.search(r"2026|2027", alvo_norm):
        pts += 3
    if re.search(r"202[0-3]", alvo_norm):
        pts -= 8
    return pts


def buscar_pdf_na_pagina(url, titulo_edital=""):
    if not url or not url.startswith("http"):
        return None
    if re.search(r"\.pdf(?:\?|$)", url, re.I):
        return url if not RE_NEGATIVO.search(norm(url)) else None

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
        return r.url if not RE_NEGATIVO.search(norm(r.url)) else None
    if "html" not in ctype:
        return None

    host_origem = (urlparse(r.url).hostname or "").lower().removeprefix("www.")
    sopa = BeautifulSoup(r.text, "html.parser")
    # Remove cabeçalhos, menus de navegação e rodapés institucionais antes de procurar PDFs
    for tag in sopa(["header", "nav", "footer", "aside", "script", "style"]):
        tag.decompose()

    melhor_url, melhor_pts = None, 14
    for a in sopa.find_all("a", href=True):
        href_bruto = a["href"].strip()
        if not href_bruto or href_bruto.startswith(("#", "javascript:", "mailto:")):
            continue
        alvo = urljoin(r.url, href_bruto).split("#")[0]
        if not alvo.startswith("http"):
            continue
        rotulo = a.get_text(" ", strip=True)
        pts = pontuar_pdf(alvo, rotulo, host_origem, titulo_edital, url)
        if pts > melhor_pts:
            melhor_pts = pts
            melhor_url = alvo

    return melhor_url


def rastrear():
    print("📄 Rastreando e auditando links diretos de PDFs oficiais nos editais vigentes...")
    con = sqlite3.connect("radar.db")
    con.row_factory = sqlite3.Row
    con.execute(
        "CREATE TABLE IF NOT EXISTS editais_pdfs("
        "edital_id TEXT PRIMARY KEY, url_pdf TEXT NOT NULL, atualizado_em TEXT NOT NULL)"
    )
    con.commit()

    # 1. Limpeza imediata de PDFs falsos positivos já salvos anteriormente (Cartas de Serviços, Manuais, Rodapés)
    existentes = con.execute(
        "SELECT p.edital_id, p.url_pdf, e.titulo, e.url FROM editais_pdfs p LEFT JOIN editais e ON e.id = p.edital_id"
    ).fetchall()
    removidos = 0
    for row in existentes:
        if not pdf_eh_valido_em_si(row["url_pdf"], "", row["titulo"] or "", row["url"] or ""):
            con.execute("DELETE FROM editais_pdfs WHERE edital_id=?", (row["edital_id"],))
            removidos += 1
    if removidos:
        con.commit()
        print(f"🧹 {removidos} PDF(s) institucionais/irrelevantes removidos (manuais, cartas de serviços, rodapés).")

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

    pendentes = []
    diretos = 0
    for r in rows:
        if re.search(r"\.pdf(?:\?|$)", r["url"] or "", re.I):
            if not RE_NEGATIVO.search(norm(r["url"])):
                con.execute(
                    "INSERT OR REPLACE INTO editais_pdfs VALUES(?,?,?)",
                    (r["id"], r["url"], agora_iso),
                )
                diretos += 1
        else:
            pendentes.append((r["id"], r["titulo"] or "", r["url"]))
    con.commit()

    print(f"🔎 Verificando {len(pendentes)} editais com filtro rigoroso (sem rodapé/menu)...")
    atualizados = 0
    with ThreadPoolExecutor(max_workers=8) as pool:
        futuros = {pool.submit(buscar_pdf_na_pagina, u, t): (eid, t, u) for eid, t, u in pendentes}
        for fut in as_completed(futuros):
            eid, titulo, u = futuros[fut]
            try:
                pdf = fut.result()
                if pdf:
                    con.execute(
                        "INSERT OR REPLACE INTO editais_pdfs VALUES(?,?,?)",
                        (eid, pdf, agora_iso),
                    )
                    atualizados += 1
                    print(f"  ✅ PDF oficial validado: {titulo[:65]} -> {pdf}")
            except Exception:
                pass

    con.commit()
    total_pdfs = con.execute("SELECT COUNT(*) FROM editais_pdfs").fetchone()[0]
    con.close()
    print(f"🎉 Auditoria e rastreamento concluídos: {total_pdfs} editais com PDF oficial validado ({atualizados} novos, {removidos} falsos positivos limpos).")


if __name__ == "__main__":
    rastrear()
