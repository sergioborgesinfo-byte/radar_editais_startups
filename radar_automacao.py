"""Verificação automática antes da publicação; não contém credenciais."""
import hashlib
import json
import re
import unicodedata
from datetime import datetime, timedelta
from difflib import SequenceMatcher
from urllib.parse import urljoin, urlparse
from zoneinfo import ZoneInfo

VERSAO = "startup-automatico-v6"
FUSO = ZoneInfo("America/Sao_Paulo")
DOMINIOS = (
    "sebrae.com.br", "sebraestartups.com.br", "hubgoias.org",
    "acelera-hubgoias.innovc.com.br", "fapesc.sc.gov.br",
    "venturehub.se", "tecnosinos.com.br", "startup.google.com", "startup.google.com.br",
    "wow.ac", "darwinstartups.com", "aceventures.com.br", "fi.co",
    "usp.br", "unicamp.br", "ufpe.br", "ufmg.br", "pucminas.br", "unesp.br",
    "facepe.br", "fapemig.br", "fapesp.br", "faperj.br", "fapergs.rs.gov.br",
    "fapesb.ba.gov.br", "funcap.ce.gov.br", "fara.pr.gov.br", "fapt.to.gov.br",
    "fapema.br", "fapeal.br", "fapepi.pi.gov.br", "fapeg.go.gov.br", "fapemat.mt.gov.br",
    "fundect.ms.gov.br", "fapespa.pa.gov.br", "fapero.ro.gov.br", "faperr.rr.gov.br",
    "fapitec.se.gov.br", "fapesq.rpp.br", "prosas.com.br", "inovativa.online",
    "inovativabrasil.com.br", "enap.gov.br", "abdi.com.br", "embrapii.org.br",
    "finatec.org.br", "cbamazonia.org", "portodigital.org",
    "ufla.br", "ufv.br", "ufrj.br", "ufrgs.br", "ufsc.br", "ufpr.br", "ufba.br",
    "ufc.br", "unb.br", "ufes.br", "ufg.br", "ufpa.br", "ufscar.br", "ufu.br",
    "ufjf.br", "ufop.br", "ufabc.edu.br", "unifei.edu.br", "pucrs.br", "puc-rio.br",
    "pucpr.br", "bhtec.org.br", "superaparque.com.br", "pqtec.org.br", "certi.org.br",
    "biominas.org.br", "inatel.br", "cietec.org.br", "sapiensparque.com.br",
    "f6s.com", "even3.com.br",
    "aevo.com.br", "arcelormittal.com.br", "bnb.gov.br", "inovabra.com.br", "bradesco.com.br",
    "cemig.com.br", "claro.com.br", "embratur.com.br", "enel.com.br", "openinnovability.enel.com",
    "fleury.com.br", "iaf.gov", "institutoacp.org.br", "microsoft.com", "neoventures.global",
    "nvidia.com", "senai.br", "portaldaindustria.com.br", "sesi.org.br", "shell.com.br",
    "rockstart.com", "unknowngroup.com", "vivo.com.br", "wayra.com.br", "wayra.com",
    "acolab.com.br", "acolabam.com.br", "aevoinnovate.net", "fundacionmapfre.com.br", "curitiba.pr.gov.br",
    "fenasbac.com.br", "bcb.gov.br", "eretz.bio", "inovahc.com.br", "agtechgarage.com",
    "pulsehub.com.br", "embrapa.br", "brazillab.org.br", "vedacitlabs.com.br", "cubo.network",
    "distrito.me", "conexo.solutions", "dasa.com.br", "tupy.com.br", "ache.com.br",
    "innovationlatam.com", "mininglab.com.br", "natura.com.br", "elo.com.br", "fundinnovation.dev",
    "tetrapak.com", "fundacaolemann.org.br", "institutoayrtonsenna.org.br", "terracotta.ventures",
    "acate.com.br", "startupsc.com.br", "midihub.com.br", "blog.youtube", "hotmilk.pucpr.br",
    "fiemglab.com.br", "brdelabs.com.br", "institutocaldeira.org.br", "baita.ac",
    "abstartups.com.br", "anprotec.org.br", "softex.br", "artemisia.org.br",
)
FONTES = (
    ("Finep Tecnologias Digitais — fonte oficial", "https://www.finep.gov.br/e/chamada-publica/222684/755485"),
    ("Formação GovTech — executor", "https://www.acelera-hubgoias.innovc.com.br/"),
    ("IT Potengi — edital oficial", "https://portal.ifrn.edu.br/documents/27992/EDITAL_332026compressed.pdf"),
    ("Canastra HUB — IFMG", "https://www.ifmg.edu.br/portal/noticias/canastra-hub-abre-inscricoes-para-pre-incubacao-e-incubacao-de-projetos-inovadores"),
)
INSTRUCOES = """
Além dos campos já solicitados, responda:
"fonte_responsavel": boolean,
"trecho_responsavel": citação literal da identificação do responsável,
"prazo_e_inscricao": boolean,
"prazo_hora": "HH:MM" ou null,
"identificador_edital": número/ano literal da chamada ou null,
"inscricoes_abertas": boolean,
"trecho_abertura": citação literal de inscrição atualmente aberta,
"sem_data_final": boolean.
Aceite programas de aceleração, incubação (presencial, residente, virtual ou associada),
pré-incubação, seleção de empresas residentes/associadas em parques tecnológicos,
programas para spin-offs acadêmicas ou empresas de base tecnológica (EBTs), desafios
e seleção de investimento para startups, mesmo sem a palavra edital. e_edital significa oportunidade concreta.
sem_data_final=true somente para inscrições abertas sem data final definida.
Não confunda newsletter, banco genérico de contatos ou "em breve" com seleção aberta.
Não use sem_data_final para ignorar uma data vencida. Em notícias antigas sem
situação atual verificável, inscricoes_abertas=false.
fonte_responsavel também pode ser notícia do próprio responsável ou co-realizador sobre sua chamada (ex.: programas.sebraestartups.com.br, acate.com.br, startupsc.com.br, blog oficial de empresa co-realizadora).
fonte_responsavel=true somente para página/documento do responsável pela
chamada, executor ou plataforma oficial de inscrição. Notícias de terceiros,
apresentações gerais, agregadores e cópias de documentos não são fonte oficial.
Observe o domínio da URL e a identidade da instituição. Um PDF em site público
de outra instituição não é automaticamente a fonte responsável pela chamada.
trecho_responsavel deve existir literalmente no texto.
prazo_e_inscricao=true somente quando a data encerra a submissão de propostas
ou inscrições, não resultado, evento, vigência geral ou início da formação.
Se houver retificação, use o prazo final mais recente que estiver comprovado.
Em fluxo contínuo aceite uma data final apenas se o período de inscrição
estiver explicitamente delimitado no edital. Não transforme vigência em prazo.
prazo_hora deve estar no trecho_prazo; não presuma horário ausente.
identificador_edital deve ser literal; preserve edição e ano na identificação.
"""
SCHEMA = """
CREATE TABLE IF NOT EXISTS verificacoes_automaticas (
 edital_id TEXT PRIMARY KEY, url TEXT NOT NULL, versao TEXT NOT NULL,
 conferido_em TEXT NOT NULL, trecho_publico TEXT NOT NULL,
 trecho_prazo TEXT, trecho_responsavel TEXT NOT NULL,
 limite_iso TEXT, chave_edicao TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS pendencias_automaticas (
 url TEXT PRIMARY KEY, titulo TEXT, orgao TEXT, motivo TEXT NOT NULL,
 tentado_em TEXT NOT NULL
);
"""
_visitadas = set()
_resolucoes = 0
_dominios = set(DOMINIOS)


