/**
 * Bot de reviews do Musicboard — Cloudflare Worker
 *
 * - Recebe os comandos /seguir, /parar, /lista e /ultima do Discord.
 * - A cada 5 minutos (Cron Trigger) olha as notas novas e posta no canal via webhook.
 *
 * Precisa (Settings → Variables and Secrets, ou como entradas dentro do KV):
 *   DISCORD_APP_ID      Application ID          (Developer Portal → General Information)
 *   DISCORD_PUBLIC_KEY  Public Key              (Developer Portal → General Information)
 *   DISCORD_BOT_TOKEN   token do bot  [secret]  (Developer Portal → Bot → Reset Token)
 *   DISCORD_WEBHOOK     URL do webhook [secret] (canal → Integrações → Webhooks)
 * E um KV namespace ligado com o nome KV (Bindings).
 */

const API = "https://api.musicboard.app/v2";
const SITE = "https://musicboard.app";
const COR = 0xf2c94c;
const MAX_USUARIOS = 30;     // o plano grátis permite ~50 requisições externas por execução
const ORCAMENTO = 45;
const VERSAO_COMANDOS = "1";
const TIPOS = { album: "álbum", track: "faixa", artist: "artista" };

// Usuários que já estavam no bot antigo (entram automaticamente na primeira execução).
const INICIAIS = ["pasocacoms", "azraeelxd", "micaelkjjk35", "k4m41"];

const COMANDOS = [
  {
    name: "seguir",
    description: "Começa a postar suas notas e reviews do Musicboard no canal",
    options: [
      { type: 3, name: "usuario", description: "Seu nome no Musicboard (musicboard.app/NOME)", required: true },
      { type: 5, name: "so_reviews", description: "Postar só reviews com texto, sem notas soltas (padrão: não)" },
    ],
  },
  {
    name: "parar",
    description: "Para de postar as notas de um usuário",
    options: [{ type: 3, name: "usuario", description: "Nome no Musicboard", required: true }],
  },
  { name: "lista", description: "Mostra quem o bot está seguindo" },
  {
    name: "ultima",
    description: "Mostra a nota/review mais recente de alguém",
    options: [{ type: 3, name: "usuario", description: "Nome no Musicboard", required: true }],
  },
];

// ------------------------------------------------------------------ Musicboard

async function mb(caminho, params = {}) {
  const url = new URL(API + caminho);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  const r = await fetch(url, { headers: { "User-Agent": "musicboard-discord-bot" } });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`Musicboard ${r.status} em ${caminho}`);
  return r.json();
}

async function acharUsuario(nome) {
  const d = await mb("/users/", { username: nome });
  return (d?.results || []).find((u) => u.username.toLowerCase() === nome.toLowerCase()) || null;
}

async function notasDe(uid, limit = 20) {
  return (await mb("/ratings/", { creator: uid, limit }))?.results || [];
}

const perfilResumido = (u) => ({ username: u.username, name: u.name, foto: u.profile_picture_small || u.profile_picture });

// ------------------------------------------------------------------ embed

function estrelas(n) {
  if (!n) return "sem nota";
  return "★".repeat(Math.floor(n / 2)) + (n % 2 ? "½" : "") + `  (${n / 2}/5)`;
}

function montarEmbed(nota, review, perfil) {
  const c = nota.content || {};
  let titulo, artista, capa;
  if (c.type === "artist") {
    [titulo, artista, capa] = [c.name || "?", "", c.picture_medium];
  } else {
    const album = c.album || {};
    titulo = c.title || "?";
    artista = c.artist?.name || "";
    capa = c.cover_medium || c.cover || album.cover_medium || album.cover;
  }

  let link, texto = "", cabecalho = "", acao;
  if (review) {
    link = SITE + (review.url_slug || "");
    texto = (review.description || "").trim();
    cabecalho = (review.title || "").trim();
    acao = "escreveu uma review de";
    const cr = review.creator;
    if (cr) perfil = perfilResumido(cr);
  } else {
    link = SITE + (c.url_slug || "");
    acao = "deu nota para";
  }

  let desc = `**${estrelas(nota.rating)}**`;
  if (nota.first_listen) desc += "  ·  primeira escuta";
  if (cabecalho) desc += `\n\n**${cabecalho}**`;
  if (texto) {
    if (texto.length > 3500) texto = texto.slice(0, 3500).trimEnd() + `… [continuar lendo](${link})`;
    desc += `\n\n${texto}`;
  }

  const embed = {
    title: (artista ? `${titulo} — ${artista}` : titulo).slice(0, 256),
    url: link,
    color: COR,
    description: desc,
    author: { name: `${perfil.name || perfil.username} ${acao} ${TIPOS[c.type] || ""}`.trim(), url: `${SITE}/${perfil.username}/` },
    footer: { text: "Musicboard" },
    timestamp: (review || nota).created_at,
  };
  if (perfil.foto) embed.author.icon_url = perfil.foto;
  if (capa) embed.thumbnail = { url: capa };
  return embed;
}

