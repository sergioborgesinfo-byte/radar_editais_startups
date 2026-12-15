/**
 * Endpoint Serverless Vercel: /api/banners
 * Gestão de Banners Patrocinados (Carrossel Desktop + Mobile)
 * Salva imagens e docs/banners.json diretamente no repositório GitHub do projeto.
 *
 * Variáveis de ambiente na Vercel:
 * - ADMIN_PASSWORD : senha escolhida por você para entrar em /admin
 * - GITHUB_TOKEN   : Fine-grained Personal Access Token com permissão Contents (Read and write) neste repositório
 * - GITHUB_REPO    : opcional (padrão: sergioborgesinfo-byte/radar_editais_startups)
 * - GITHUB_BRANCH  : opcional (padrão: main)
 */

const crypto = require("crypto");

const REPO = process.env.GITHUB_REPO || "sergioborgesinfo-byte/radar_editais_startups";
const BRANCH = process.env.GITHUB_BRANCH || "main";
const BANNERS_PATH = "docs/banners.json";

const ALLOWED_MIME = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
};

const EXT_TO_MIME = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
};

function senhaValida(recebida) {
  const esperada = process.env.ADMIN_PASSWORD || "";
  if (!esperada || !recebida) return false;
  const h1 = crypto.createHash("sha256").update(String(recebida)).digest();
  const h2 = crypto.createHash("sha256").update(String(esperada)).digest();
  return crypto.timingSafeEqual(h1, h2);
}

function slugSeguro(texto) {
  const base = String(texto || "banner")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 36);
  const rand = crypto.randomBytes(2).toString("hex");
  return `${base || "banner"}-${rand}`;
}