def agora():
    return datetime.now(FUSO)


def normalizar(s):
    s = unicodedata.normalize("NFKD", str(s or ""))
    s = "".join(c for c in s if not unicodedata.combining(c)).lower()
    return re.sub(r"[^a-z0-9]+", " ", s).strip()


def host(url):
    p = urlparse(url)
    if p.scheme not in ("http", "https") or p.username or p.password:
        return ""
    return (p.hostname or "").lower().removeprefix("www.")


def institucional(url):
    h = host(url)
    return bool(h) and (
        h.endswith((".gov.br", ".edu.br", ".org.br"))
        or bool(re.search(r"(?:^|\.)(?:uf[a-z]{1,6}|un[a-z]{1,6}|cefet[a-z0-9-]*|if[a-z]{1,6})\.br$", h))
        or any(h == d or h.endswith("." + d) for d in _dominios)
    )


def preparar(con, cfg):
    global _resolucoes, _dominios
    con.executescript(SCHEMA)
    colunas = {x[1] for x in con.execute("PRAGMA table_info(verificacoes_automaticas)")}
    for nome, tipo in (("sem_data_final", "INTEGER DEFAULT 0"), ("trecho_abertura", "TEXT")):
        if nome not in colunas:
            con.execute(f"ALTER TABLE verificacoes_automaticas ADD COLUMN {nome} {tipo}")
    _visitadas.clear()
    _resolucoes = 0
    _dominios = set(DOMINIOS)
    # Domínios oficiais declarados nos programas pelo mantenedor do projeto.
    for p in cfg.get("programas", []):
        if p.get("ativo", True):
            for d in p.get("dominios", []):
                h = host("https://" + d)
                if h:
                    _dominios.add(h)
    fontes = cfg.setdefault("fontes", [])
    existentes = {f.get("url") for f in fontes}
    for nome, url in FONTES:
        if url not in existentes:
            fontes.insert(0, {"nome": nome, "url": url, "tipo": "pagina"})
    return cfg


