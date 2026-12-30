/**
 * Endpoint Serverless Vercel: POST /api/revisar-proposta
 * Revisor IA "Modo Parecerista" — Silvana Fanni | Consultoria em Fomento & Inovação
 *
 * Audita uma proposta de fomento (10 campos narrativos + orçamento + dados de TRL/ICT/agência)
 * contra os critérios das agências brasileiras (FINEP, FAPEMIG, FAPESP, EMBRAPII, BNDES, CPSI)
 * e retorna: nota simulada por critério, bloqueadores (12 erros que desclassificam),
 * riscos de perda de nota, melhorias prioritárias e sugestão de reescrita técnica.
 */

const GEMINI_MODELS = [
  process.env.GEMINI_MODEL || "gemini-2.5-flash",
  "gemini-2.5-flash-lite",
  "gemini-2.0-flash",
];
const GROQ_MODELS = ["llama-3.3-70b-versatile", "llama-3.1-8b-instant"];
const OPENROUTER_MODELS = [
  "openrouter/free",
  "google/gemma-4-26b-a4b-it:free",
  "nvidia/nemotron-3.5-lightning:free",
];

function norm(s) {
  return String(s || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

function round1(n) {
  return Math.round(Number(n || 0) * 10) / 10;
}

function clamp(n, min, max) {
  return Math.max(min, Math.min(max, n));
}

const SUBVENCAO_AGENCIAS = [
  "finep",
  "fapemig_empresarial",
  "fapemig_triplice",
  "fapesp_pipe",
  "fap_estadual",
  "embrapii",
  "fomento_geral",
];

const NOMES_AGENCIA = {
  finep: "FINEP — Subvenção Econômica (Mais Inovação, Tecnova, Centelha)",
  fapemig_empresarial: "FAPEMIG — Compete Minas / Empresarial (sem universidade)",
  fapemig_triplice: "FAPEMIG — Compete Minas / Tríplice Hélice (com universidade/ICT)",
  fapesp_pipe: "FAPESP — PIPE / PITE (São Paulo)",
  fap_estadual: "FAP Estadual (FAPDF, FAPERJ, FAPES, FAPERGS, FAPESC, etc.)",
  embrapii: "EMBRAPII — Projeto em parceria com Unidade EMBRAPII",
  fomento_geral: "Sebrae / Senai / CNPq / Ministérios (Subvenção e Editais Públicos)",
  bndes_credito: "BNDES / Finep Inovacred / BDMG / BNB (Crédito Reembolsável)",
  inovacao_aberta: "Inovação Aberta Corporativa / Corporate Venture Capital (CVC)",
  aceleracao_incubacao: "Aceleração, Incubação e Parques Tecnológicos",
  cpsi: "Setor Público / Govtech / CPSI (Contrato Público para Solução Inovadora)",
  premio_competicao: "Prêmios, Competições e Chamadas Internacionais de Startups",
};

function auditoriaDeterministica(payload) {
  const agencia = payload.agencia || "finep";
  const ehSubvencao = SUBVENCAO_AGENCIAS.includes(agencia);
  const campos = payload.campos || {};
  const orcamento = Array.isArray(payload.orcamento) ? payload.orcamento : [];
  const meta = payload.meta || {};

  const bloqueadores = [];
  const riscos = [];
  const melhorias = [];

  const resumo = (campos.resumo || "").trim();
  const historico = (campos.historico || "").trim();
  const objetivos = (campos.objetivos || "").trim();
  const problema = (campos.problema || "").trim();
  const solucao = (campos.solucao || "").trim();
  const metodologia = (campos.metodologia || "").trim();
  const riscosTxt = (campos.riscos || "").trim();
  const trlTxt = (campos.trl || "").trim();
  const financeiro = (campos.financeiro || "").trim();
  const impactos = (campos.impactos || "").trim();
  const textoTudo = norm(Object.values(campos).join(" "));

  // 1. Checagem de TRL gate (Erro 02: TRL inflado / incompatível)
  const trlIni = Number(meta.trl_inicial || 0);
  const trlFim = Number(meta.trl_final || 0);
  if (agencia === "finep" && trlIni > 0 && trlIni < 3) {
    bloqueadores.push(
      `[Gate de TRL — FINEP] TRL inicial declarado (${trlIni}) é inferior ao mínimo exigido pela FINEP (TRL 3 com prova de conceito experimental). Considere FAP estadual, PIPE Fase 1 ou EMBRAPII antes da FINEP.`
    );
  }
  if (trlIni > 0 && trlFim > 0 && trlFim - trlIni > 4) {
    riscos.push(
      `Salto de maturidade muito agressivo (TRL ${trlIni} → TRL ${trlFim}). Pareceristas costumam questionar saltos acima de 3 degraus sem entregas intermediárias muito bem comprovadas.`
    );
  }
  if (trlIni > 0 && trlTxt && !new RegExp(`trl\\s*${trlIni}\\b`, "i").test(trlTxt)) {
    bloqueadores.push(
      `[Incoerência entre abas] O TRL inicial configurado (${trlIni}) não está citado explicitamente no campo de Maturidade Tecnológica.`
    );
  }

  // 2. Checagem de Risco Tecnológico (Erro 04 — obrigatório em subvenção de P&D)
  if (ehSubvencao) {
    if (riscosTxt.length < 150) {
      bloqueadores.push(
        "[Projeto sem risco tecnológico] O campo de Riscos está vazio ou raso. Em editais de subvenção (Decreto 9.283/2018), ausência de incerteza tecnológica descaracteriza P&D e pode eliminar a proposta."
      );
    } else if (!/mitiga|probabilidade|impacto/i.test(riscosTxt)) {
      riscos.push(
        "Estruture os riscos no formato codificado (R1, R2...) com Probabilidade, Impacto e 2 a 3 ações concretas de prevenção."
      );
    }
  } else if (riscosTxt.length < 80) {
    riscos.push(
      "Descreva os principais riscos técnicos, regulatórios ou de mercado e como a equipe pretende contorná-los."
    );
  }

  // 3. Checagem de ICT (Erro 05: ICT só no texto)
  const temIct = Boolean(meta.tem_ict) || agencia === "fapemig_triplice" || agencia === "embrapii";
  const ictNaMetodologia = /\bict\b|universidade|laborat[oó]rio|unidade embrapii|instituto/i.test(metodologia);
  const ictNoOrcamento = orcamento.some((it) => it.rubrica === "servicos_ict" && Number(it.valor) > 0);
  if (temIct) {
    if (!ictNaMetodologia) {
      bloqueadores.push(
        "[ICT só no texto] Há parceria com ICT marcada, mas não foram identificadas atividades/entregas da ICT no campo de Metodologia e Cronograma."
      );
    }
    if (!ictNoOrcamento) {
      bloqueadores.push(
        "[ICT ausente do orçamento] Parceria com ICT precisa constar no orçamento (na FINEP, sob Serviços de Consultoria/ICT) vinculada às etapas do cronograma."
      );
    }
  }

  // 4. Checagem de Rubricas Vedadas e Termos Proibidos (Erro 07)
  if (agencia === "finep") {
    if (/bolsista|bolsas?\b/i.test(textoTudo)) {
      bloqueadores.push(
        '[Rubrica/termo vedado na FINEP] Detectada menção a "bolsa/bolsistas" no texto. Em subvenção FINEP, bolsas, pró-labore e PLR são vedados (resíduo de modelos FAPEMIG/FAPESP).'
      );
    }
    orcamento.forEach((it) => {
      if (it.rubrica === "bolsas" || it.rubrica === "pro_labore") {
        bloqueadores.push(
          `[Rubrica vedada na FINEP] Item "${it.descricao || it.rubrica}" (R$ ${Number(it.valor || 0).toLocaleString("pt-BR")}) usa rubrica vedada em subvenção FINEP.`
        );
      }
      if (it.rubrica === "equipamentos" && Number(it.valor || 0) >= 100000) {
        melhorias.push(
          `Equipamento "${it.descricao || "P&D"}" acima de R$ 100 mil exige justificativa técnica dedicada e cotação formal na FINEP.`
        );
      }
    });
  }
  const vedadasSubvencao = ["obras_civis", "veiculos_mobiliario", "overhead", "marketing_geral"];
  if (ehSubvencao) {
    orcamento.forEach((it) => {
      if (vedadasSubvencao.includes(it.rubrica) && Number(it.valor || 0) > 0) {
        bloqueadores.push(
          `[Rubrica proibida em subvenção] Item "${it.descricao || it.rubrica}" utiliza tipo de gasto normalmente proibido em recursos públicos não reembolsáveis.`
        );
      }
    });
  }

  // 5. Checagem de Orçamento e Contrapartida (Erro 06)
  const totalFomento = orcamento
    .filter((i) => i.fonte === "fomento")
    .reduce((s, i) => s + Number(i.valor || 0), 0);
  const totalContraFin = orcamento
    .filter((i) => i.fonte === "contrapartida_fin")
    .reduce((s, i) => s + Number(i.valor || 0), 0);
  const totalContraEco = orcamento
    .filter((i) => i.fonte === "contrapartida_eco")
    .reduce((s, i) => s + Number(i.valor || 0), 0);
  const totalGeral = totalFomento + totalContraFin + totalContraEco;
  const pctContra = totalGeral > 0 ? ((totalContraFin + totalContraEco) / totalGeral) * 100 : 0;

  if (totalGeral === 0) {
    riscos.push("Orçamento ainda não preenchido na aba de Orçamento & Contrapartida — avaliadores leem os números antes da narrativa.");
  } else {
    if (agencia === "embrapii" && totalContraFin <= 0) {
      bloqueadores.push("[EMBRAPII] O modelo EMBRAPII exige parcela de contrapartida financeira (dinheiro novo) da empresa.");
    }
    if (ehSubvencao && pctContra < 5) {
      riscos.push(
        `Contrapartida total está em ${pctContra.toFixed(1)}%. Em geral, micro e pequenas empresas precisam de 5% a 10% (e médias/grandes até 50%). Confirme o mínimo do edital.`
      );
    }
    const semEtapa = orcamento.filter((i) => !String(i.etapa || "").trim()).length;
    if (semEtapa > 0) {
      riscos.push(`${semEtapa} item(ns) do orçamento não estão vinculados a uma etapa do cronograma.`);
    }
  }

  // 6. Checagem de Escrita Técnica (Erros 08 e 09)
  if (resumo) {
    if (/(^|\n)\s*[-•*]\s+/.test(resumo)) {
      riscos.push("Resumo Executivo contém lista em tópicos — em formulários de fomento, o resumo deve ser sempre texto corrido.");
    }
    if (resumo.length > 2200) {
      riscos.push(`Resumo Executivo tem ${resumo.length} caracteres (típico: 800 a 2.200). Pode ser truncado no sistema.`);
    } else if (resumo.length < 400) {
      riscos.push(`Resumo Executivo está curto (${resumo.length} caracteres). Recomenda-se entre 800 e 2.200 caracteres com problema, tecnologia nomeada e benefício quantificado.`);
    }
  } else {
    bloqueadores.push("[Campo obrigatório] Resumo Executivo ainda não foi redigido.");
  }

  if (/!/.test(textoTudo)) {
    melhorias.push("Remova pontos de exclamação (!) da proposta — o texto de fomento deve ser técnico, formal e baseado em evidências.");
  }
  if (/\b(nossa empresa|nosso projeto|nos desenvolvemos|acreditamos que|eu proponho)\b/i.test(textoTudo)) {
    melhorias.push('Evite 1ª pessoa ("nossa empresa", "acreditamos"). Reescreva em 3ª pessoa ("A empresa propõe", "O projeto prevê").');
  }
  if (/\b(revolucionar|revolucionario|unico no mundo|incrivel|mercado enorme)\b/i.test(textoTudo)) {
    riscos.push('Detectados adjetivos subjetivos sem métrica ("revolucionar", "enorme", "incrível"). Substitua por dados quantitativos e fontes.');
  }
  if (problema && !/\d/.test(problema)) {
    riscos.push("[Afirmação sem dado] O campo Problema e Mercado não apresenta nenhum dado numérico/quantitativo com fonte.");
  }
  if (agencia === "finep" && (!(campos.externalidades || "").trim() || !(campos.internacionalizacao || "").trim())) {
    riscos.push("Na FINEP (FAP itens 7.5 e 7.6), Efeitos sobre Terceiros e Internacionalização valem pontos importantes e estão vazios.");
  }

  // 7. Pontuação simulada por critério (soma 100)
  const pontuarCampo = (txt, minIdeal, maxPts, penal = 0) => {
    if (!txt) return round1(maxPts * 0.15);
    const ratio = clamp(txt.length / minIdeal, 0.25, 1.0);
    const bonusDados = /\d/.test(txt) ? 0.12 : 0;
    return round1(clamp(maxPts * (0.35 + ratio * 0.5 + bonusDados) - penal, maxPts * 0.1, maxPts * 0.94));
  };

  const penFinepTrl = agencia === "finep" && trlIni > 0 && trlIni < 3 ? 6 : 0;
  const penRisco = riscosTxt.length < 150 ? 4 : 0;
  const penIct = temIct && (!ictNaMetodologia || !ictNoOrcamento) ? 4 : 0;

  const criterios = [
    {
      nome: "1. Mérito Tecnológico e Inovação",
      maximo: 20,
      nota: pontuarCampo(solucao + " " + trlTxt + " " + riscosTxt, 1800, 20, penFinepTrl + penRisco),
    },
    {
      nome: "2. Relevância, Problema e Mercado",
      maximo: 20,
      nota: pontuarCampo(problema + " " + resumo, 1200, 20, problema && !/\d/.test(problema) ? 3 : 0),
    },
    {
      nome: "3. Equipe, ICT e Metodologia",
      maximo: 20,
      nota: pontuarCampo(metodologia + " " + objetivos, 1400, 20, penIct),
    },
    {
      nome: "4. Cronograma, Orçamento e Contrapartida",
      maximo: 10,
      nota: totalGeral > 0 ? round1(clamp(7.8 - bloqueadores.length * 1.1, 2.0, 9.2)) : 2.5,
    },
    {
      nome: "5. Resultados Esperados e Impactos",
      maximo: 20,
      nota: pontuarCampo(impactos + " " + financeiro, 1200, 20, 0),
    },
    {
      nome: "6. Histórico da Executora e Coerência Formal",
      maximo: 10,
      nota: pontuarCampo(historico, 900, 10, bloqueadores.length >= 3 ? 2.5 : 0),
    },
  ];

  const notaTotal = round1(criterios.reduce((s, c) => s + c.nota, 0));

  if (!melhorias.length) {
    melhorias.push("Confronte cada critério do barema oficial do edital e garanta um parágrafo usando exatamente o vocabulário da chamada.");
    melhorias.push("Finalize a submissão com pelo menos 48 horas de antecedência para evitar instabilidade nos sistemas das agências.");
  }

  return {
    fonte_analise: "auditoria_tecnica",
    nota_total: notaTotal,
    status_prontidao:
      bloqueadores.length > 0
        ? "BLOQUEADORES IDENTIFICADOS — CORRIGIR ANTES DE SUBMETER"
        : notaTotal >= 75
        ? "PROPOSTA COMPETITIVA — PRONTA PARA REVISÃO FINAL"
        : "EM ESTRUTURAÇÃO — APROFUNDAR CAMPOS TÉCNICOS",
    criterios,
    bloqueadores,
    riscos,
    melhorias,
    reescrita_exemplo:
      resumo.length >= 40
        ? "Dica de estilo para o Resumo: inicie identificando a executora e sua credibilidade, apresente o problema com 2 indicadores quantitativos e fonte, nomeie explicitamente a tecnologia/arquitetura da solução, quantifique os ganhos esperados na planta/piloto e conecte ao objetivo da chamada — sempre em 3ª pessoa e texto corrido."
        : "Preencha primeiro o Resumo Executivo e a Descrição da Solução para receber uma sugestão de reescrita técnica personalizada.",
  };
}

function montarPromptRevisor(payload, auditBase) {
  const nomeModelo = NOMES_AGENCIA[payload.agencia] || payload.agencia || "Fomento e Inovação";
  return `Você é um avaliador sênior de editais, programas de fomento, crédito, aceleração, incubação, inovação aberta corporativa (CVC) e govtech no Brasil, atuando na consultoria "Silvana Fanni | Consultoria em Fomento & Inovação".
O modelo de chamada escolhido pelo proponente é: **${nomeModelo}**.
Adapte TODO o rigor e os critérios da sua avaliação especificamente às regras desse tipo de chamada (por exemplo: em subvenção pública FINEP/FAPs cobre risco tecnológico, TRL e rubricas permitidas; em Inovação Aberta Corporativa/CVC priorize aderência ao desafio da corporação, tração, proposta de piloto e escala; em Aceleração/Incubação priorize problema, mercado, modelo de negócio e equipe; em Crédito/BNDES priorize viabilidade econômico-financeira; em Govtech/CPSI priorize impacto no serviço público e viabilidade de teste).
Escreva em português claro e direto (sem jargões desnecessários).

Faça uma REVISÃO rigorosa da proposta abaixo, classificando os achados em 3 níveis:
1) "bloqueadores": erros graves ou formais que podem ELIMINAR a proposta segundo as regras desse tipo de chamada.
2) "riscos": fragilidades que fazem PERDER PONTOS na avaliação (ex.: afirmações sem dados/fontes, falta de comparação com concorrentes, promessas genéricas, orçamento desconectado das etapas).
3) "melhorias": ações concretas para ELEVAR A NOTA acima de 80/100.

Também forneça "reescrita_exemplo": escolha o trecho mais fraco da proposta (preferencialmente o Resumo ou a Descrição da Solução) e reescreva um parágrafo exemplar em 3ª pessoa, tom técnico-persuasivo, sem exclamações, com estrutura lógica e placeholders [X%] caso falte algum dado numérico do cliente.

Responda APENAS com JSON válido no formato exato:
{
  "nota_total": 0.0,
  "status_prontidao": "BLOQUEADORES IDENTIFICADOS — CORRIGIR ANTES DE SUBMETER" | "EM ESTRUTURAÇÃO — APROFUNDAR CAMPOS TÉCNICOS" | "PROPOSTA COMPETITIVA — PRONTA PARA REVISÃO FINAL",
  "criterios": [
    {"nome": "1. Mérito Tecnológico e Inovação", "maximo": 20, "nota": 0.0},
    {"nome": "2. Relevância, Problema e Mercado", "maximo": 20, "nota": 0.0},
    {"nome": "3. Equipe, ICT e Metodologia", "maximo": 20, "nota": 0.0},
    {"nome": "4. Cronograma, Orçamento e Contrapartida", "maximo": 10, "nota": 0.0},
    {"nome": "5. Resultados Esperados e Impactos", "maximo": 20, "nota": 0.0},
    {"nome": "6. Histórico da Executora e Coerência Formal", "maximo": 10, "nota": 0.0}
  ],
  "bloqueadores": ["..."],
  "riscos": ["..."],
  "melhorias": ["..."],
  "reescrita_exemplo": "..."
}

ACHADOS FORMAIS JÁ DETECTADOS AUTOMATICAMENTE (incorpore os relevantes):
${JSON.stringify({ bloqueadores: auditBase.bloqueadores, riscos: auditBase.riscos }, null, 2)}

DADOS COMPLETOS DA PROPOSTA:
${JSON.stringify(payload, null, 2).slice(0, 22000)}`;
}

async function chamarGemini(prompt, chave) {
  for (const modelo of GEMINI_MODELS) {
    try {
      const r = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${modelo}:generateContent`,
        {
          method: "POST",
          headers: { "x-goog-api-key": chave, "Content-Type": "application/json" },
          body: JSON.stringify({
            contents: [{ role: "user", parts: [{ text: prompt }] }],
            generationConfig: { temperature: 0.2, responseMimeType: "application/json" },
          }),
        }
      );
      if (!r.ok) continue;
      const data = await r.json();
      const txt = (data?.candidates?.[0]?.content?.parts || []).map((p) => p.text || "").join("");
      const limpo = txt.replace(/^```(?:json)?|```$/gm, "").trim();
      return JSON.parse(limpo);
    } catch {
      continue;
    }
  }
  return null;
}

async function chamarUmModeloOpenAI(endpoint, modelo, prompt, chave, extraHeaders, useJsonFormat, timeoutMs, errosLog) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const body = {
      model: modelo,
      temperature: 0.2,
      max_tokens: 2400,
      messages: [{ role: "user", content: prompt }],
    };
    if (useJsonFormat) body.response_format = { type: "json_object" };
    if (endpoint.includes("openrouter.ai")) body.reasoning = { enabled: false };
    const r = await fetch(endpoint, {
      method: "POST",
      headers: Object.assign(
        { Authorization: `Bearer ${chave}`, "Content-Type": "application/json" },
        extraHeaders || {}
      ),
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
    if (!r.ok) {
      if (errosLog) errosLog.push(`${modelo}:HTTP_${r.status}`);
      throw new Error(`HTTP_${r.status}`);
    }
    const data = await r.json();
    const msg = data?.choices?.[0]?.message || {};
    const txt = msg.content || msg.reasoning || "";
    const limpo = txt.replace(/^```(?:json)?|```$/gm, "").trim();
    const m = limpo.match(/\{[\s\S]*\}/);
    if (!m) {
      if (errosLog) errosLog.push(`${modelo}:NO_JSON`);
      throw new Error("NO_JSON");
    }
    return JSON.parse(m[0]);
  } catch (e) {
    if (errosLog && e && e.name === "AbortError") errosLog.push(`${modelo}:TIMEOUT`);
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

async function chamarOpenAICompat(endpoint, modelos, prompt, chave, extraHeaders, useJsonFormat, errosLog) {
  try {
    return await Promise.any(
      modelos.map((modelo) =>
        chamarUmModeloOpenAI(endpoint, modelo, prompt, chave, extraHeaders, useJsonFormat, 24000, errosLog)
      )
    );
  } catch {
    return null;
  }
}

async function chamarGroq(prompt, chave, errosLog) {
  return chamarOpenAICompat(
    "https://api.groq.com/openai/v1/chat/completions",
    GROQ_MODELS,
    prompt,
    chave,
    null,
    true,
    errosLog
  );
}

async function chamarOpenRouter(prompt, chave, errosLog) {
  return chamarOpenAICompat(
    "https://openrouter.ai/api/v1/chat/completions",
    OPENROUTER_MODELS,
    prompt,
    chave,
    { "HTTP-Referer": "https://radareditaisstartups-docs.vercel.app", "X-Title": "Radar Editais" },
    false,
    errosLog
  );
}

async function chamarAnthropic(prompt, chave) {
  try {
    const r = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "x-api-key": chave,
        "anthropic-version": "2023-06-01",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: process.env.RADAR_MODEL || "claude-haiku-4-5-20251001",
        max_tokens: 1800,
        messages: [{ role: "user", content: prompt }],
      }),
    });
    if (!r.ok) return null;
    const data = await r.json();
    const txt = (data?.content || []).filter((b) => b.type === "text").map((b) => b.text).join("");
    const m = txt.match(/\{[\s\S]*\}/);
    return m ? JSON.parse(m[0]) : null;
  } catch {
    return null;
  }
}

function normalizarAuditoriaIA(raw, auditBase) {
  if (!raw || !Array.isArray(raw.criterios) || raw.criterios.length < 4) {
    throw new Error("Resposta IA inválida");
  }
  const criterios = raw.criterios.slice(0, 6).map((c) => {
    const max = Number(c.maximo) || 20;
    return {
      nome: String(c.nome || "Critério"),
      maximo: max,
      nota: round1(clamp(Number(c.nota) || 0, 0, max)),
    };
  });
  const notaTotal = round1(criterios.reduce((s, c) => s + c.nota, 0));
  return {
    fonte_analise: "ia_parecerista",
    nota_total: notaTotal,
    status_prontidao: String(raw.status_prontidao || auditBase.status_prontidao),
    criterios,
    bloqueadores: Array.isArray(raw.bloqueadores) ? raw.bloqueadores.map(String) : auditBase.bloqueadores,
    riscos: Array.isArray(raw.riscos) ? raw.riscos.map(String) : auditBase.riscos,
    melhorias: Array.isArray(raw.melhorias) ? raw.melhorias.map(String) : auditBase.melhorias,
    reescrita_exemplo: String(raw.reescrita_exemplo || auditBase.reescrita_exemplo),
  };
}

module.exports = async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  if (req.method === "OPTIONS") return res.status(200).end();
  if (req.method !== "POST") return res.status(405).json({ erro: "Use POST." });

  try {
    const body = typeof req.body === "string" ? JSON.parse(req.body) : req.body || {};
    const auditBase = auditoriaDeterministica(body);
    const prompt = montarPromptRevisor(body, auditBase);

    let revisao = null;
    const iaDebug = [];
    const tentar = async (nome, fn, chave) => {
      if (revisao || !chave) return;
      const bruto = await fn(prompt, chave, iaDebug);
      if (bruto) {
        try {
          revisao = normalizarAuditoriaIA(bruto, auditBase);
          iaDebug.push(`${nome}:OK`);
        } catch (e) {
          iaDebug.push(`${nome}:NORM_ERR:${String(e.message || e).slice(0, 60)}`);
          revisao = null;
        }
      }
    };
    await tentar("groq", chamarGroq, process.env.GROQ_API_KEY);
    await tentar("openrouter", chamarOpenRouter, process.env.OPENROUTER_API_KEY);
    await tentar("gemini", chamarGemini, process.env.GEMINI_API_KEY);
    await tentar("anthropic", chamarAnthropic, process.env.ANTHROPIC_API_KEY);
    if (!revisao) revisao = auditBase;

    return res.status(200).json({ ok: true, revisado_em: new Date().toISOString(), revisao });
  } catch (err) {
    return res.status(500).json({ ok: false, erro: "Falha ao revisar proposta.", detalhe: String(err) });
  }
};
