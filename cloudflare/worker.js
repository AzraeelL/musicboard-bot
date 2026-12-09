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
 *   DISCORD_WEBHOOK     (opcional, antigo) só é usado se nenhum canal for definido com /canal
 * E um KV namespace ligado com o nome KV (Bindings).
 */

const API = "https://api.musicboard.app/v2";
const SITE = "https://musicboard.app";
const COR = 0xf2c94c;
const MAX_USUARIOS = 30;     // o plano grátis permite ~50 requisições externas por execução
const ORCAMENTO = 45;
const VERSAO_COMANDOS = "8";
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
  { name: "perfil", description: "Resumo do perfil: total de notas, média e notas por estrela", options: [OPT_MEMBRO, OPT_USUARIO] },
  { name: "top", description: "Os álbuns favoritos que a pessoa fixou no perfil", options: [OPT_MEMBRO, OPT_USUARIO] },
  { name: "queroouvir", description: "A lista de \"quero ouvir\" de alguém", options: [OPT_MEMBRO, OPT_USUARIO] },
  {
    name: "comparar",
    description: "Compatibilidade musical entre duas pessoas",
    options: [
      { type: 6, name: "membro", description: "Quem comparar", required: true },
      { type: 6, name: "outro", description: "Com quem (se não informar, é você)" },
    ],
  },
  { name: "ranking", description: "Ranking da galera nos últimos 7 dias (músicas e filmes)" },
  {
    name: "letterboxd",
    description: "Liga uma conta do Discord a um perfil do Letterboxd e posta os filmes no canal",
    options: [
      { type: 3, name: "usuario", description: "Nome no Letterboxd (letterboxd.com/NOME)" },
      { type: 6, name: "membro", description: "De quem é esse perfil (se não informar, é você)" },
      { type: 5, name: "parar", description: "Parar de postar os filmes dessa pessoa" },
    ],
  },
  { name: "perfilfilmes", description: "Resumo de cinema de alguém: média, notas por estrela, década favorita", options: [
      { type: 6, name: "membro", description: "Membro do Discord (se não informar, é você)" },
      { type: 3, name: "usuario", description: "Ou o nome no Letterboxd" },
    ] },
  {
    name: "compararfilmes",
    description: "Compatibilidade de cinema entre duas pessoas",
    options: [
      { type: 6, name: "membro", description: "Quem comparar", required: true },
      { type: 6, name: "outro", description: "Com quem (se não informar, é você)" },
    ],
  },
  { name: "recomendafilme", description: "Sorteia um filme que a galera amou e você ainda não viu" },
  {
    name: "canal",
    description: "Escolhe o canal onde o bot posta músicas, filmes ou o resumo da semana",
    default_member_permissions: "16", // só quem pode gerenciar canais
    dm_permission: false,
    options: [
      {
        type: 3, name: "tipo", description: "O que vai ser postado neste canal", required: true,
        choices: [
          { name: "🎵 Músicas (Musicboard)", value: "musicas" },
          { name: "🎬 Filmes (Letterboxd)", value: "filmes" },
          { name: "📅 Resumo da semana", value: "resumo" },
        ],
      },
      { type: 5, name: "desligar", description: "Remover o canal escolhido para esse tipo" },
    ],
  },
  {
    name: "filme",
    description: "Mostra a nota de cada um da galera para um filme",
    options: [{ type: 3, name: "nome", description: "Nome do filme (pode incluir o ano)", required: true }],
  },
  {
    name: "filmes",
    description: "Mostra os últimos filmes que alguém registrou no Letterboxd",
    options: [
      { type: 6, name: "membro", description: "Membro do Discord (se não informar, é você)" },
      { type: 3, name: "usuario", description: "Ou o nome no Letterboxd" },
      { type: 4, name: "quantidade", description: "Quantos mostrar (1 a 15, padrão 10)", min_value: 1, max_value: 15 },
    ],
  },
  { name: "recomenda", description: "Sorteia um álbum que a galera amou e você ainda não avaliou" },
  {
    name: "album",
    description: "Mostra a nota de cada um da galera para um álbum",
    options: [{ type: 3, name: "nome", description: "Nome do álbum (pode incluir o artista)", required: true }],
  },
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
    "Eu acompanho os perfis do **Musicboard** e do **Letterboxd** da galera e posto aqui no canal toda nota, review ou filme novo, " +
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
    { name: "👤 /perfil · /top · /queroouvir", value: "Resumo com notas por estrela, álbuns favoritos e lista de quero ouvir.\nEx: `/perfil membro:@pessoa`" },
    { name: "💞 /comparar", value: "Compatibilidade musical entre duas pessoas, com a maior treta.\nEx: `/comparar membro:@pessoa`" },
    { name: "🏆 /ranking", value: "Quem mais avaliou nos últimos 7 dias, o mais generoso e o mais exigente." },
    { name: "💿 /album", value: "A nota de cada um da galera para um álbum.\nEx: `/album nome:Violeta Terno Rei`" },
    { name: "🎲 /recomenda", value: "Sorteia um álbum que a galera amou e você ainda não ouviu." },
    { name: "🛑 /parar", value: "Para de postar as notas de alguém.\nEx: `/parar` (você) ou `/parar membro:@pessoa`" },
    { name: "🎬 Letterboxd", value: "`/letterboxd usuario:SEU_NOME` liga seu Letterboxd e posta cada filme que você registrar. Pra parar: `/letterboxd parar:True`." },
    { name: "⚙️ Admins", value: "Use `/canal tipo:Músicas` (ou Filmes, ou Resumo) no canal onde cada coisa deve aparecer." },
    { name: "🍿 Dinâmicas de filme", value: "`/filmes` últimos filmes · `/perfilfilmes` resumo de cinema · `/compararfilmes membro:@pessoa` compatibilidade · `/filme nome:Parasita` nota de cada um · `/recomendafilme` sorteia um filme que a galera amou" },
    { name: "📅 Todo domingo às 20h", value: "Eu posto o resumo da semana no canal." },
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

// Onde cada tipo de post vai. Filmes e resumo usam o canal de músicas se não tiverem um próprio.
async function destinos(env) {
  const [musicas, filmes, resumo] = await Promise.all(["canal_musicas", "canal_filmes", "canal_resumo"].map((k) => env.KV.get(k)));
  return { musicas: musicas || "", filmes: filmes || musicas || "", resumo: resumo || musicas || "" };
}