def _pendente(con, url, motivo, d=None):
    d = d or {}
    con.execute(
        "INSERT OR REPLACE INTO pendencias_automaticas VALUES(?,?,?,?,?)",
        (url, d.get("titulo"), d.get("orgao"), motivo, agora().isoformat()),
    )
    con.execute("UPDATE editais SET revisar=1 WHERE url=?", (url,))
    con.commit()


def _literal(r, trecho, texto):
    return isinstance(trecho, str) and bool(trecho.strip()) and r.norm(trecho) in r.norm(texto)


AGREGADORES_NAO_OFICIAIS = (
    "capitaai.com.br", "alertaeditais.com.br", "meufomento.com.br",
    "stratago.com.br", "seteia.com.br", "santotech.com.br",
)
TITULO_LISTAGEM_RE = re.compile(
    r"^(?:editais?\s+(?:abertos?|culturais?|para\s+projetos)|lista\s+de\s+editais|resultado\s+(?:da|do|final|parcial)|"
    r"homologacao|concluidas?\s+visitas)",
    re.I,
)


def _responsavel(r, url, d, texto):
    if d.get("fonte_responsavel") is not True:
        return False
    h = host(url)
    if any(h == ag or h.endswith("." + ag) for ag in AGREGADORES_NAO_OFICIAIS):
        return False
    if TITULO_LISTAGEM_RE.search(normalizar(d.get("titulo"))):
        return False
    if not institucional(url):
        genericos = {"instituto", "fundacao", "programa", "startup", "startups", "aceleradora", "incubadora", "brasil", "universidade", "inovacao", "tecnologia", "grupo", "centro"}
        marcas = [x for x in normalizar(d.get("orgao")).split() if len(x)>=6 and x not in genericos]
        # Novas instituições podem entrar sem cadastro prévio quando a marca
        # consta do domínio próprio e a extração comprova a fonte responsável.
        dominio = h.split(".")[0]
        if not h or not any(m in dominio for m in marcas):
            return False
    if not _literal(r, d.get("trecho_responsavel"), texto):
        return False
    orgao = normalizar(d.get("orgao"))
    # Não aceitar apresentações de terceiros como documentos dessas instituições.
    for nome, dominio in (("finep", "finep.gov.br"), ("ifrn", "ifrn.edu.br"), ("ifmg", "ifmg.edu.br")):
        if nome in orgao.split() and not (h == dominio or h.endswith("." + dominio)):
            return False
    return True


