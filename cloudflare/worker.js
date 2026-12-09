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
const VERSAO_COMANDOS = "3";
const TIPOS = { album: "álbum", track: "faixa", artist: "artista" };

// Usuários que já estavam no bot antigo (entram automaticamente na primeira execução).
const INICIAIS = ["pasocacoms", "azraeelxd", "micaelkjjk35", "k4m41"];

// Tipos de opção do Discord: 3 = texto, 4 = número, 5 = sim/não, 6 = @membro
const OPT_MEMBRO = { type: 6, name: "membro", description: "Membro do Discord (se não informar, é você)" };
const OPT_USUARIO = { type: 3, name: "usuario", description: "Ou o nome no Musicboard (musicboard.app/NOME)" };

const COMANDOS = [
  {
    name: "seguir",
    description: "Liga uma conta do Discord a um perfil do Musicboard e posta as notas no canal",
    options: [
      { type: 3, name: "usuario", description: "Nome no Musicboard (musicboard.app/NOME)", required: true },
      { type: 6, name: "membro", description: "De quem é esse perfil (se não informar, é você)" },
      { type: 5, name: "so_reviews", description: "Postar só reviews com texto, sem notas soltas (padrão: não)" },
    ],
  },
  { name: "parar", description: "Para de postar as notas de alguém", options: [OPT_MEMBRO, OPT_USUARIO] },
  { name: "lista", description: "Mostra quem o bot está seguindo" },
  { name: "ajuda", description: "Explica o que o bot faz e como usar cada comando" },
  { name: "ultima", description: "Mostra a nota/review mais recente de alguém", options: [OPT_MEMBRO, OPT_USUARIO] },
  {
    name: "musicas",
    description: "Mostra as últimas notas que alguém deu no Musicboard",
    options: [
      OPT_MEMBRO,
      OPT_USUARIO,
      { type: 4, name: "quantidade", description: "Quantas mostrar (1 a 15, padrão 10)", min_value: 1, max_value: 15 },
    ],
  },
];

const AJUDA = {
  color: COR,
  title: "🎵 Como usar o bot do Musicboard",
  description:
    "Eu acompanho os perfis do **Musicboard** da galera e posto aqui no canal toda nota ou review nova que alguém dá, " +
    "com capa, estrelas e o texto da review. Confiro a cada ~5 minutos.\n\n" +
    "Nos comandos, `membro` é um **@ do Discord** e `usuario` é o **nome no Musicboard** " +
    "(o que aparece em musicboard.app/**NOME**). Se não informar nenhum dos dois, o comando usa **você**.",
  fields: [
    {
      name: "🚀 Primeiro passo",
      value: "`/seguir usuario:SEU_NOME`\nLiga sua conta do Discord ao seu perfil do Musicboard e começa a postar suas notas novas.\n" +
        "Pra ligar outra pessoa: `/seguir usuario:NOME membro:@pessoa`\nSó quer reviews com texto? Use `so_reviews:True`.",
    },
    { name: "🎧 /musicas", value: "Mostra as últimas notas de alguém.\nEx: `/musicas membro:@pessoa quantidade:5`" },
    { name: "⭐ /ultima", value: "Mostra a nota ou review mais recente, com capa.\nEx: `/ultima membro:@pessoa`" },
    { name: "📋 /lista", value: "Mostra quem estou seguindo e de quem é cada perfil." },
    { name: "🛑 /parar", value: "Para de postar as notas de alguém.\nEx: `/parar` (você) ou `/parar membro:@pessoa`" },
  ],
  footer: { text: "📝 nas listas = a nota tem review escrita · ★ = 1 estrela, ½ = meia" },
};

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
          await postarWebhook(env, {
            content: cfg.discord ? `<@${cfg.discord}>` : undefined,
            embeds: [montarEmbed(nota, review, cfg.perfil)],
            allowed_mentions: { parse: [] }, // mostra a @menção sem notificar
          });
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
  const msg = typeof corpo === "string" ? { content: corpo } : corpo;
  msg.allowed_mentions = { parse: [] }; // mostra @menções sem notificar ninguém
  await fetch(`https://discord.com/api/v10/webhooks/${env.DISCORD_APP_ID}/${inter.token}/messages/@original`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(msg),
  });
}

// Descobre de qual perfil do Musicboard o comando está falando:
// opção "usuario" > opção "membro" (@Discord) > quem usou o comando.
async function resolverAlvo(inter, seguidos) {
  const nome = limparNome(opcao(inter, "usuario"));
  if (nome) return { nome };
  const membro = opcao(inter, "membro");
  const id = membro || inter.member?.user?.id || inter.user?.id;
  const achado = Object.entries(seguidos).find(([, c]) => c.discord === id);
  if (achado) return { nome: achado[0], discord: id };
  return {
    erro: membro
      ? `<@${id}> ainda não ligou a conta do Musicboard. Peça pra usar \`/seguir usuario:NOME\`.`
      : "Você ainda não ligou sua conta do Musicboard. Use `/seguir usuario:SEU_NOME` (o nome de musicboard.app/NOME).",
  };
}

