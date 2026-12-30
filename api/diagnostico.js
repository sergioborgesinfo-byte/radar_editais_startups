/**
 * Endpoint Serverless Vercel: POST /api/diagnostico
 * Motor de Diagnóstico Preliminar de Aderência e Potencial ("Modo Parecerista")
 * Silvana Fanni | Consultoria em Fomento & Inovação
 *
 * - Usa GEMINI_API_KEY (ou ANTHROPIC_API_KEY como fallback) das variáveis de ambiente do Vercel.
 * - Tenta ler o conteúdo da página oficial do edital (timeout curto) para enriquecer a avaliação.
 * - Possui motor técnico determinístico de backup caso a IA esteja sem cota (HTTP 429) ou não configurada.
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
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function round1(n) {
  return Math.round(Number(n || 0) * 10) / 10;
}

function clamp(n, min, max) {
  return Math.max(min, Math.min(max, n));
}

async function lerTrechoEdital(url) {
  if (!url || !/^https?:\/\//i.test(url) || /\.pdf(?:\?|$)/i.test(url)) {
    return "";
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 4500);
  try {
    const r = await fetch(url, {
      headers: { "User-Agent": "Mozilla/5.0 (compatible; RadarConsultoriaBot/1.0)" },
      signal: ctrl.signal,
    });
    if (!r.ok) return "";
    const ctype = (r.headers.get("content-type") || "").toLowerCase();
    if (!ctype.includes("text/html") && !ctype.includes("text/plain")) return "";
    const html = await r.text();
    const limpo = html
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    return limpo.slice(0, 6000);
  } catch {
    return "";
  } finally {
    clearTimeout(timer);
  }
}

function calcularTrilhaFomento(projeto) {
  const trl = projeto.trl || "trl_1_2";
  const regime = projeto.regime || "";
  const uf = projeto.uf || "";
  let trilha = "";
  if (trl === "trl_1_2" || trl === "sem_projeto") {
    trilha =
      "Porta de entrada recomendada (TRL 1 a 2): subvenções estaduais (FAPs como FAPEMIG/FAPESP PIPE Fase 1), programas de pré-incubação/incubação, Sebraetec ou projetos cooperados com Unidades EMBRAPII para construir a prova de conceito antes de disputar chamadas federais da FINEP (que exigem TRL mínimo 3).";
  } else if (trl === "trl_3_4") {
    trilha =
      "Porta de entrada recomendada (TRL 3 a 4): com prova de conceito experimental já iniciada, o projeto abre acesso a chamadas temáticas de subvenção federal (FINEP Mais Inovação), FAPESP PIPE Fase 2, FAPEMIG Compete Minas (especialmente em parceria com ICT, que dobra o teto) e cooperação EMBRAPII.";
  } else if (trl === "trl_5_6") {
    trilha =
      "Porta de entrada recomendada (TRL 5 a 6): excelente faixa para subvenção econômica de maior porte (FINEP Mais Inovação, chamadas estaduais de inserção/validação), contratos de inovação aberta corporativa e CPSI (Contratação Pública para Solução Inovadora).";
  } else {
    trilha =
      "Porta de entrada recomendada (TRL 7 a 9): com solução validada ou já no mercado, combine inovação aberta/CPSI com linhas de crédito subsidiado para escala e industrialização (BNDES Mais Inovação, FINEP Inovacred, BDMG/BNB/Desenvolve SP).";
  }
  if (regime === "lucro_real") {
    trilha +=
      " Atenção estratégica: como a empresa opera no Lucro Real, vale estruturar imediatamente a documentação contemporânea de P&D para usufruir do incentivo fiscal da Lei do Bem (Lei 11.196/2005).";
  }
  if (uf === "MG") {
    trilha += " Por estar sediada em MG, acompanhe prioritariamente FAPEMIG (Compete Minas / HubMG) e BDMG.";
  } else if (uf === "SP") {
    trilha += " Por estar sediada em SP, o FAPESP PIPE (fluxo contínuo) é uma das rotas mais fortes do país.";
  }
  return trilha;
}

function diagnosticoDeterministico(projeto, edital) {
  const txtEdital = norm(`${edital.t} ${edital.o} ${edital.desc} ${edital.requisitos} ${(edital.setores || []).join(" ")}`);
  const txtProj = norm(`${projeto.nome_projeto || ""} ${projeto.descricao || ""} ${projeto.setor || ""}`);
  const palavrasProj = new Set(txtProj.split(" ").filter((w) => w.length >= 4));
  const palavrasEdital = new Set(txtEdital.split(" ").filter((w) => w.length >= 4));
  let inter = 0;
  palavrasProj.forEach((w) => {
    if (palavrasEdital.has(w)) inter++;
  });
  const sobreposicao = palavrasProj.size ? inter / Math.min(palavrasProj.size, 18) : 0.2;

  const ufsEdital = Array.isArray(edital.ufs) && edital.ufs.length ? edital.ufs : ["NACIONAL"];
  const ufOk = ufsEdital.includes("NACIONAL") || !projeto.uf || ufsEdital.includes(projeto.uf);
  const temCnpj = projeto.cnpj && projeto.cnpj !== "nao";
  const exigeCnpj = Boolean(edital.exige_cnpj);
  const ehFinep = /finep/.test(txtEdital);
  const exigeIct = /\bict\b|universidade|pesquisadores|triplice helice|nit\b/.test(txtEdital);
  const exigeContrapartida = /contrapartida|cofinanciamento/.test(txtEdital);
  const trl = projeto.trl || "trl_3_4";
  const trlBaixo = trl === "trl_1_2" || trl === "sem_projeto";
  const setorBate =
    (edital.setores || []).includes(projeto.setor) || (edital.setores || []).includes("geral");

  const descLen = (projeto.descricao || "").trim().length;
  const fatorDesc = descLen >= 160 ? 1.0 : descLen >= 70 ? 0.75 : 0.5;

  // 1. Mérito (20)
  let meritoAtual = 8.5 + Math.min(6.5, sobreposicao * 14) * fatorDesc;
  if (projeto.pi) meritoAtual += 1.5;
  if (trlBaixo && ehFinep) meritoAtual -= 3.5;
  meritoAtual = round1(clamp(meritoAtual, 4.0, 17.5));
  const meritoPot = round1(clamp(meritoAtual + (trlBaixo && ehFinep ? 4.5 : 5.0), meritoAtual + 1.5, 19.0));

  // 2. Relevância e aderência (20)
  let relAtual = (setorBate ? 10.5 : 6.5) + Math.min(5.5, sobreposicao * 12);
  if (!ufOk) relAtual -= 4.0;
  relAtual = round1(clamp(relAtual, 4.0, 17.5));
  const relPot = round1(clamp(relAtual + (setorBate ? 5.0 : 4.0), relAtual + 1.5, 18.5));

  // 3. Equipe e capacidade (20)
  let eqAtual = 8.0;
  if (projeto.titulacao === "mestre_doutor") eqAtual += 4.5;
  else if (projeto.titulacao === "pos") eqAtual += 2.0;
  if (projeto.tech) eqAtual += 2.5;
  if (projeto.dedicacao === "2_mais") eqAtual += 2.0;
  if (projeto.ict) eqAtual += 2.0;
  else if (exigeIct) eqAtual -= 2.5;
  eqAtual = round1(clamp(eqAtual, 4.5, 18.0));
  const eqPot = round1(clamp(eqAtual + (projeto.ict ? 3.0 : 5.5), eqAtual + 1.0, 19.0));

  // 4. Cronograma e orçamento (10)
  let orcAtual = 4.5 + (projeto.contrapartida ? 1.5 : 0) + (descLen >= 120 ? 1.0 : 0);
  if (exigeContrapartida && !projeto.contrapartida) orcAtual -= 1.5;
  orcAtual = round1(clamp(orcAtual, 2.5, 8.0));
  const orcPot = round1(clamp(orcAtual + 2.8, orcAtual + 0.8, 9.5));

  // 5. Resultados esperados e impactos (20)
  let resAtual = 8.0 + (setorBate ? 2.5 : 0.5) + Math.min(4.0, sobreposicao * 10);
  resAtual = round1(clamp(resAtual, 5.0, 16.5));
  const resPot = round1(clamp(resAtual + 5.5, resAtual + 1.5, 18.5));

  // 6. Histórico e elegibilidade da proponente (10)
  let histAtual = temCnpj ? 5.5 : 2.5;
  if (projeto.tempo_cnpj === "2_a_5" || projeto.tempo_cnpj === "5_a_10") histAtual += 2.0;
  else if (projeto.tempo_cnpj === "ate_2") histAtual += 0.5;
  if (exigeCnpj && !temCnpj) histAtual = 1.5;
  if (!ufOk) histAtual = Math.min(histAtual, 2.0);
  histAtual = round1(clamp(histAtual, 1.5, 8.5));
  const histPot = round1(
    clamp(histAtual + (exigeCnpj && !temCnpj ? 1.5 : !ufOk ? 1.0 : 2.2), histAtual + 0.5, 9.5)
  );

  const criterios = [
    { nome: "1. Mérito Tecnológico e Inovação", maximo: 20, atual: meritoAtual, com_melhorias: meritoPot },
    { nome: "2. Relevância e Aderência ao Edital", maximo: 20, atual: relAtual, com_melhorias: relPot },
    { nome: "3. Equipe e Capacidade Técnica", maximo: 20, atual: eqAtual, com_melhorias: eqPot },
    { nome: "4. Cronograma e Orçamento", maximo: 10, atual: orcAtual, com_melhorias: orcPot },
    { nome: "5. Resultados Esperados e Impactos", maximo: 20, atual: resAtual, com_melhorias: resPot },
    { nome: "6. Histórico e Elegibilidade da Proponente", maximo: 10, atual: histAtual, com_melhorias: histPot },
  ].map((c) => ({ ...c, variacao: round1(c.com_melhorias - c.atual) }));

  const totalAtual = round1(criterios.reduce((s, c) => s + c.atual, 0));
  const totalPotencial = round1(criterios.reduce((s, c) => s + c.com_melhorias, 0));
  const ganho = round1(totalPotencial - totalAtual);

  const bloqueadores = [];
  if (!ufOk) {
    bloqueadores.push(`Restrição geográfica: o edital é voltado para ${ufsEdital.join(", ")} e a sede informada é ${projeto.uf}.`);
  }
  if (exigeCnpj && !temCnpj) {
    bloqueadores.push("Exigência jurídica: esta chamada exige CNPJ ativo; será necessário constituir empresa ou atuar via parceiro elegível.");
  }
  if (trlBaixo && ehFinep) {
    bloqueadores.push("Gate de TRL (Fronteira TRL 2 → TRL 3): chamadas de subvenção da FINEP exigem comprovação experimental (TRL mínimo 3).");
  }
  if (exigeIct && !projeto.ict) {
    bloqueadores.push("Parceria com ICT: a chamada valoriza ou exige ICT parceira no cronograma físico-financeiro com entregas verificáveis.");
  }
  if (exigeContrapartida && !projeto.contrapartida) {
    bloqueadores.push("Contrapartida financeira/econômica: verifique o percentual mínimo exigido para o porte da empresa antes de elaborar o orçamento.");
  }
  if (!bloqueadores.length) {
    bloqueadores.push("Estruturar matriz de riscos tecnológicos (probabilidade, impacto e mitigação) e evidências documentais de TRL.");
    bloqueadores.push("Garantir coerência absoluta entre narrativa, cronograma, atividades de parceiros e rubricas permitidas pela agência.");
  }

  let statusAderencia = "Aderência parcial";
  let veredito = "SUBMISSÃO CONDICIONADA";
  if (!ufOk || (exigeCnpj && !temCnpj) || totalPotencial < 68) {
    statusAderencia = "Baixa aderência";
    veredito = "NÃO RECOMENDADO NESTA CONFIGURAÇÃO";
  } else if (totalPotencial >= 78 && bloqueadores.length <= 2) {
    statusAderencia = "Alta aderência";
    veredito = "RECOMENDADO SUBMETER COM ESTRUTURAÇÃO";
  }

  const sintese =
    `O projeto "${projeto.nome_projeto || projeto.empresa || "Proposta analisada"}" apresenta ${statusAderencia.toLowerCase()} frente à chamada "${edital.t}" (${edital.o}). ` +
    (setorBate
      ? "Há convergência temática com o escopo do edital, mas a pontuação atual de "
      : "O enquadramento temático exige refinamento técnico no recorte do escopo, refletido na pontuação atual de ") +
    `${totalAtual}/100. Com estruturação especializada da narrativa técnica, matriz de riscos, evidências de TRL e coerência orçamentária, estima-se evolução para ${totalPotencial}/100 (+${ganho} pontos).`;

  const recomendacao =
    veredito === "NÃO RECOMENDADO NESTA CONFIGURAÇÃO"
      ? "Não se recomenda investir esforço de submissão nesta chamada sem antes resolver os bloqueadores formais acima (ou reposicionar o projeto em parceria com ICT/empresa elegível). Avalie prioritariamente as alternativas abertas listadas abaixo, que possuem maior aderência imediata ao seu perfil."
      : veredito === "SUBMISSÃO CONDICIONADA"
      ? "A continuidade é viável de forma condicionada: antes de redigir os campos do sistema, valide os gates de elegibilidade, formalize o papel de eventuais parceiros/ICTs no cronograma e revise rubricas vedadas para ultrapassar com folga a régua de 70% em todos os critérios."
      : "Oportunidade prioritária para submissão. Recomenda-se iniciar imediatamente a estruturação técnica campo a campo (narrativa em 3ª pessoa com dados quantitativos, matriz de riscos, rota de evolução TRL e orçamento coerente) com revisão estilo parecerista antes do envio.";

  return {
    fonte_analise: "motor_tecnico",
    status_aderencia: statusAderencia,
    veredito,
    pontuacao_atual: totalAtual,
    pontuacao_potencial: totalPotencial,
    ganho_estimado: ganho,
    criterios,
    sintese_executiva: sintese,
    bloqueadores,
    recomendacao_continuidade: recomendacao,
    trilha_fomento: calcularTrilhaFomento(projeto),
  };
}

function montarPromptParecerista(projeto, edital, textoSiteEdital) {
  return `Você é um parecerista sênior e consultor especialista em captação de fomento à inovação no Brasil (FINEP, BNDES, EMBRAPII, FAPEMIG, FAPESP, FAPs estaduais, Sebrae, CPSI / Marco Legal das Startups e Inovação Aberta).
Avalie com rigor técnico e honestidade consultiva (sem bajulação, apontando bloqueadores reais) a aderência do PROJETO abaixo ao EDITAL selecionado.

REGRAS DE AVALIAÇÃO:
- Régua de corte de referência: mínimo de 70% da pontuação máxima em cada critério.
- Verifique gates reais de fomento:
  1. UF/abrangência geográfica do edital vs sede da empresa.
  2. Exigência de CNPJ / porte (ROB) vs situação jurídica informada.
  3. Fronteira de maturidade tecnológica TRL (ex.: FINEP Mais Inovação exige TRL mínimo 3 com prova de conceito experimental; TRL 1 e 2 são inelegíveis).
  4. Papel da ICT (quando exigida ou pontuada) e qualificação técnica da equipe (mestres/doutores, TI/engenharia, dedicação).
  5. Convergência real entre a descrição técnica da solução do cliente e o objeto do edital (se o projeto faz X e o edital pede Y, seja transparente e dê nota realista baixa/parcial!).
  6. Se a empresa for Lucro Real, mencione na trilha_fomento a oportunidade da Lei do Bem (Lei 11.196/2005).
- Os 6 critérios DEVEM ter exatamente estes máximos (soma = 100):
  1. "1. Mérito Tecnológico e Inovação" (maximo: 20)
  2. "2. Relevância e Aderência ao Edital" (maximo: 20)
  3. "3. Equipe e Capacidade Técnica" (maximo: 20)
  4. "4. Cronograma e Orçamento" (maximo: 10)
  5. "5. Resultados Esperados e Impactos" (maximo: 20)
  6. "6. Histórico e Elegibilidade da Proponente" (maximo: 10)
- "atual" é a nota realista se submetesse hoje com a configuração atual; "com_melhorias" é o potencial realista após estruturação especializada de consultoria (nunca infle artificialmente quando houver bloqueador intransponível de UF, objeto completamente distinto ou histórico inexistente).
- Responda APENAS com um objeto JSON válido neste formato exato:
{
  "status_aderencia": "Alta aderência" | "Aderência parcial" | "Baixa aderência",
  "veredito": "RECOMENDADO SUBMETER COM ESTRUTURAÇÃO" | "SUBMISSÃO CONDICIONADA" | "NÃO RECOMENDADO NESTA CONFIGURAÇÃO",
  "criterios": [
    {"nome": "1. Mérito Tecnológico e Inovação", "maximo": 20, "atual": 0.0, "com_melhorias": 0.0},
    {"nome": "2. Relevância e Aderência ao Edital", "maximo": 20, "atual": 0.0, "com_melhorias": 0.0},
    {"nome": "3. Equipe e Capacidade Técnica", "maximo": 20, "atual": 0.0, "com_melhorias": 0.0},
    {"nome": "4. Cronograma e Orçamento", "maximo": 10, "atual": 0.0, "com_melhorias": 0.0},
    {"nome": "5. Resultados Esperados e Impactos", "maximo": 20, "atual": 0.0, "com_melhorias": 0.0},
    {"nome": "6. Histórico e Elegibilidade da Proponente", "maximo": 10, "atual": 0.0, "com_melhorias": 0.0}
  ],
  "sintese_executiva": "Parágrafo técnico direto (3 a 5 frases) cruzando o núcleo tecnológico do projeto com o objeto real do edital.",
  "bloqueadores": ["Ponto crítico ou melhoria prioritária 1", "Ponto 2", "Ponto 3"],
  "recomendacao_continuidade": "Parágrafo objetivo recomendando Go, Go Condicionado ou No-Go e explicando se faz sentido estruturar proposta, buscar parceiro/ICT ou redirecionar para outro edital.",
  "trilha_fomento": "Recomendação personalizada de trilha de instrumentos conforme o TRL, porte e regime tributário."
}

DADOS DO PROJETO E PROPONENTE:
${JSON.stringify(projeto, null, 2)}

DADOS DO EDITAL SELECIONADO:
${JSON.stringify(edital, null, 2)}

${textoSiteEdital ? `TRECHO DA PÁGINA OFICIAL DO EDITAL:\n${textoSiteEdital}` : ""}`;
}

function normalizarRespostaIA(raw, projeto) {
  if (!raw || !Array.isArray(raw.criterios) || raw.criterios.length < 4) {
    throw new Error("Formato de critérios inválido");
  }
  const criterios = raw.criterios.slice(0, 6).map((c) => {
    const max = Number(c.maximo) || 20;
    const atual = round1(clamp(Number(c.atual) || 0, 0, max));
    const pot = round1(clamp(Number(c.com_melhorias) || atual, atual, max));
    return {
      nome: String(c.nome || "Critério"),
      maximo: max,
      atual,
      com_melhorias: pot,
      variacao: round1(pot - atual),
    };
  });
  const totalAtual = round1(criterios.reduce((s, c) => s + c.atual, 0));
  const totalPotencial = round1(criterios.reduce((s, c) => s + c.com_melhorias, 0));
  const ganho = round1(totalPotencial - totalAtual);
  return {
    fonte_analise: "ia_parecerista",
    status_aderencia: String(raw.status_aderencia || "Aderência parcial"),
    veredito: String(raw.veredito || "SUBMISSÃO CONDICIONADA"),
    pontuacao_atual: totalAtual,
    pontuacao_potencial: totalPotencial,
    ganho_estimado: ganho,
    criterios,
    sintese_executiva: String(raw.sintese_executiva || ""),
    bloqueadores: Array.isArray(raw.bloqueadores) ? raw.bloqueadores.map(String).slice(0, 5) : [],
    recomendacao_continuidade: String(raw.recomendacao_continuidade || ""),
    trilha_fomento: String(raw.trilha_fomento || calcularTrilhaFomento(projeto)),
  };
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

async function chamarUmModeloOpenAI(endpoint, modelo, prompt, chave, extraHeaders, useJsonFormat, timeoutMs) {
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
    if (!r.ok) throw new Error(`HTTP_${r.status}`);
    const data = await r.json();
    const msg = data?.choices?.[0]?.message || {};
    const txt = msg.content || msg.reasoning || "";
    const limpo = txt.replace(/^```(?:json)?|```$/gm, "").trim();
    const m = limpo.match(/\{[\s\S]*\}/);
    if (!m) throw new Error("NO_JSON");
    return JSON.parse(m[0]);
  } finally {
    clearTimeout(timer);
  }
}

async function chamarOpenAICompat(endpoint, modelos, prompt, chave, extraHeaders, useJsonFormat) {
  try {
    return await Promise.any(
      modelos.map((modelo) =>
        chamarUmModeloOpenAI(endpoint, modelo, prompt, chave, extraHeaders, useJsonFormat, 24000)
      )
    );
  } catch {
    return null;
  }
}

async function chamarGroq(prompt, chave) {
  return chamarOpenAICompat(
    "https://api.groq.com/openai/v1/chat/completions",
    GROQ_MODELS,
    prompt,
    chave,
    null,
    true
  );
}

async function chamarOpenRouter(prompt, chave) {
  return chamarOpenAICompat(
    "https://openrouter.ai/api/v1/chat/completions",
    OPENROUTER_MODELS,
    prompt,
    chave,
    { "HTTP-Referer": "https://radareditaisstartups-docs.vercel.app", "X-Title": "Radar Editais" },
    false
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
        max_tokens: 1600,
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

module.exports = async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");

  if (req.method === "OPTIONS") {
    return res.status(200).end();
  }
  if (req.method !== "POST") {
    return res.status(405).json({ erro: "Use POST para gerar o diagnóstico." });
  }

  try {
    const body = typeof req.body === "string" ? JSON.parse(req.body) : req.body || {};
    const projeto = body.projeto || {};
    const edital = body.edital || {};
    if (!edital.t) {
      return res.status(400).json({ erro: "Edital não informado para análise." });
    }

    const textoSite = await lerTrechoEdital(edital.link);
    const prompt = montarPromptParecerista(projeto, edital, textoSite);

    let resultado = null;
    const tentar = async (fn, chave) => {
      if (resultado || !chave) return;
      const bruto = await fn(prompt, chave);
      if (bruto) {
        try {
          resultado = normalizarRespostaIA(bruto, projeto);
        } catch {
          resultado = null;
        }
      }
    };
    await tentar(chamarGroq, process.env.GROQ_API_KEY);
    await tentar(chamarOpenRouter, process.env.OPENROUTER_API_KEY);
    await tentar(chamarGemini, process.env.GEMINI_API_KEY);
    await tentar(chamarAnthropic, process.env.ANTHROPIC_API_KEY);
    if (!resultado) {
      resultado = diagnosticoDeterministico(projeto, edital);
    }

    return res.status(200).json({
      ok: true,
      gerado_em: new Date().toISOString(),
      consultoria: {
        nome: "Silvana Fanni | Consultoria em Fomento & Inovação",
        whatsapp: "5532999087323",
        whatsapp_formatado: "(32) 99908-7323",
      },
      diagnostico: resultado,
    });
  } catch (err) {
    return res.status(500).json({ ok: false, erro: "Falha ao processar diagnóstico.", detalhe: String(err) });
  }
};