// ------------------------------------------------------------------ dados (KV)

async function lerSeguidos(env) {
  const d = await env.KV.get("seguidos", "json");
  if (d) return d;
  const novo = {};
  for (const nome of INICIAIS) novo[nome] = { pendente: true, notas: true };
  return novo;
}
const salvarSeguidos = (env, d) => env.KV.put("seguidos", JSON.stringify(d));

// ------------------------------------------------------------------ checagem periódica

async function postarWebhook(env, payload) {
  for (let i = 0; i < 3; i++) {
    const r = await fetch(env.DISCORD_WEBHOOK + "?wait=false", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (r.ok) return;
    if (r.status === 429) {
      const espera = Number((await r.json().catch(() => ({}))).retry_after || 2);
      await new Promise((res) => setTimeout(res, (espera + 0.5) * 1000));
      continue;
    }
    throw new Error(`Webhook respondeu ${r.status}`);
  }
}

async function checar(env) {
  const seguidos = await lerSeguidos(env);
  const alterados = {}; // nome -> novo cfg (ou null = remover)
  let gastos = 1;

  for (const [nome, cfg] of Object.entries(seguidos)) {
    if (gastos >= ORCAMENTO) break; // continua na próxima execução
    try {
      if (cfg.pendente) {
        // Usuário novo: marca a nota mais recente como vista, sem despejar o histórico.
        const u = await acharUsuario(nome);
        const ult = u ? await notasDe(u.uid, 1) : [];
        gastos += 2;
        alterados[nome] = u
          ? { uid: u.uid, ultimo: ult[0]?.created_at || "1970", notas: cfg.notas, perfil: perfilResumido(u) }
          : null;
        continue;
      }

      const notas = await notasDe(cfg.uid);
      gastos += 1;
      const novas = notas.filter((n) => n.created_at > cfg.ultimo).reverse();
      for (const nota of novas) {
        if (gastos + 2 > ORCAMENTO) break;
        let review = null;
        if (nota.review_uid) { review = await mb(`/reviews/${nota.review_uid}/`); gastos += 1; }
        if (review || cfg.notas) {
          await postarWebhook(env, { embeds: [montarEmbed(nota, review, cfg.perfil)] });
          gastos += 1;
        }
        cfg.ultimo = nota.created_at;
        alterados[nome] = cfg;
      }
    } catch (e) {
      console.log(`Erro com ${nome}: ${e}`);
    }
  }

  if (Object.keys(alterados).length) {
    // Relê antes de salvar para não apagar um /seguir ou /parar feito durante esta execução.
    const atual = (await env.KV.get("seguidos", "json")) || seguidos;
    for (const [nome, cfg] of Object.entries(alterados)) {
      if (!(nome in atual)) continue; // alguém usou /parar nesse meio-tempo
      if (cfg === null) delete atual[nome];
      else atual[nome] = { ...atual[nome], ultimo: cfg.ultimo, uid: cfg.uid, perfil: cfg.perfil, pendente: undefined };
    }
    await salvarSeguidos(env, atual);
  }
}

async function registrarComandos(env) {
  const r = await fetch(`https://discord.com/api/v10/applications/${env.DISCORD_APP_ID}/commands`, {
    method: "PUT",
    headers: { Authorization: `Bot ${env.DISCORD_BOT_TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify(COMANDOS),
  });
  if (!r.ok) throw new Error(`Registrar comandos: ${r.status} ${await r.text()}`);
  await env.KV.put("comandos", VERSAO_COMANDOS);
}

// ------------------------------------------------------------------ comandos do Discord

function hexParaBytes(hex) {
  const b = new Uint8Array(hex.length / 2);
  for (let i = 0; i < b.length; i++) b[i] = parseInt(hex.substr(i * 2, 2), 16);
  return b;
}

// O Cloudflare aceita Ed25519 com dois nomes, dependendo da versão do Worker.
const ALGORITMOS = [{ name: "Ed25519" }, { name: "NODE-ED25519", namedCurve: "NODE-ED25519" }];

async function importarChave(chavePublica) {
  const bytes = hexParaBytes(String(chavePublica || "").trim());
  let ultimoErro;
  for (const alg of ALGORITMOS) {
    try {
      return [await crypto.subtle.importKey("raw", bytes, alg, false, ["verify"]), alg];
    } catch (e) {
      ultimoErro = e;
    }
  }
  throw ultimoErro;
}

async function assinaturaValida(req, corpo, chavePublica) {
  const sig = req.headers.get("X-Signature-Ed25519");
  const ts = req.headers.get("X-Signature-Timestamp");
  if (!sig || !ts) return false;
  try {
    const [chave, alg] = await importarChave(chavePublica);
    return await crypto.subtle.verify(alg, chave, hexParaBytes(sig), new TextEncoder().encode(ts + corpo));
  } catch (e) {
    console.log("Erro verificando assinatura: " + e);
    return false;
  }
}

const json = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { "Content-Type": "application/json" } });
const opcao = (i, nome) => i.data.options?.find((o) => o.name === nome)?.value;
const limparNome = (s) => String(s || "").trim().replace(/^@/, "").replace(/^https?:\/\/(www\.)?musicboard\.app\//, "").replace(/\/.*$/, "").toLowerCase();

async function responder(env, inter, corpo) {
  await fetch(`https://discord.com/api/v10/webhooks/${env.DISCORD_APP_ID}/${inter.token}/messages/@original`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(typeof corpo === "string" ? { content: corpo } : corpo),
  });
}

async function executar(env, inter) {
  const cmd = inter.data.name;
  const quem = inter.member?.user?.id || inter.user?.id;

  if (cmd === "seguir") {
    const nome = limparNome(opcao(inter, "usuario"));
    const soReviews = opcao(inter, "so_reviews") === true;
    const u = nome && (await acharUsuario(nome));
    if (!u) return responder(env, inter, `Não achei **${nome || "?"}** no Musicboard. Use o nome que aparece em musicboard.app/NOME.`);
    const seguidos = await lerSeguidos(env);
    const chave = u.username.toLowerCase();
    if (!seguidos[chave] && Object.keys(seguidos).length >= MAX_USUARIOS)
      return responder(env, inter, `O bot já está seguindo o máximo de ${MAX_USUARIOS} pessoas.`);
    const ult = await notasDe(u.uid, 1);
    seguidos[chave] = {
      uid: u.uid,
      ultimo: seguidos[chave]?.ultimo || ult[0]?.created_at || "1970",
      notas: !soReviews,
      perfil: perfilResumido(u),
      por: quem,
    };
    await salvarSeguidos(env, seguidos);
    return responder(env, inter, `Pronto! As próximas ${soReviews ? "reviews" : "notas e reviews"} de **${u.username}** vão aparecer no canal. 🎶`);
  }

  if (cmd === "parar") {
    const nome = limparNome(opcao(inter, "usuario"));
    const seguidos = await lerSeguidos(env);
    if (!seguidos[nome]) return responder(env, inter, `**${nome}** não estava sendo seguido.`);
    delete seguidos[nome];
    await salvarSeguidos(env, seguidos);
    return responder(env, inter, `Parei de seguir **${nome}**.`);
  }

  if (cmd === "lista") {
    const nomes = Object.entries(await lerSeguidos(env)).map(
      ([n, c]) => `• [${c.perfil?.username || n}](${SITE}/${c.perfil?.username || n}/)${c.notas ? "" : " (só reviews)"}`
    );
    return responder(env, inter, nomes.length ? `**Seguindo ${nomes.length}:**\n${nomes.join("\n")}` : "Ninguém ainda. Use `/seguir`.");
  }

  if (cmd === "ultima") {
    const nome = limparNome(opcao(inter, "usuario"));
    const u = nome && (await acharUsuario(nome));
    if (!u) return responder(env, inter, `Não achei **${nome || "?"}** no Musicboard.`);
    const [nota] = await notasDe(u.uid, 1);
    if (!nota) return responder(env, inter, `**${u.username}** ainda não deu nenhuma nota.`);
    const review = nota.review_uid ? await mb(`/reviews/${nota.review_uid}/`) : null;
    return responder(env, inter, { embeds: [montarEmbed(nota, review, perfilResumido(u))] });
  }

  return responder(env, inter, "Comando desconhecido.");
}

// ------------------------------------------------------------------ entrada

// As chaves podem estar nas variáveis do Worker OU como entradas dentro do KV.
const CHAVES = ["DISCORD_APP_ID", "DISCORD_PUBLIC_KEY", "DISCORD_BOT_TOKEN", "DISCORD_WEBHOOK"];
async function comConfig(env) {
  const cfg = Object.create(env);
  for (const k of CHAVES) {
    let v = env[k];
    if (!v && env.KV) v = await env.KV.get(k);
    cfg[k] = String(v || "").trim();
  }
  return cfg;
}

export default {
  async fetch(req, envOriginal, ctx) {
    const env = await comConfig(envOriginal);
    const url = new URL(req.url);

    if (req.method === "GET" && url.pathname === "/registrar") {
      await registrarComandos(env);
      return new Response("Comandos registrados! Podem levar alguns minutos para aparecer no Discord.");
    }
    if (req.method === "GET" && url.pathname === "/diagnostico") {
      const linhas = [];
      const ok = (c, t) => linhas.push(`${c ? "✅" : "❌"} ${t}`);
      ok(!!env.KV, "KV ligado com o nome KV (Bindings)");
      ok(/^\d{15,22}$/.test(String(env.DISCORD_APP_ID || "").trim()), "DISCORD_APP_ID (só números)");
      const pk = String(env.DISCORD_PUBLIC_KEY || "").trim();
      ok(/^[0-9a-f]{64}$/i.test(pk), `DISCORD_PUBLIC_KEY (64 letras/números; recebi ${pk.length} caracteres)`);
      try { await importarChave(pk); ok(true, "Chave pública aceita"); } catch (e) { ok(false, "Chave pública recusada: " + e.message); }
      ok(!!env.DISCORD_BOT_TOKEN, "DISCORD_BOT_TOKEN preenchido");
      ok(String(env.DISCORD_WEBHOOK || "").startsWith("https://discord.com/api/webhooks/"), "DISCORD_WEBHOOK preenchido");
      return new Response(linhas.join("\n"), { headers: { "Content-Type": "text/plain; charset=utf-8" } });
    }
    if (req.method !== "POST") return new Response("Bot do Musicboard online ✅");

    const corpo = await req.text();
    if (!(await assinaturaValida(req, corpo, env.DISCORD_PUBLIC_KEY))) return new Response("assinatura inválida", { status: 401 });

    const inter = JSON.parse(corpo);
    if (inter.type === 1) return json({ type: 1 }); // PING do Discord
    if (inter.type === 2) {
      ctx.waitUntil(
        executar(env, inter).catch((e) => responder(env, inter, `Deu erro: ${e.message}`))
      );
      return json({ type: 5 }); // "pensando..." enquanto busca no Musicboard
    }
    return new Response("tipo não suportado", { status: 400 });
  },

  async scheduled(event, envOriginal, ctx) {
    const env = await comConfig(envOriginal);
    if ((await env.KV.get("comandos")) !== VERSAO_COMANDOS) {
      ctx.waitUntil(registrarComandos(env).catch((e) => console.log(e.message)));
    }
    ctx.waitUntil(checar(env));
  },
};