// Posta pelo bot no canal; o webhook antigo só é usado enquanto nenhum canal foi definido.
async function postar(env, canal, payload) {
  if (canal) return postarNoCanal(env, canal, payload);
  if (env.DISCORD_WEBHOOK) return postarWebhook(env, payload);
  throw new Error("Nenhum canal definido. Use /canal no Discord.");
}

async function checar(env) {
  const seguidos = await lerSeguidos(env);
  const destino = (await destinos(env)).musicas;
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
          await postar(env, destino, {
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

// ------------------------------------------------------------------ comandos extras

const dias = (n) => new Date(Date.now() - n * 864e5).toISOString();
const media = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const nomeObra = (c) => {
  const t = c.type === "artist" ? c.name : c.title;
  const a = c.type === "artist" ? "" : c.artist?.name;
  return a ? `${t} — ${a}` : t || "?";
};
const linkObra = (c) => SITE + (c.url_slug || "");
const quemE = (nome, cfg) => (cfg?.discord ? `<@${cfg.discord}>` : `**${cfg?.perfil?.username || nome}**`);
const estrelasCurtas = (n) => estrelas(n).split("  ")[0];
const ativos = (seguidos) => Object.entries(seguidos).filter(([, c]) => c.uid && !c.pendente);

// Notas dos últimos N dias de cada pessoa seguida.
async function notasRecentesDaGalera(seguidos, nDias = 7, limite = 30) {
  const desde = dias(nDias);
  const lista = await Promise.all(
    ativos(seguidos).map(async ([nome, cfg]) => {
      try {
        const notas = (await notasDe(cfg.uid, limite)).filter((n) => n.created_at >= desde);
        return { nome, cfg, notas };
      } catch {
        return { nome, cfg, notas: [] };
      }
    })
  );
  return lista;
}

function montarRanking(galera, titulo) {
  const comNotas = galera.filter((g) => g.notas.length);
  if (!comNotas.length) return null;
  const linhas = [...comNotas]
    .sort((a, b) => b.notas.length - a.notas.length)
    .map((g, i) => {
      const m = media(g.notas.map((n) => n.rating || 0));
      const medalha = ["🥇", "🥈", "🥉"][i] || `**${i + 1}.**`;
      return `${medalha} ${quemE(g.nome, g.cfg)} — **${g.notas.length}** nota${g.notas.length > 1 ? "s" : ""} · média ${estrelasCurtas(Math.round(m))} (${(m / 2).toFixed(1)})`;
    });

  const fields = [];
  const elegiveis = comNotas.filter((g) => g.notas.length >= 3);
  if (elegiveis.length >= 2) {
    const porMedia = [...elegiveis].sort((a, b) => media(b.notas.map((n) => n.rating)) - media(a.notas.map((n) => n.rating)));
    fields.push({ name: "😇 Mais generoso", value: quemE(porMedia[0].nome, porMedia[0].cfg), inline: true });
    const ex = porMedia.at(-1);
    fields.push({ name: "🧐 Mais exigente", value: quemE(ex.nome, ex.cfg), inline: true });
  }
  const todas = comNotas.flatMap((g) => g.notas.map((n) => ({ ...n, g })));
  const top = todas.filter((n) => n.rating >= 10 && n.content?.type === "album").slice(0, 5);
  if (top.length)
    fields.push({ name: "🔥 Notas 5★ em álbuns", value: top.map((n) => `[${nomeObra(n.content)}](${linkObra(n.content)}) — ${quemE(n.g.nome, n.g.cfg)}`).join("\n").slice(0, 1024) });

  return {
    color: COR,
    title: titulo,
    description: `**${todas.length}** notas da galera\n\n` + linhas.join("\n"),
    fields,
    footer: { text: "Musicboard" },
  };
}

async function rankingCompleto(env, seguidos, titulo) {
  const [galera, filmes] = await Promise.all([notasRecentesDaGalera(seguidos), campoFilmesDaSemana(env).catch(() => null)]);
  let embed = montarRanking(galera, titulo);
  if (!embed && !filmes) return null;
  if (!embed) embed = { color: COR, title: titulo, description: "Ninguém deu nota no Musicboard nesses 7 dias.", fields: [], footer: { text: "Musicboard · Letterboxd" } };
  if (filmes) { embed.fields.push(filmes); embed.footer = { text: "Musicboard · Letterboxd" }; }
  return embed;
}

async function cmdRanking(env, inter, seguidos) {
  const embed = await rankingCompleto(env, seguidos, "🏆 Ranking da semana (últimos 7 dias)");
  return responder(env, inter, embed ? { embeds: [embed] } : "Ninguém deu nota nem assistiu filme nos últimos 7 dias. 😴");
}

async function resumoSemanal(env, seguidos) {
  // Domingo às 20h (horário de Brasília = 23h UTC), uma vez por semana.
  const agora = new Date();
  if (agora.getUTCDay() !== 0 || agora.getUTCHours() !== 23) return;
  const marca = agora.toISOString().slice(0, 10);
  if ((await env.KV.get("resumo")) === marca) return;
  await env.KV.put("resumo", marca);
  const embed = await rankingCompleto(env, seguidos, "📅 Resumo da semana");
  if (embed) await postar(env, (await destinos(env)).resumo, { embeds: [embed], allowed_mentions: { parse: [] } });
}

async function cmdRecomenda(env, inter, seguidos) {
  const quem = inter.member?.user?.id || inter.user?.id;
  const eu = Object.entries(seguidos).find(([, c]) => c.discord === quem)?.[1];
  const galera = await notasRecentesDaGalera(
    Object.fromEntries(Object.entries(seguidos).filter(([, c]) => c !== eu)), 60, 40
  );
  const vistos = new Set();
  const candidatos = [];
  for (const g of galera)
    for (const n of g.notas)
      if (n.rating >= 9 && n.content?.type === "album" && !vistos.has(n.content.id)) {
        vistos.add(n.content.id);
        candidatos.push({ n, g });
      }
  candidatos.sort(() => Math.random() - 0.5);

  for (const { n, g } of candidatos.slice(0, 6)) {
    if (eu) {
      const ja = await mb("/ratings/", { creator: eu.uid, content_id: n.content.id, limit: 1 });
      if (ja?.count) continue; // você já avaliou esse
    }
    const c = n.content;
    const embed = {
      color: COR,
      title: nomeObra(c).slice(0, 256),
      url: linkObra(c),
      description: `${quemE(g.nome, g.cfg)} deu **${estrelas(n.rating)}** ${quando(n.created_at)}.` + (eu ? "\nE você ainda não avaliou. Bora ouvir? 🎧" : ""),
      author: { name: "🎲 Recomendação da galera" },
      footer: { text: "Musicboard" },
    };
    const capa = c.cover_medium || c.cover;
    if (capa) embed.thumbnail = { url: capa };
    return responder(env, inter, { embeds: [embed] });
  }
  return responder(env, inter, "Não achei nenhum álbum com 4,5★ ou mais da galera nos últimos 60 dias que você ainda não tenha avaliado.");
}

async function cmdComparar(env, inter, seguidos) {
  const quem = inter.member?.user?.id || inter.user?.id;
  const ids = [opcao(inter, "membro"), opcao(inter, "outro") || quem];
  if (ids[0] === ids[1]) return responder(env, inter, "Escolha duas pessoas diferentes. 😅");
  const pessoas = ids.map((id) => Object.entries(seguidos).find(([, c]) => c.discord === id));
  const falta = ids.find((id, i) => !pessoas[i]);
  if (falta) return responder(env, inter, `<@${falta}> ainda não ligou a conta do Musicboard. Use \`/seguir usuario:NOME\`.`);

  const LIM = 150;
  const [na, nb] = await Promise.all(pessoas.map(([, c]) => notasDe(c.uid, LIM)));
  const mapaB = new Map(nb.map((n) => [n.content?.uid, n]));
  const pares = na.filter((n) => n.rating && mapaB.get(n.content?.uid)?.rating).map((n) => [n, mapaB.get(n.content.uid)]);
  const [A, B] = pessoas.map(([nome, c]) => quemE(nome, c));
  if (!pares.length)
    return responder(env, inter, `${A} e ${B} não avaliaram nada em comum (olhando as últimas ${LIM} notas de cada). 🤷`);

  const difs = pares.map(([a, b]) => Math.abs(a.rating - b.rating));
  const compat = Math.round(100 - (media(difs) / 9) * 100);
  const treta = pares[difs.indexOf(Math.max(...difs))];
  const amam = pares.filter(([a, b]) => a.rating >= 8 && b.rating >= 8).sort((x, y) => y[0].rating + y[1].rating - x[0].rating - x[1].rating).slice(0, 3);
  const emoji = compat >= 85 ? "💞" : compat >= 70 ? "🤝" : compat >= 50 ? "😐" : "⚔️";

  const fields = [];
  if (Math.max(...difs) >= 3)
    fields.push({ name: "⚔️ Maior treta", value: `[${nomeObra(treta[0].content)}](${linkObra(treta[0].content)})\n${A} ${estrelasCurtas(treta[0].rating)} vs ${B} ${estrelasCurtas(treta[1].rating)}` });
  if (amam.length)
    fields.push({ name: "❤️ Os dois amam", value: amam.map(([a]) => `[${nomeObra(a.content)}](${linkObra(a.content)})`).join("\n").slice(0, 1024) });

  return responder(env, inter, {
    embeds: [{
      color: COR,
      title: `${emoji} Compatibilidade musical: ${compat}%`,
      description: `${A} × ${B}\n**${pares.length}** coisa${pares.length > 1 ? "s" : ""} avaliada${pares.length > 1 ? "s" : ""} pelos dois · diferença média de ${(media(difs) / 2).toFixed(1)}★`,
      fields,
      footer: { text: `Baseado nas últimas ${LIM} notas de cada · Musicboard` },
    }],
  });
}

async function cmdAlbum(env, inter, seguidos) {
  const busca = String(opcao(inter, "nome") || "").trim();
  const sem = (t) => String(t || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  const palavras = sem(busca).split(/\s+/).filter(Boolean);
  // Tenta o texto todo; se não achar (ex.: tem o artista junto), vai tirando palavras do fim.
  let res = [];
  for (let n = palavras.length; n >= 1 && !res.length && palavras.length - n < 3; n--) {
    res = (await mb("/albums/", { search: palavras.slice(0, n).join(" "), limit: 15 }))?.results || [];
  }
  if (!res.length) return responder(env, inter, `Não achei nenhum álbum com **${busca}** no Musicboard.`);
  const pontos = (a) => {
    const txt = sem(`${a.title} ${a.artist?.name}`);
    return palavras.filter((p) => txt.includes(p)).length * 10 + (sem(a.title) === sem(busca) ? 5 : 0) + Math.min(4, (a.ratings_count || 0) / 500);
  };
  const album = [...res].sort((a, b) => pontos(b) - pontos(a))[0];

  const notas = await Promise.all(
    ativos(seguidos).map(async ([nome, cfg]) => {
      try {
        const r = (await mb("/ratings/", { creator: cfg.uid, content_id: album.id, limit: 1 }))?.results?.[0];
        return r?.rating ? { nome, cfg, r } : null;
      } catch {
        return null;
      }
    })
  );
  const deram = notas.filter(Boolean).sort((a, b) => b.r.rating - a.r.rating);
  const embed = {
    color: COR,
    title: nomeObra(album).slice(0, 256),
    url: linkObra(album),
    footer: { text: "📝 = escreveu review · Musicboard" },
  };
  const capa = album.cover_medium || album.cover;
  if (capa) embed.thumbnail = { url: capa };
  if (!deram.length) {
    embed.description = "Ninguém da galera avaliou esse álbum ainda. Seja o primeiro! 👀";
  } else {
    const m = media(deram.map((d) => d.r.rating));
    embed.description =
      `**Média da galera: ${estrelasCurtas(Math.round(m))} (${(m / 2).toFixed(1)})** · ${deram.length} nota${deram.length > 1 ? "s" : ""}\n\n` +
      deram.map((d) => `${estrelasCurtas(d.r.rating)} ${quemE(d.nome, d.cfg)}${d.r.review_uid ? " · 📝" : ""}`).join("\n");
  }
  if (res.length > 1) embed.footer.text = "📝 = escreveu review · Não era esse? Inclua o nome do artista · Musicboard";
  return responder(env, inter, { embeds: [embed] });
}

async function cmdPerfil(env, inter, u, discord) {
  const contar = async (extra) => (await mb("/ratings/", { creator: u.uid, limit: 1, ...extra }))?.count || 0;
  const [total, reviews, ...porNota] = await Promise.all([
    contar({}),
    mb("/reviews/", { creator: u.uid, limit: 1 }).then((d) => d?.count || 0),
    ...Array.from({ length: 10 }, (_, i) => contar({ rating: i + 1 })),
  ]);
  const comNota = porNota.reduce((a, b) => a + b, 0);
  const m = comNota ? porNota.reduce((s, c, i) => s + c * (i + 1), 0) / comNota : 0;
  const maior = Math.max(...porNota, 1);
  const barras = porNota
    .map((c, i) => ({ c, n: i + 1 }))
    .reverse()
    .filter((x) => x.n % 2 === 0 || x.c) // sempre mostra as estrelas inteiras; meias só se tiver
    .map(({ c, n }) => `\`${(n / 2).toFixed(1)}★\` ${"█".repeat(Math.round((c / maior) * 12)) || "▏"} ${c}`)
    .join("\n");

  const embed = {
    color: COR,
    author: { name: `Perfil de ${u.name || u.username}`, url: `${SITE}/${u.username}/` },
    description: (discord ? `<@${discord}>\n` : "") + barras,
    fields: [
      { name: "Notas", value: String(total), inline: true },
      { name: "Reviews", value: String(reviews), inline: true },
      { name: "Média", value: comNota ? `${estrelasCurtas(Math.round(m))} (${(m / 2).toFixed(2)})` : "—", inline: true },
    ],
    footer: { text: "Musicboard" },
  };
  const foto = u.profile_picture_medium || u.profile_picture_small || u.profile_picture;
  if (foto) embed.thumbnail = { url: foto };
  return responder(env, inter, { embeds: [embed] });
}

async function cmdTop(env, inter, u, discord) {
  const favs = ((await mb("/favorite_albums/", { creator: u.uid, limit: 20 }))?.results || []).sort((a, b) => a.priority - b.priority);
  if (!favs.length) return responder(env, inter, `**${u.username}** ainda não escolheu álbuns favoritos no perfil do Musicboard.`);
  const embed = {
    color: COR,
    author: { name: `Álbuns favoritos de ${u.name || u.username}`, url: `${SITE}/${u.username}/` },
    description: (discord ? `<@${discord}>\n\n` : "") + favs.map((f, i) => `**${i + 1}.** [${nomeObra(f.album)}](${linkObra(f.album)})`).join("\n"),
    footer: { text: "Musicboard" },
  };
  const capa = favs[0].album?.cover_medium || favs[0].album?.cover;
  if (capa) embed.thumbnail = { url: capa };
  return responder(env, inter, { embeds: [embed] });
}

async function cmdQueroOuvir(env, inter, u, discord) {
  const d = await mb("/wants/", { creator: u.uid, limit: 10 });
  const itens = d?.results || [];
  if (!itens.length) return responder(env, inter, `A lista de "quero ouvir" de **${u.username}** está vazia.`);
  const embed = {
    color: COR,
    author: { name: `Quero ouvir — ${u.name || u.username}`, url: `${SITE}/${u.username}/` },
    description: (discord ? `<@${discord}>\n\n` : "") + itens.map((w) => `• [${nomeObra(w.content || {})}](${linkObra(w.content || {})})`).join("\n"),
    footer: { text: d.count > itens.length ? `Mostrando ${itens.length} de ${d.count} · Musicboard` : "Musicboard" },
  };
  const capa = itens[0].content?.cover_medium || itens[0].content?.cover;
  if (capa) embed.thumbnail = { url: capa };
  return responder(env, inter, { embeds: [embed] });
}

// ------------------------------------------------------------------ Letterboxd (feed RSS público)

const LB = "https://letterboxd.com";
const COR_LB = 0xff8000;

function tagXml(xml, nome) {
  const m = xml.match(new RegExp(`<${nome}[^>]*>([\\s\\S]*?)</${nome}>`));
  if (!m) return "";
  return m[1].replace(/^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/, "$1").trim();
}

function textoHtml(html) {
  return html
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p>\s*<p>/gi, "\n\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&quot;/g, '"').replace(/&apos;|&#039;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&")
    .trim();
}

// Lê o feed e devolve as entradas do diário (ignora listas), da mais nova pra mais velha.
async function feedLetterboxd(usuario) {
  const r = await fetch(`${LB}/${encodeURIComponent(usuario)}/rss/`, {
    headers: { "User-Agent": "Mozilla/5.0 (compatible; musicboard-discord-bot)", Accept: "application/rss+xml, application/xml" },
  });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`Letterboxd respondeu ${r.status}`);
  const xml = await r.text();
  const nomeCanal = textoHtml(tagXml(xml.split("<item>")[0], "title")).replace(/^Letterboxd - /, "");
  const itens = xml.split("<item>").slice(1).map((pedaco) => {
    const it = pedaco.split("</item>")[0];
    const guid = tagXml(it, "guid");
    const desc = tagXml(it, "description");
    const titulo = textoHtml(tagXml(it, "title"));
    let texto = textoHtml(desc.replace(/<p>\s*<img[^>]*>\s*<\/p>/i, ""));
    if (/^Watched on /i.test(texto) || /^Rewatched on /i.test(texto)) texto = "";
    const nota = parseFloat(tagXml(it, "letterboxd:memberRating"));
    return {
      guid,
      tipo: guid.includes("-list-") ? "lista" : guid.includes("-review-") ? "review" : "watch",
      link: tagXml(it, "link"),
      publicado: new Date(tagXml(it, "pubDate")).toISOString(),
      assistido: tagXml(it, "letterboxd:watchedDate"),
      filme: textoHtml(tagXml(it, "letterboxd:filmTitle")) || titulo,
      ano: tagXml(it, "letterboxd:filmYear"),
      nota: Number.isFinite(nota) ? Math.round(nota * 2) : null, // mesma escala do Musicboard (1 a 10)
      curtiu: tagXml(it, "letterboxd:memberLike") === "Yes",
      rewatch: tagXml(it, "letterboxd:rewatch") === "Yes",
      spoiler: /\(contains spoilers\)/i.test(titulo),
      poster: (desc.match(/<img[^>]+src="([^"]+)"/i) || [])[1] || null,
      tmdb: tagXml(it, "tmdb:movieId") || null,
      texto,
    };
  });
  return { nome: nomeCanal || usuario, itens: itens.filter((i) => i.tipo !== "lista") };
}

function embedFilme(e, conta, dono) {
  const acao = e.tipo === "review" ? "escreveu uma review de" : e.rewatch ? "reassistiu" : "assistiu";
  let desc = e.nota ? `**${estrelas(e.nota)}**` : "*sem nota*";
  if (e.curtiu) desc += "  ·  ❤️";
  if (e.rewatch) desc += "  ·  🔁 rewatch";
  if (e.texto) {
    let t = e.texto.length > 3000 ? e.texto.slice(0, 3000).trimEnd() + `… [continuar lendo](${e.link})` : e.texto;
    if (e.spoiler) t = `⚠️ **Contém spoilers**\n||${t.replace(/\|\|/g, "")}||`;
    desc += `\n\n${t}`;
  }
  const embed = {
    color: COR_LB,
    title: `${e.filme}${e.ano ? ` (${e.ano})` : ""}`.slice(0, 256),
    url: e.link,
    description: desc,
    author: { name: `${conta.nome || conta.usuario} ${acao}`, url: `${LB}/${conta.usuario}/` },
    footer: { text: e.assistido ? `Assistido em ${e.assistido.split("-").reverse().join("/")} · Letterboxd` : "Letterboxd" },
    timestamp: e.publicado,
  };
  if (e.poster) embed.thumbnail = { url: e.poster };
  return { content: dono ? `<@${dono}>` : undefined, embeds: [embed], allowed_mentions: { parse: [] } };
}

// Posta como o próprio bot num canal (precisa das permissões Ver canal, Enviar mensagens e Inserir links).
async function postarNoCanal(env, canal, payload) {
  for (let i = 0; i < 3; i++) {
    const r = await fetch(`https://discord.com/api/v10/channels/${canal}/messages`, {
      method: "POST",
      headers: { Authorization: `Bot ${env.DISCORD_BOT_TOKEN}`, "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (r.ok) return;
    if (r.status === 429) {
      const espera = Number((await r.json().catch(() => ({}))).retry_after || 2);
      await new Promise((res) => setTimeout(res, (espera + 0.5) * 1000));
      continue;
    }
    throw new Error(`Discord respondeu ${r.status} ao postar no canal`);
  }
}


const lerLetterboxd = async (env) => (await env.KV.get("letterboxd", "json")) || {};
const salvarLetterboxd = (env, d) => env.KV.put("letterboxd", JSON.stringify(d));

async function checarLetterboxd(env) {
  const contas = await lerLetterboxd(env);
  const canal = (await destinos(env)).filmes;
  const alterados = {};
  for (const [usuario, conta] of Object.entries(contas)) {
    try {
      const feed = await feedLetterboxd(usuario);
      if (!feed) continue;
      const novas = feed.itens.filter((e) => e.publicado > conta.ultimo).reverse();
      for (const e of novas.slice(0, 5)) {
        await postar(env, canal, embedFilme(e, conta, conta.discord));
        alterados[usuario] = e.publicado;
      }
      if (novas.length > 5) alterados[usuario] = novas.at(-1).publicado; // não despeja um monte de uma vez
    } catch (e) {
      console.log(`Letterboxd ${usuario}: ${e}`);
    }
  }
  if (Object.keys(alterados).length) {
    const atual = await lerLetterboxd(env); // relê pra não perder comandos feitos no meio-tempo
    for (const [u, ult] of Object.entries(alterados)) if (atual[u]) atual[u].ultimo = ult;
    await salvarLetterboxd(env, atual);
  }
}

function resolverLetterboxd(inter, contas) {
  const nome = String(opcao(inter, "usuario") || "").trim().replace(/^@/, "").replace(/^https?:\/\/(www\.)?letterboxd\.com\//, "").replace(/\/.*$/, "").toLowerCase();
  if (nome) return { usuario: nome, conta: contas[nome] };
  const membro = opcao(inter, "membro");
  const id = membro || inter.member?.user?.id || inter.user?.id;
  const achado = Object.entries(contas).find(([, c]) => c.discord === id);
  if (achado) return { usuario: achado[0], conta: achado[1] };
  return {
    erro: membro
      ? `<@${id}> ainda não ligou o Letterboxd. Peça pra usar \`/letterboxd usuario:NOME\`.`
      : "Você ainda não ligou seu Letterboxd. Use `/letterboxd usuario:SEU_NOME` (o nome de letterboxd.com/NOME).",
  };
}

async function cmdLetterboxd(env, inter) {
  const quem = inter.member?.user?.id || inter.user?.id;
  const contas = await lerLetterboxd(env);
  const usuario = String(opcao(inter, "usuario") || "").trim().replace(/^@/, "").replace(/^https?:\/\/(www\.)?letterboxd\.com\//, "").replace(/\/.*$/, "").toLowerCase();

  if (opcao(inter, "parar") === true) {
    const alvo = usuario || Object.entries(contas).find(([, c]) => c.discord === (opcao(inter, "membro") || quem))?.[0];
    if (!alvo || !contas[alvo]) return responder(env, inter, "Esse Letterboxd não estava sendo seguido.");
    delete contas[alvo];
    await salvarLetterboxd(env, contas);
    return responder(env, inter, `Parei de postar os filmes de **${alvo}**.`);
  }

  if (!usuario) return responder(env, inter, "Informe o nome no Letterboxd: `/letterboxd usuario:NOME` (o que aparece em letterboxd.com/NOME).");
  const dono = opcao(inter, "membro") || quem;
  let feed;
  try {
    feed = await feedLetterboxd(usuario);
  } catch (e) {
    return responder(env, inter, `Não consegui acessar o Letterboxd agora (${e.message}). Tente de novo daqui a pouco.`);
  }
  if (!feed) return responder(env, inter, `Não achei **${usuario}** no Letterboxd. Use o nome que aparece em letterboxd.com/NOME.`);
  for (const c of Object.values(contas)) if (c.discord === dono) delete c.discord;
  contas[usuario] = {
    usuario,
    nome: feed.nome,
    discord: dono,
    ultimo: contas[usuario]?.ultimo || feed.itens[0]?.publicado || "1970",
  };
  await salvarLetterboxd(env, contas);
  return responder(env, inter, `Pronto! <@${dono}> ↔ **[${usuario}](${LB}/${usuario}/)** no Letterboxd. Os próximos filmes vão aparecer no canal. 🎬`);
}

async function cmdFilmes(env, inter) {
  const contas = await lerLetterboxd(env);
  const alvo = resolverLetterboxd(inter, contas);
  if (alvo.erro) return responder(env, inter, alvo.erro);
  let feed;
  try {
    feed = await feedLetterboxd(alvo.usuario);
  } catch (e) {
    return responder(env, inter, `Não consegui acessar o Letterboxd agora (${e.message}).`);
  }
  if (!feed) return responder(env, inter, `Não achei **${alvo.usuario}** no Letterboxd.`);
  if (!feed.itens.length) return responder(env, inter, `**${alvo.usuario}** ainda não registrou nenhum filme no diário.`);
  const qtd = Math.min(15, Math.max(1, Number(opcao(inter, "quantidade")) || 10));
  const linhas = feed.itens.slice(0, qtd).map((e) =>
    `${e.nota ? estrelasCurtas(e.nota) : "—"}${e.curtiu ? " ❤️" : ""} **[${e.filme}${e.ano ? ` (${e.ano})` : ""}](${e.link})**` +
    (e.tipo === "review" ? " · 📝" : "") + (e.rewatch ? " · 🔁" : "") + ` · ${quando(e.publicado)}`
  );
  const dono = alvo.conta?.discord;
  const embed = {
    color: COR_LB,
    author: { name: `Últimos filmes de ${feed.nome}`, url: `${LB}/${alvo.usuario}/films/diary/` },
    description: linhas.join("\n").slice(0, 4000),
    footer: { text: "📝 = review · ❤️ = curtiu · 🔁 = rewatch · Letterboxd" },
  };
  if (feed.itens[0].poster) embed.thumbnail = { url: feed.itens[0].poster };
  return responder(env, inter, { content: dono ? `<@${dono}>` : "", embeds: [embed] });
}

// Campo extra do /ranking e do resumo: quem mais assistiu filmes na semana.
async function campoFilmesDaSemana(env) {
  const contas = Object.entries(await lerLetterboxd(env));
  if (!contas.length) return null;
  const desde = dias(7);
  const res = await Promise.all(
    contas.map(async ([usuario, c]) => {
      try {
        const f = await feedLetterboxd(usuario);
        return { usuario, c, filmes: (f?.itens || []).filter((e) => e.publicado >= desde) };
      } catch {
        return { usuario, c, filmes: [] };
      }
    })
  );
  const com = res.filter((r) => r.filmes.length).sort((a, b) => b.filmes.length - a.filmes.length);
  if (!com.length) return null;
  return {
    name: "🎬 Filmes da semana (Letterboxd)",
    value: com
      .map((r, i) => {
        const melhor = [...r.filmes].sort((a, b) => (b.nota || 0) - (a.nota || 0))[0];
        return `${["🥇", "🥈", "🥉"][i] || `**${i + 1}.**`} ${r.c.discord ? `<@${r.c.discord}>` : `**${r.usuario}**`} — **${r.filmes.length}** filme${r.filmes.length > 1 ? "s" : ""}` +
          (melhor?.nota ? ` · melhor: [${melhor.filme}](${melhor.link}) ${estrelasCurtas(melhor.nota)}` : "");
      })
      .join("\n")
      .slice(0, 1024),
  };
}

// ------------------------------------------------------------------ Letterboxd: dinâmicas

const chaveFilme = (e) => e.tmdb || `${e.filme}|${e.ano}`.toLowerCase();
const nomeFilme = (e) => `${e.filme}${e.ano ? ` (${e.ano})` : ""}`;
const paginaFilme = (e) => e.link.replace(/letterboxd\.com\/[^/]+\/film\/([^/]+)\/.*$/, "letterboxd.com/film/$1/");
const quemLb = (usuario, c) => (c?.discord ? `<@${c.discord}>` : `**${usuario}**`);

async function feedsDaGalera(env, contas) {
  return Promise.all(
    Object.entries(contas).map(async ([usuario, c]) => {
      try {
        return { usuario, c, itens: (await feedLetterboxd(usuario))?.itens || [] };
      } catch {
        return { usuario, c, itens: [] };
      }
    })
  );
}

async function cmdPerfilFilmes(env, inter) {
  const contas = await lerLetterboxd(env);
  const alvo = resolverLetterboxd(inter, contas);
  if (alvo.erro) return responder(env, inter, alvo.erro);
  const feed = await feedLetterboxd(alvo.usuario).catch((e) => ({ erro: e.message }));
  if (feed?.erro) return responder(env, inter, `Não consegui acessar o Letterboxd agora (${feed.erro}).`);
  if (!feed) return responder(env, inter, `Não achei **${alvo.usuario}** no Letterboxd.`);
  const it = feed.itens;
  if (!it.length) return responder(env, inter, `**${alvo.usuario}** ainda não registrou nenhum filme no diário.`);

  const comNota = it.filter((e) => e.nota);
  const m = media(comNota.map((e) => e.nota));
  const porNota = Array.from({ length: 10 }, (_, i) => comNota.filter((e) => e.nota === i + 1).length);
  const maior = Math.max(...porNota, 1);
  const barras = porNota
    .map((c, i) => ({ c, n: i + 1 }))
    .reverse()
    .filter((x) => x.n % 2 === 0 || x.c)
    .map(({ c, n }) => `\`${(n / 2).toFixed(1)}★\` ${"█".repeat(Math.round((c / maior) * 12)) || "▏"} ${c}`)
    .join("\n");
  const decadas = {};
  for (const e of it) if (e.ano) decadas[`${String(e.ano).slice(0, 3)}0`] = (decadas[`${String(e.ano).slice(0, 3)}0`] || 0) + 1;
  const decada = Object.entries(decadas).sort((a, b) => b[1] - a[1])[0];
  const melhores = [...comNota].sort((a, b) => b.nota - a.nota || (b.curtiu ? 1 : 0) - (a.curtiu ? 1 : 0)).slice(0, 3);
  const desde = it.at(-1).publicado;

  const embed = {
    color: COR_LB,
    author: { name: `Perfil de cinema — ${feed.nome}`, url: `${LB}/${alvo.usuario}/` },
    description: (alvo.conta?.discord ? `<@${alvo.conta.discord}>\n` : "") + (comNota.length ? barras : "*Nenhuma nota nos filmes recentes.*"),
    fields: [
      { name: "Filmes", value: String(it.length), inline: true },
      { name: "Média", value: comNota.length ? `${estrelasCurtas(Math.round(m))} (${(m / 2).toFixed(2)})` : "—", inline: true },
      { name: "Reviews", value: String(it.filter((e) => e.tipo === "review").length), inline: true },
      { name: "❤️ Curtidos", value: String(it.filter((e) => e.curtiu).length), inline: true },
      { name: "🔁 Rewatches", value: String(it.filter((e) => e.rewatch).length), inline: true },
      { name: "📅 Década favorita", value: decada ? `Anos ${decada[0].slice(2)} (${decada[1]})` : "—", inline: true },
    ],
    footer: { text: `Baseado nos ${it.length} registros mais recentes do diário · Letterboxd` },
    timestamp: desde,
  };
  if (melhores.length) embed.fields.push({ name: "🏆 Mais bem avaliados", value: melhores.map((e) => `${estrelasCurtas(e.nota)}${e.curtiu ? " ❤️" : ""} [${nomeFilme(e)}](${e.link})`).join("\n") });
  if (it[0].poster) embed.thumbnail = { url: it[0].poster };
  return responder(env, inter, { embeds: [embed] });
}

async function cmdCompararFilmes(env, inter) {
  const quem = inter.member?.user?.id || inter.user?.id;
  const contas = await lerLetterboxd(env);
  const ids = [opcao(inter, "membro"), opcao(inter, "outro") || quem];
  if (ids[0] === ids[1]) return responder(env, inter, "Escolha duas pessoas diferentes. 😅");
  const pessoas = ids.map((id) => Object.entries(contas).find(([, c]) => c.discord === id));
  const falta = ids.find((id, i) => !pessoas[i]);
  if (falta) return responder(env, inter, `<@${falta}> ainda não ligou o Letterboxd. Use \`/letterboxd usuario:NOME\`.`);

  const [fa, fb] = await Promise.all(pessoas.map(([u]) => feedLetterboxd(u).catch(() => null)));
  if (!fa || !fb) return responder(env, inter, "Não consegui acessar o Letterboxd agora. Tente de novo daqui a pouco.");
  const [A, B] = pessoas.map(([u, c]) => quemLb(u, c));
  const mapaB = new Map(fb.itens.map((e) => [chaveFilme(e), e]));
  const comuns = fa.itens.filter((e) => mapaB.has(chaveFilme(e))).map((e) => [e, mapaB.get(chaveFilme(e))]);
  // um filme pode aparecer duas vezes (rewatch): fica só um par por filme
  const vistos = new Set();
  const unicos = comuns.filter(([e]) => !vistos.has(chaveFilme(e)) && vistos.add(chaveFilme(e)));
  if (!unicos.length)
    return responder(env, inter, `${A} e ${B} não assistiram nenhum filme em comum nos diários recentes. 🍿`);

  const comNota = unicos.filter(([a, b]) => a.nota && b.nota);
  const fields = [];
  let titulo = `🎬 ${unicos.length} filme${unicos.length > 1 ? "s" : ""} em comum`;
  let descricao = `${A} × ${B}`;
  if (comNota.length) {
    const difs = comNota.map(([a, b]) => Math.abs(a.nota - b.nota));
    const compat = Math.round(100 - (media(difs) / 9) * 100);
    const emoji = compat >= 85 ? "💞" : compat >= 70 ? "🤝" : compat >= 50 ? "😐" : "⚔️";
    titulo = `${emoji} Compatibilidade de cinema: ${compat}%`;
    descricao += `\n**${unicos.length}** filme${unicos.length > 1 ? "s" : ""} em comum · diferença média de ${(media(difs) / 2).toFixed(1)}★`;
    const treta = comNota[difs.indexOf(Math.max(...difs))];
    if (Math.max(...difs) >= 3)
      fields.push({ name: "⚔️ Maior treta", value: `[${nomeFilme(treta[0])}](${paginaFilme(treta[0])})\n${A} ${estrelasCurtas(treta[0].nota)} vs ${B} ${estrelasCurtas(treta[1].nota)}` });
  }
  const amam = unicos.filter(([a, b]) => (a.nota >= 8 || a.curtiu) && (b.nota >= 8 || b.curtiu)).slice(0, 4);
  if (amam.length) fields.push({ name: "❤️ Os dois amaram", value: amam.map(([a]) => `[${nomeFilme(a)}](${paginaFilme(a)})`).join("\n") });
  else fields.push({ name: "🎞️ Em comum", value: unicos.slice(0, 5).map(([a]) => `[${nomeFilme(a)}](${paginaFilme(a)})`).join("\n") });

  return responder(env, inter, {
    embeds: [{ color: COR_LB, title: titulo, description: descricao, fields, footer: { text: "Baseado nos diários recentes de cada um · Letterboxd" } }],
  });
}

async function cmdRecomendaFilme(env, inter) {
  const quem = inter.member?.user?.id || inter.user?.id;
  const contas = await lerLetterboxd(env);
  if (!Object.keys(contas).length) return responder(env, inter, "Ninguém ligou o Letterboxd ainda. Use `/letterboxd usuario:NOME`.");
  const feeds = await feedsDaGalera(env, contas);
  const meu = feeds.find((f) => f.c.discord === quem);
  const jaVi = new Set((meu?.itens || []).map(chaveFilme));
  const candidatos = [];
  const vistos = new Set();
  for (const f of feeds) {
    if (f === meu) continue;
    for (const e of f.itens) {
      const k = chaveFilme(e);
      if ((e.nota >= 9 || (e.curtiu && e.nota >= 8)) && !jaVi.has(k) && !vistos.has(k)) {
        vistos.add(k);
        candidatos.push({ e, f });
      }
    }
  }
  if (!candidatos.length) return responder(env, inter, "Não achei nenhum filme que a galera amou recentemente e que você ainda não tenha visto. 🍿");
  const { e, f } = candidatos[Math.floor(Math.random() * candidatos.length)];
  const embed = {
    color: COR_LB,
    author: { name: "🎲 Recomendação de filme da galera" },
    title: nomeFilme(e).slice(0, 256),
    url: paginaFilme(e),
    description: `${quemLb(f.usuario, f.c)} deu **${estrelas(e.nota)}**${e.curtiu ? " ❤️" : ""} ${quando(e.publicado)}.` +
      (e.tipo === "review" ? `\n[Ler a review](${e.link})` : "") + (meu ? "\nE você ainda não registrou esse. Bora ver? 🍿" : ""),
    footer: { text: "Letterboxd" },
  };
  if (e.poster) embed.thumbnail = { url: e.poster };
  return responder(env, inter, { embeds: [embed] });
}

async function cmdFilme(env, inter) {
  const busca = String(opcao(inter, "nome") || "").trim();
  const sem = (t) => String(t || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
  const palavras = sem(busca).split(/\s+/).filter(Boolean);
  const contas = await lerLetterboxd(env);
  if (!Object.keys(contas).length) return responder(env, inter, "Ninguém ligou o Letterboxd ainda. Use `/letterboxd usuario:NOME`.");
  const feeds = await feedsDaGalera(env, contas);

  // Agrupa por filme todas as entradas que batem com a busca.
  const grupos = new Map();
  for (const f of feeds)
    for (const e of f.itens) {
      const txt = sem(`${e.filme} ${e.ano}`);
      const pontos = palavras.filter((p) => txt.includes(p)).length;
      if (pontos < Math.max(1, Math.ceil(palavras.length * 0.6))) continue;
      const k = chaveFilme(e);
      if (!grupos.has(k)) grupos.set(k, { e, pontos, exato: sem(e.filme) === sem(busca), quem: new Map() });
      const g = grupos.get(k);
      if (!g.quem.has(f.usuario)) g.quem.set(f.usuario, { f, e }); // fica com o registro mais recente
    }
  const escolha = [...grupos.values()].sort((a, b) => b.exato - a.exato || b.pontos - a.pontos || b.quem.size - a.quem.size)[0];
  if (!escolha)
    return responder(env, inter, `Ninguém da galera registrou **${busca}** recentemente no Letterboxd. [Procurar no Letterboxd](${LB}/search/films/${encodeURIComponent(busca)}/)`);

  const regs = [...escolha.quem.values()].sort((a, b) => (b.e.nota || 0) - (a.e.nota || 0));
  const comNota = regs.filter((r) => r.e.nota);
  const m = media(comNota.map((r) => r.e.nota));
  const embed = {
    color: COR_LB,
    title: nomeFilme(escolha.e).slice(0, 256),
    url: paginaFilme(escolha.e),
    description:
      (comNota.length ? `**Média da galera: ${estrelasCurtas(Math.round(m))} (${(m / 2).toFixed(1)})** · ` : "") +
      `${regs.length} pessoa${regs.length > 1 ? "s" : ""}\n\n` +
      regs.map((r) => `${r.e.nota ? estrelasCurtas(r.e.nota) : "—"}${r.e.curtiu ? " ❤️" : ""} ${quemLb(r.f.usuario, r.f.c)}${r.e.tipo === "review" ? ` · [📝 review](${r.e.link})` : ""}${r.e.rewatch ? " · 🔁" : ""}`).join("\n"),
    footer: { text: grupos.size > 1 ? "Não era esse? Inclua o ano · Diários recentes · Letterboxd" : "Diários recentes · Letterboxd" },
  };
  if (escolha.e.poster) embed.thumbnail = { url: escolha.e.poster };
  return responder(env, inter, { embeds: [embed] });
}

const NOMES_TIPO = { musicas: "🎵 músicas", filmes: "🎬 filmes", resumo: "📅 resumo da semana" };

async function cmdCanal(env, inter) {
  const tipo = opcao(inter, "tipo");
  if (!NOMES_TIPO[tipo]) return responder(env, inter, "Tipo inválido.");
  const chave = `canal_${tipo}`;
  if (opcao(inter, "desligar") === true) {
    await env.KV.put(chave, "");
    const volta = tipo === "musicas" ? (env.DISCORD_WEBHOOK ? "o webhook antigo" : "lugar nenhum até você definir outro canal") : "o canal de músicas";
    return responder(env, inter, `Pronto! Os posts de ${NOMES_TIPO[tipo]} agora vão para ${volta}.`);
  }
  const canal = inter.channel_id || inter.channel?.id;
  try {
    await postarNoCanal(env, canal, { content: `✅ A partir de agora, os posts de **${NOMES_TIPO[tipo]}** aparecem aqui!` });
  } catch {
    return responder(env, inter,
      "Não consegui postar neste canal. 😕 Confira se o bot tem as permissões **Ver canal**, **Enviar mensagens** e **Inserir links** aqui " +
      "(Editar canal → Permissões → adicione o bot). Depois use `/canal` de novo.");
  }
  await env.KV.put(chave, canal);
  const d = await destinos(env);
  const linha = (t) => `${NOMES_TIPO[t]}: ${d[t] ? `<#${d[t]}>` : env.DISCORD_WEBHOOK ? "webhook antigo" : "*nenhum*"}`;
  return responder(env, inter, `Feito!\n${["musicas", "filmes", "resumo"].map(linha).join("\n")}`);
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
    const lb = Object.entries(await lerLetterboxd(env)).map(
      ([u, c]) => `• [${u}](${LB}/${u}/)` + (c.discord ? ` — <@${c.discord}>` : "")
    );
    let txt = linhas.length ? `**🎵 Musicboard (${linhas.length}):**\n${linhas.join("\n")}` : "**🎵 Musicboard:** ninguém ainda. Use `/seguir`.";
    txt += lb.length ? `\n\n**🎬 Letterboxd (${lb.length}):**\n${lb.join("\n")}` : "\n\n**🎬 Letterboxd:** ninguém ainda. Use `/letterboxd`.";
    return responder(env, inter, txt.slice(0, 2000));
  }

  if (cmd === "letterboxd") return cmdLetterboxd(env, inter);
  if (cmd === "filmes") return cmdFilmes(env, inter);
  if (cmd === "perfilfilmes") return cmdPerfilFilmes(env, inter);
  if (cmd === "compararfilmes") return cmdCompararFilmes(env, inter);
  if (cmd === "recomendafilme") return cmdRecomendaFilme(env, inter);
  if (cmd === "filme") return cmdFilme(env, inter);
  if (cmd === "canal") return cmdCanal(env, inter);
  if (cmd === "ranking") return cmdRanking(env, inter, seguidos);
  if (cmd === "recomenda") return cmdRecomenda(env, inter, seguidos);
  if (cmd === "comparar") return cmdComparar(env, inter, seguidos);
  if (cmd === "album") return cmdAlbum(env, inter, seguidos);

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

  if (cmd === "perfil") return cmdPerfil(env, inter, u, discord);
  if (cmd === "top") return cmdTop(env, inter, u, discord);
  if (cmd === "queroouvir") return cmdQueroOuvir(env, inter, u, discord);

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
      if (env.KV) {
        const d = await destinos(env);
        ok(!!d.musicas || !!env.DISCORD_WEBHOOK, d.musicas ? "Canal de músicas definido" : env.DISCORD_WEBHOOK ? "Músicas ainda pelo webhook antigo (use /canal tipo:Músicas)" : "Nenhum canal de músicas (use /canal tipo:Músicas)");
        if (d.musicas) ok(true, `Filmes: ${d.filmes === d.musicas ? "mesmo canal das músicas" : "canal próprio"} · Resumo: ${d.resumo === d.musicas ? "mesmo canal das músicas" : "canal próprio"}`);
      }
      try {
        const r = await fetch(`${LB}/reactbot/rss/`, { headers: { "User-Agent": "Mozilla/5.0 (compatible; musicboard-discord-bot)" } });
        ok(r.ok, r.ok ? "Letterboxd acessível" : `Letterboxd bloqueou ou falhou (HTTP ${r.status})`);
      } catch (e) { ok(false, "Letterboxd: " + e.message); }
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
    ctx.waitUntil(checarLetterboxd(env).catch((e) => console.log("letterboxd: " + e)));
    ctx.waitUntil(lerSeguidos(env).then((sg) => resumoSemanal(env, sg)).catch((e) => console.log("resumo: " + e)));
  },
};