def _links_oficiais_no_html(url, ctype, conteudo, titulo_alvo=None):
    """Extrai links diretos para o edital/regulamento (PDF ou site oficial) de dentro do HTML de uma vitrine ou notícia."""
    achados = []
    if not conteudo or "html" not in (ctype or "").lower():
        return achados
    try:
        html = conteudo.decode("utf-8", errors="ignore")
    except Exception:
        return achados

    # 1. Procura links <a href="..."> que apontem para PDFs, editais, regulamentos ou domínios institucionais externos
    host_atual = host(url)
    palavras_titulo = {w for w in normalizar(titulo_alvo).split() if len(w) >= 4 and not w.isdigit()}
    padrao_a = re.compile(r'<a\b[^>]*?\bhref=["\']([^"\'#]+)["\'][^>]*>(.*?)</a>', re.I | re.S)
    prioritarios, secundarios = [], []
    for href, rotulo in padrao_a.findall(html):
        alvo = urljoin(url, href.strip())
        h_alvo = host(alvo)
        if not h_alvo or any(h_alvo.endswith(s) for s in ("facebook.com", "instagram.com", "linkedin.com", "youtube.com", "twitter.com", "x.com", "whatsapp.com")):
            continue
        if re.search(r"politica[-_]?de[-_]?privacidade|politica[-_]?privacidade|privacidade|termos[-_]?de[-_]?uso|lgpd|cookies|ouvidoria|login|cadastro", alvo, re.I):
            continue
        rotulo_limpo = normalizar(re.sub(r"<[^>]+>", " ", rotulo))
        alvo_norm = normalizar(alvo)
        eh_pdf = bool(re.search(r"\.pdf(?:\?|$)", alvo, re.I))
        eh_botao_edital = bool(re.search(r"\bedital\b|\bregulamento\b|\bchamada\b|\binscrev|\bacessar\b|\bpagina oficial\b|\bsite oficial\b|\bdocumento\b", rotulo_limpo))
        bate_titulo = bool(palavras_titulo and len(palavras_titulo & set((rotulo_limpo + " " + alvo_norm).split())) >= 2)
        if h_alvo != host_atual and (institucional(alvo) or eh_pdf or eh_botao_edital):
            (prioritarios if (eh_pdf or eh_botao_edital or bate_titulo) else secundarios).append(alvo)
        elif h_alvo == host_atual and (eh_pdf or bate_titulo or re.search(r"\bedital\b|\bregulamento\b", rotulo_limpo)):
            (prioritarios if (eh_pdf or bate_titulo) else secundarios).append(alvo)

    for candidato in prioritarios + secundarios:
        if candidato not in achados and candidato != url:
            achados.append(candidato)
    return achados[:5]


def _resolver(r, con, url, d, total, ctype=None, conteudo=None):
    global _resolucoes
    # 1º Passo (Sem gastar API): segue o link direto do Edital/PDF ou instituição oficial presente no HTML da página
    for candidato in _links_oficiais_no_html(url, ctype, conteudo):
        if host(candidato) and candidato not in _visitadas:
            if processar(r, con, "Edital oficial rastreado na página", candidato, total, resolver=False):
                return True

    # 2º Passo: busca na web (Tavily com fallback automático para DuckDuckGo)
    if _resolucoes >= 35:
        return False
    chave = r.os.getenv("TAVILY_API_KEY")
    if not chave and not hasattr(r, "buscar_ddg"):
        return False
    _resolucoes += 1
    consulta = f'{d.get("titulo", "")[:220]} {d.get("orgao", "")[:120]} edital inscrições site oficial'
    for candidato in r.buscar_aberta(consulta, 5, chave):
        if host(candidato) and candidato not in _visitadas:
            if processar(r, con, "Fonte oficial descoberta", candidato, total, resolver=False):
                return True
    return False


def abertura_explicita(trecho):
    s = normalizar(trecho)
    return bool(re.search(
        r"(?:pre )?inscric(?:oes|ao) (?:estao |esta )?abert|"
        r"inscric(?:oes|ao)(?: [a-z]+){0,2} em fluxo continuo|"
        r"candidaturas (?:estao )?abertas|"
        r"recebendo (?:novas )?(?:propostas|inscricoes|candidaturas)|"
        r"applications (?:are )?open|apply now", s
    )) and not re.search(r"encerrad|em breve|newsletter|pre inscri|pre cadastro|lista de espera", s)