function validarLink(url) {
  const s = String(url || "").trim();
  if (!s) return "";
  if (!/^https?:\/\//i.test(s)) return "";
  try {
    const u = new URL(s);
    if (u.protocol !== "http:" && u.protocol !== "https:") return "";
    return u.toString();
  } catch {
    return "";
  }
}

function validarDataIso(d) {
  const s = String(d || "").trim();
  if (!s) return "";
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : "";
}

function ghHeaders(token) {
  const h = {
    Accept: "application/vnd.github+json",
    "User-Agent": "radar-editais-banners",
    "X-GitHub-Api-Version": "2022-11-28",
  };
  if (token) h.Authorization = `Bearer ${token}`;
  return h;
}

async function ghGetFile(filePath, token) {
  const url = `https://api.github.com/repos/${REPO}/contents/${filePath}?ref=${encodeURIComponent(BRANCH)}`;
  const r = await fetch(url, { headers: ghHeaders(token) });
  if (r.status === 404) return null;
  if (!r.ok) {
    const txt = await r.text().catch(() => "");
    throw new Error(`GitHub GET ${filePath} falhou (${r.status}): ${txt.slice(0, 180)}`);
  }
  return r.json();
}

async function ghPutFile(filePath, base64Content, message, token, sha) {
  const url = `https://api.github.com/repos/${REPO}/contents/${filePath}`;
  const body = {
    message,
    content: base64Content,
    branch: BRANCH,
  };
  if (sha) body.sha = sha;
  const r = await fetch(url, {
    method: "PUT",
    headers: { ...ghHeaders(token), "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!r.ok) {
    const txt = await r.text().catch(() => "");
    throw new Error(`GitHub PUT ${filePath} falhou (${r.status}): ${txt.slice(0, 220)}`);
  }
  return r.json();
}

async function ghDeleteFile(filePath, message, token) {
  try {
    const existing = await ghGetFile(filePath, token);
    if (!existing || !existing.sha) return;
    const url = `https://api.github.com/repos/${REPO}/contents/${filePath}`;
    await fetch(url, {
      method: "DELETE",
      headers: { ...ghHeaders(token), "Content-Type": "application/json" },
      body: JSON.stringify({ message, sha: existing.sha, branch: BRANCH }),
    });
  } catch {
    // limpeza opcional; não bloqueia exclusão do JSON
  }
}

async function lerConfigBanners(token) {
  const file = await ghGetFile(BANNERS_PATH, token);
  if (!file || !file.content) {
    return {
      sha: null,
      data: { intervalo_segundos: 5, atualizado_em: null, banners: [] },
    };
  }
  const raw = Buffer.from(file.content, "base64").toString("utf8");
  const parsed = JSON.parse(raw);
  return {
    sha: file.sha,
    data: {
      intervalo_segundos: Number(parsed.intervalo_segundos) || 5,
      atualizado_em: parsed.atualizado_em || null,
      banners: Array.isArray(parsed.banners) ? parsed.banners : [],
    },
  };
}

function extrairImagemDataUrl(dataUrl) {
  const m = String(dataUrl || "").match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,([A-Za-z0-9+/=\s]+)$/);
  if (!m) throw new Error("Formato de imagem inválido. Envie PNG, JPG, WebP ou GIF.");
  const mime = m[1].toLowerCase();
  const ext = ALLOWED_MIME[mime];
  if (!ext) throw new Error(`Tipo de imagem não suportado (${mime}). Use PNG, JPG, WebP ou GIF.`);
  const b64 = m[2].replace(/\s+/g, "");
  const bytes = Buffer.from(b64, "base64").length;
  if (bytes > 2 * 1024 * 1024) {
    throw new Error("A imagem ultrapassa 2 MB. Comprima para menos de 400 KB para carregar rápido no celular.");
  }
  return { ext, b64 };
}

module.exports = async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, x-admin-password");

  if (req.method === "OPTIONS") return res.status(200).end();

  const token = process.env.GITHUB_TOKEN || "";

  // GET: serve imagem recém-subida (fallback imediato antes do deploy) OU lista de banners
  if (req.method === "GET") {
    try {
      const imgParam = String((req.query && req.query.img) || "").trim();
      if (imgParam) {
        if (!/^banners\/[a-z0-9-]+\.(png|jpg|jpeg|webp|gif)$/i.test(imgParam)) {
          return res.status(400).json({ error: "Caminho de imagem inválido." });
        }
        const file = await ghGetFile(`docs/${imgParam}`, token);
        if (!file || !file.content) return res.status(404).end("Imagem não encontrada");
        const ext = imgParam.split(".").pop().toLowerCase();
        const buf = Buffer.from(file.content.replace(/\s+/g, ""), "base64");
        res.setHeader("Content-Type", EXT_TO_MIME[ext] || "application/octet-stream");
        res.setHeader("Cache-Control", "public, max-age=300, s-maxage=300");
        return res.status(200).send(buf);
      }

      const mode = String((req.query && req.query.mode) || "");
      if (mode === "admin") {
        if (!process.env.ADMIN_PASSWORD) {
          return res.status(503).json({
            error: "ADMIN_PASSWORD ainda não configurada na Vercel.",
            needs_setup: true,
          });
        }
        if (!senhaValida(req.headers["x-admin-password"])) {
          return res.status(401).json({ error: "Senha incorreta." });
        }
        const cfg = await lerConfigBanners(token);
        res.setHeader("Cache-Control", "no-store");
        return res.status(200).json({
          ok: true,
          github_configured: Boolean(token),
          repo: REPO,
          ...cfg.data,
        });
      }

      // Modo público: retorna lista fresca de banners (com cache curto na CDN)
      const cfg = await lerConfigBanners(token);
      res.setHeader("Cache-Control", "public, s-maxage=30, stale-while-revalidate=120");
      return res.status(200).json(cfg.data);
    } catch (err) {
      return res.status(500).json({ error: err.message || "Erro ao carregar banners." });
    }
  }

  // POST: ações administrativas protegidas por senha
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Use GET ou POST." });
  }

  if (!process.env.ADMIN_PASSWORD) {
    return res.status(503).json({
      error: "Configure a variável ADMIN_PASSWORD nas Environment Variables do projeto na Vercel e faça Redeploy.",
      needs_setup: true,
    });
  }

  if (!senhaValida(req.headers["x-admin-password"])) {
    return res.status(401).json({ error: "Senha incorreta." });
  }

  const body = typeof req.body === "string" ? JSON.parse(req.body || "{}") : req.body || {};
  const action = String(body.action || "");

  if (action === "verify") {
    try {
      const cfg = await lerConfigBanners(token);
      return res.status(200).json({
        ok: true,
        github_configured: Boolean(token),
        repo: REPO,
        ...cfg.data,
      });
    } catch (err) {
      return res.status(200).json({
        ok: true,
        github_configured: Boolean(token),
        repo: REPO,
        intervalo_segundos: 5,
        banners: [],
        warning: err.message,
      });
    }
  }

  if (!token) {
    return res.status(503).json({
      error: "Configure a variável GITHUB_TOKEN na Vercel (permissão Contents: Read and write) para salvar banners pelo painel.",
      needs_setup: true,
    });
  }

  try {
    const cfg = await lerConfigBanners(token);
    const data = cfg.data;

    if (action === "save") {
      const titulo = String(body.titulo || "").trim().slice(0, 120);
      const link = validarLink(body.link);
      const selo = String(body.selo || "Patrocinado").trim().slice(0, 30);
      const inicio = validarDataIso(body.inicio);
      const fim = validarDataIso(body.fim);
      const ativo = body.ativo !== false;
      const utmAuto = body.utm_auto !== false;

      if (!titulo) return res.status(400).json({ error: "Informe o título do banner." });
      if (!link) return res.status(400).json({ error: "Informe um link válido começando com https:// ou http://." });

      const existingIdx = body.id ? data.banners.findIndex((b) => b.id === body.id) : -1;
      const existing = existingIdx >= 0 ? data.banners[existingIdx] : null;
      const id = existing ? existing.id : slugSeguro(titulo);

      let imgDesktop = existing ? existing.img_desktop || "" : "";
      let imgMobile = existing ? existing.img_mobile || "" : "";

      if (body.desktop_data_url) {
        const { ext, b64 } = extrairImagemDataUrl(body.desktop_data_url);
        const relPath = `banners/${id}-desktop-${Date.now().toString(36)}.${ext}`;
        const prevDesktop = imgDesktop;
        await ghPutFile(`docs/${relPath}`, b64, `admin: sobe arte desktop do banner ${titulo}`, token);
        imgDesktop = relPath;
        if (prevDesktop && prevDesktop !== relPath) {
          await ghDeleteFile(`docs/${prevDesktop}`, `admin: remove arte antiga ${prevDesktop}`, token);
        }
      }

      if (body.mobile_data_url) {
        const { ext, b64 } = extrairImagemDataUrl(body.mobile_data_url);
        const relPath = `banners/${id}-mobile-${Date.now().toString(36)}.${ext}`;
        const prevMobile = imgMobile;
        await ghPutFile(`docs/${relPath}`, b64, `admin: sobe arte mobile do banner ${titulo}`, token);
        imgMobile = relPath;
        if (prevMobile && prevMobile !== relPath) {
          await ghDeleteFile(`docs/${prevMobile}`, `admin: remove arte antiga ${prevMobile}`, token);
        }
      } else if (body.remover_mobile && imgMobile) {
        await ghDeleteFile(`docs/${imgMobile}`, `admin: remove arte mobile ${imgMobile}`, token);
        imgMobile = "";
      }

      if (!imgDesktop && !imgMobile) {
        return res.status(400).json({ error: "Envie pelo menos a arte Desktop (1456×280 px) do banner." });
      }

      const item = {
        id,
        titulo,
        selo,
        link,
        img_desktop: imgDesktop || imgMobile,
        img_mobile: imgMobile || "",
        ativo,
        inicio,
        fim,
        utm_auto: utmAuto,
        criado_em: existing ? existing.criado_em : new Date().toISOString(),
        atualizado_em: new Date().toISOString(),
      };

      if (existingIdx >= 0) data.banners[existingIdx] = item;
      else data.banners.unshift(item);

      data.atualizado_em = new Date().toISOString();
      const b64Json = Buffer.from(JSON.stringify(data, null, 2) + "\n", "utf8").toString("base64");
      await ghPutFile(BANNERS_PATH, b64Json, `admin: salva banner "${titulo}"`, token, cfg.sha);

      return res.status(200).json({ ok: true, banner: item, ...data });
    }

    if (action === "toggle") {
      const idx = data.banners.findIndex((b) => b.id === body.id);
      if (idx < 0) return res.status(404).json({ error: "Banner não encontrado." });
      data.banners[idx].ativo = !data.banners[idx].ativo;
      data.atualizado_em = new Date().toISOString();
      const b64Json = Buffer.from(JSON.stringify(data, null, 2) + "\n", "utf8").toString("base64");
      await ghPutFile(BANNERS_PATH, b64Json, `admin: alterna status do banner ${data.banners[idx].titulo}`, token, cfg.sha);
      return res.status(200).json({ ok: true, ...data });
    }

    if (action === "reorder") {
      const idx = data.banners.findIndex((b) => b.id === body.id);
      if (idx < 0) return res.status(404).json({ error: "Banner não encontrado." });
      const dir = body.direction === "down" ? 1 : -1;
      const alvo = idx + dir;
      if (alvo >= 0 && alvo < data.banners.length) {
        const tmp = data.banners[idx];
        data.banners[idx] = data.banners[alvo];
        data.banners[alvo] = tmp;
        data.atualizado_em = new Date().toISOString();
        const b64Json = Buffer.from(JSON.stringify(data, null, 2) + "\n", "utf8").toString("base64");
        await ghPutFile(BANNERS_PATH, b64Json, "admin: reordena banners", token, cfg.sha);
      }
      return res.status(200).json({ ok: true, ...data });
    }

    if (action === "delete") {
      const idx = data.banners.findIndex((b) => b.id === body.id);
      if (idx < 0) return res.status(404).json({ error: "Banner não encontrado." });
      const [rem] = data.banners.splice(idx, 1);
      data.atualizado_em = new Date().toISOString();
      const b64Json = Buffer.from(JSON.stringify(data, null, 2) + "\n", "utf8").toString("base64");
      await ghPutFile(BANNERS_PATH, b64Json, `admin: remove banner "${rem.titulo}"`, token, cfg.sha);
      if (rem.img_desktop) await ghDeleteFile(`docs/${rem.img_desktop}`, `admin: limpa arquivo ${rem.img_desktop}`, token);
      if (rem.img_mobile && rem.img_mobile !== rem.img_desktop) {
        await ghDeleteFile(`docs/${rem.img_mobile}`, `admin: limpa arquivo ${rem.img_mobile}`, token);
      }
      return res.status(200).json({ ok: true, ...data });
    }

    if (action === "update_settings") {
      const seg = Math.max(3, Math.min(20, Number(body.intervalo_segundos) || 5));
      data.intervalo_segundos = seg;
      data.atualizado_em = new Date().toISOString();
      const b64Json = Buffer.from(JSON.stringify(data, null, 2) + "\n", "utf8").toString("base64");
      await ghPutFile(BANNERS_PATH, b64Json, `admin: ajusta tempo do carrossel para ${seg}s`, token, cfg.sha);
      return res.status(200).json({ ok: true, ...data });
    }

    return res.status(400).json({ error: "Ação inválida." });
  } catch (err) {
    return res.status(500).json({ error: err.message || "Erro ao salvar alterações." });
  }
};