function quando(iso) {
  const t = Math.floor(new Date(iso).getTime() / 1000);
  return Number.isFinite(t) ? `<t:${t}:R>` : "";
}

function linhaNota(n) {
  const c = n.content || {};
  const titulo = c.type === "artist" ? c.name : c.title;
  const artista = c.type === "artist" ? "" : c.artist?.name;
  const link = SITE + (c.url_slug || "");
  return (
    `${estrelas(n.rating).split("  ")[0]} **[${titulo || "?"}](${link})**` +
    (artista ? ` — ${artista}` : "") +
    ` · ${TIPOS[c.type] || c.type || ""}` +
    (n.review_uid ? " · 📝" : "") +
    ` · ${quando(n.created_at)}`
  );
}

async function executar(env, inter) {
  const cmd = inter.data.name;
  const quem = inter.member?.user?.id || inter.user?.id;
  const seguidos = await lerSeguidos(env);

  if (cmd === "seguir") {
    const nome = limparNome(opcao(inter, "usuario"));
    const dono = opcao(inter, "membro") || quem;
    const soReviews = opcao(inter, "so_reviews") === true;
    const u = nome && (await acharUsuario(nome));
    if (!u) return responder(env, inter, `Não achei **${nome || "?"}** no Musicboard. Use o nome que aparece em musicboard.app/NOME.`);
    const chave = u.username.toLowerCase();
    if (!seguidos[chave] && Object.keys(seguidos).length >= MAX_USUARIOS)
      return responder(env, inter, `O bot já está seguindo o máximo de ${MAX_USUARIOS} pessoas.`);
    // Uma conta do Discord fica ligada a um perfil só.
    for (const c of Object.values(seguidos)) if (c.discord === dono) delete c.discord;
    const ult = seguidos[chave]?.ultimo ? null : await notasDe(u.uid, 1);
    seguidos[chave] = {
      ...seguidos[chave],
      uid: u.uid,
      ultimo: seguidos[chave]?.ultimo || ult?.[0]?.created_at || "1970",
      notas: !soReviews,
      perfil: perfilResumido(u),
      discord: dono,
      pendente: undefined,
    };
    await salvarSeguidos(env, seguidos);
    return responder(env, inter, `Pronto! <@${dono}> ↔ **[${u.username}](${SITE}/${u.username}/)**. As próximas ${soReviews ? "reviews" : "notas e reviews"} vão aparecer no canal. 🎶`);
  }

  if (cmd === "lista") {
    const linhas = Object.entries(seguidos).map(([n, c]) => {
      const nome = c.perfil?.username || n;
      return `• [${nome}](${SITE}/${nome}/)` + (c.discord ? ` — <@${c.discord}>` : " — *sem conta do Discord ligada*") + (c.notas === false ? " (só reviews)" : "");
    });
    return responder(env, inter, linhas.length ? `**Seguindo ${linhas.length}:**\n${linhas.join("\n")}` : "Ninguém ainda. Use `/seguir`.");
  }

  const alvo = await resolverAlvo(inter, seguidos);
  if (alvo.erro) return responder(env, inter, alvo.erro);

  if (cmd === "parar") {
    if (!seguidos[alvo.nome]) return responder(env, inter, `**${alvo.nome}** não estava sendo seguido.`);
    delete seguidos[alvo.nome];
    await salvarSeguidos(env, seguidos);
    return responder(env, inter, `Parei de seguir **${alvo.nome}**.`);
  }

  const u = await acharUsuario(alvo.nome);
  if (!u) return responder(env, inter, `Não achei **${alvo.nome}** no Musicboard.`);
  const discord = alvo.discord || seguidos[alvo.nome]?.discord;

  if (cmd === "ultima") {
    const [nota] = await notasDe(u.uid, 1);
    if (!nota) return responder(env, inter, `**${u.username}** ainda não deu nenhuma nota.`);
    const review = nota.review_uid ? await mb(`/reviews/${nota.review_uid}/`) : null;
    return responder(env, inter, { content: discord ? `<@${discord}>` : "", embeds: [montarEmbed(nota, review, perfilResumido(u))] });
  }

  if (cmd === "musicas") {
    const qtd = Math.min(15, Math.max(1, Number(opcao(inter, "quantidade")) || 10));
    const notas = await notasDe(u.uid, qtd);
    if (!notas.length) return responder(env, inter, `**${u.username}** ainda não deu nenhuma nota.`);
    const embed = {
      color: COR,
      author: { name: `Últimas notas de ${u.name || u.username}`, url: `${SITE}/${u.username}/` },
      description: notas.map(linhaNota).join("\n").slice(0, 4000),
      footer: { text: "📝 = tem review escrita · Musicboard" },
    };
    const foto = u.profile_picture_small || u.profile_picture;
    if (foto) { embed.author.icon_url = foto; embed.thumbnail = { url: foto }; }
    return responder(env, inter, { content: discord ? `<@${discord}>` : "", embeds: [embed] });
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
      if (inter.data.name === "ajuda") {
        return json({ type: 4, data: { embeds: [AJUDA], flags: 64 } }); // 64 = só quem pediu vê
      }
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