def processar(r, con, nome, url, total, resolver=True):
    if url in _visitadas:
        return False
    _visitadas.add(url)
    con.executescript(SCHEMA)
    try:
        ctype, conteudo = r.baixar(url)
        if conteudo is None:
            return False
        texto = r.para_texto(ctype, conteudo)
        h = hashlib.sha256((VERSAO + texto).encode()).hexdigest()
        visto = con.execute("SELECT hash FROM paginas WHERE url=?", (url,)).fetchone()
        conferido = con.execute(
            "SELECT conferido_em, sem_data_final FROM verificacoes_automaticas WHERE url=? AND versao=? ORDER BY conferido_em DESC LIMIT 1",
            (url, VERSAO),
        ).fetchone()
        if visto and visto["hash"] == h and conferido:
            if not conferido[1] and agora() - datetime.fromisoformat(conferido[0]) < timedelta(hours=22):
                total["ignorado"] += 1
                return True
        if visto and visto["hash"] == h and not conferido:
            pend = con.execute(
                "SELECT motivo, tentado_em FROM pendencias_automaticas WHERE url=?",
                (url,),
            ).fetchone()
            if pend and pend[0] == "Público startup não comprovado":
                try:
                    if agora() - datetime.fromisoformat(pend[1]) < timedelta(days=7):
                        total["ignorado"] += 1
                        return False
                except Exception:
                    pass
        d = r.conferir_resposta(r.extrair(texto, url))
        publico = d.get("publico_startup") is True and _literal(r, d.get("trecho_publico"), texto)
        if d.get("e_edital") is not True or not publico or TITULO_LISTAGEM_RE.search(normalizar(d.get("titulo"))):
            con.execute("INSERT OR REPLACE INTO paginas VALUES(?,?,?)", (url, h, r._agora().isoformat()))
            _pendente(con, url, "Público startup não comprovado", d)
            total["descartado"] = total.get("descartado", 0) + 1
            return False
        if not _responsavel(r, url, d, texto):
            _pendente(con, url, "Aguardando fonte responsável", d)
            if resolver:
                return _resolver(r, con, url, d, total, ctype, conteudo)
            return False
        # Se a página atual for uma listagem genérica ou notícia, verifica se dentro dela há link direto para o PDF ou página específica do edital
        url_gravacao = url
        if "html" in (ctype or "").lower() and not url.lower().endswith(".pdf"):
            titulo_palavras = {w for w in normalizar(d.get("titulo")).split() if len(w) >= 4}
            for link_doc in _links_oficiais_no_html(url, ctype, conteudo, d.get("titulo")):
                if host(link_doc) == host(url):
                    if link_doc.lower().endswith(".pdf"):
                        url_gravacao = link_doc
                        break
                    # Se a URL atual for uma listagem genérica (/chamadas/, /editais/, raiz), prefere o link específico do edital
                    if re.search(r"/(?:chamadas|editais|oportunidades|programas)/?$", url.lower()) or urlparse(url).path.strip("/") == "":
                        url_gravacao = link_doc
                        break
        prazo_original = d.get("prazo_inscricao")
        d, revisar = r.validar(d, texto)
        if d.get("prazo_e_inscricao") is not True:
            d["prazo_inscricao"], revisar = None, True
        sem_data = (
            d.get("sem_data_final") is True and d.get("inscricoes_abertas") is True
            and not prazo_original
            and _literal(r, d.get("trecho_abertura"), texto)
            and abertura_explicita(d.get("trecho_abertura"))
        )
        if sem_data:
            revisar = False
        limite = None
        hora = d.get("prazo_hora")
        if hora is not None:
            if (not isinstance(hora, str) or not re.fullmatch(r"(?:[01][0-9]|2[0-3]):[0-5][0-9]", hora)
                    or hora not in (d.get("trecho_prazo") or "")):
                d["prazo_inscricao"], revisar = None, True
            elif d.get("prazo_inscricao"):
                limite = datetime.fromisoformat(d["prazo_inscricao"] + "T" + hora).replace(tzinfo=FUSO).isoformat()
        res = r.gravar(con, nome, url_gravacao, d, revisar)
        eid = r.chave(d.get("orgao"), d.get("titulo"))
        codigo = d.get("identificador_edital")
        if not _literal(r, codigo, texto):
            codigo = None
        edicao = normalizar(d.get("orgao")) + "|" + normalizar(codigo or d.get("titulo"))
        con.execute(
            "INSERT OR REPLACE INTO verificacoes_automaticas(edital_id,url,versao,conferido_em,trecho_publico,trecho_prazo,trecho_responsavel,limite_iso,chave_edicao,sem_data_final,trecho_abertura) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
            (eid, url_gravacao, VERSAO, agora().isoformat(), d["trecho_publico"],
             d.get("trecho_prazo"), d["trecho_responsavel"], limite, edicao, int(sem_data), d.get("trecho_abertura")),
        )
        con.execute("INSERT OR REPLACE INTO paginas VALUES(?,?,?)", (url, h, r._agora().isoformat()))
        if revisar:
            _pendente(con, url, "Prazo de inscrição não comprovado", d)
        else:
            con.execute("DELETE FROM pendencias_automaticas WHERE url=?", (url,))
            con.commit()
        total[res] += 1
        print(f'  {res}: {d.get("titulo")}' + (" [PENDENTE: não será publicado]" if revisar else " [fonte e prazo conferidos]"))
        return not revisar
    except Exception as e:
        con.rollback()
        ia_err = getattr(r, "IAIndisponivelError", None)
        if ia_err and isinstance(e, ia_err):
            raise
        total["erro"] += 1
        print(f"  erro em {url}: {e}")
        return False


def reconferir(r, con, total):
    con.executescript(SCHEMA)
    hoje = agora().date().isoformat()
    urls = [x[0] for x in con.execute(
        "SELECT DISTINCT e.url FROM editais e LEFT JOIN verificacoes_automaticas v ON v.edital_id=e.id WHERE e.revisar=0 AND (e.prazo>=? OR v.sem_data_final=1)", (hoje,)
    )]
    pendentes = [x[0] for x in con.execute(
        "SELECT url FROM pendencias_automaticas WHERE motivo!='Público startup não comprovado' ORDER BY tentado_em LIMIT 12"
    )]
    for url in dict.fromkeys(urls + pendentes):
        processar(r, con, "Reconferência automática", url, total)


def _duplicado(a, b):
    if a["url"] == b["url"] or a["chave_edicao"] == b["chave_edicao"]:
        return True
    if normalizar(a["orgao"]) != normalizar(b["orgao"]):
        return False
    ta, tb = normalizar(a["titulo"]), normalizar(b["titulo"])
    if re.findall(r"\d+", ta) != re.findall(r"\d+", tb):
        return False
    return SequenceMatcher(None, ta, tb).ratio() >= 0.92


def selecionados(con, versao=VERSAO):
    con.executescript(SCHEMA)
    limite = (agora() - timedelta(hours=48)).isoformat()
    linhas = con.execute(
        "SELECT e.*, v.limite_iso, v.chave_edicao, v.conferido_em, v.sem_data_final, v.trecho_abertura FROM editais e "
        "JOIN verificacoes_automaticas v ON v.edital_id=e.id AND v.url=e.url "
        "WHERE e.revisar=0 AND (e.prazo>=? OR (e.prazo IS NULL AND v.sem_data_final=1)) AND v.versao=? AND v.conferido_em>=? "
        "ORDER BY v.conferido_em DESC, e.atualizado_em DESC",
        (agora().date().isoformat(), versao, limite),
    ).fetchall()
    saida = []
    for e in linhas:
        if e["sem_data_final"] and not abertura_explicita(e["trecho_abertura"]):
            continue
        if e["sem_data_final"] and datetime.fromisoformat(e["conferido_em"]) < agora() - timedelta(hours=24):
            continue
        if e["limite_iso"] and datetime.fromisoformat(e["limite_iso"]) <= agora():
            continue
        if not any(_duplicado(e, outro) for outro in saida):
            saida.append(e)
    return saida
