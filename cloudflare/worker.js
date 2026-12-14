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
const VERSAO_COMANDOS = "15";
const TIPOS = { album: "álbum", track: "faixa", artist: "artista" };

// Usuários que já estavam no bot antigo (entram automaticamente na primeira execução).
const INICIAIS = ["pasocacoms", "azraeelxd", "micaelkjjk35", "k4m41"];

// Tipos de opção do Discord: 1 = subcomando, 3 = texto, 4 = número, 5 = sim/não, 6 = @membro, 7 = canal
const OPT_MEMBRO = { type: 6, name: "membro", description: "Membro do Discord (se não informar, é você)" };
const OPT_USUARIO = { type: 3, name: "usuario", description: "Ou o nome no Musicboard (musicboard.app/NOME)" };
const OPT_USUARIO_LB = { type: 3, name: "usuario", description: "Ou o nome no Letterboxd (letterboxd.com/NOME)" };
const OPT_QTD = { type: 4, name: "quantidade", description: "Quantos mostrar (1 a 15, padrão 10)", min_value: 1, max_value: 15 };
const sub = (name, description, options = []) => ({ type: 1, name, description, options });
const OPT_AUTOMACAO_OBRIG = {
  type: 3, name: "automacao", description: "Qual automação", required: true,
  choices: [
    { name: "📅 Resumo da semana", value: "resumo" },
    { name: "🎂 Aniversário de álbum", value: "aniversario" },
    { name: "🏆 Destaque do mês", value: "destaque" },
    { name: "🎁 Retrospectiva da galera", value: "retrospectiva" },
    { name: "⚔️ Duelo da semana", value: "duelo" },
    { name: "📀🎬 Clube da semana", value: "clube" },
  ],
};
const OPT_TIPO_CLUBE = {
  type: 3, name: "tipo", description: "Álbum ou filme", required: true,
  choices: [{ name: "📀 Álbum", value: "album" }, { name: "🎬 Filme", value: "filme" }],
};

const COMANDOS = [
  {
    name: "musica",
    description: "Comandos de música (Musicboard)",
    options: [
      sub("seguir", "Liga sua conta do Discord ao seu Musicboard e posta suas notas no canal", [
        { type: 3, name: "usuario", description: "Nome no Musicboard (musicboard.app/NOME)", required: true },
        { type: 6, name: "membro", description: "De quem é esse perfil (se não informar, é você)" },
        { type: 5, name: "so_reviews", description: "Postar só reviews com texto, sem notas soltas (padrão: não)" },
      ]),
      sub("parar", "Para de postar as notas de alguém", [OPT_MEMBRO, OPT_USUARIO]),
      sub("recentes", "As últimas notas que alguém deu", [OPT_MEMBRO, OPT_USUARIO, OPT_QTD]),
      sub("ultima", "A nota ou review mais recente de alguém, com capa", [OPT_MEMBRO, OPT_USUARIO]),
      sub("perfil", "Resumo: total de notas, média e notas por estrela", [OPT_MEMBRO, OPT_USUARIO]),
      sub("top", "Os álbuns favoritos que a pessoa fixou no perfil", [OPT_MEMBRO, OPT_USUARIO]),
      sub("queroouvir", "A lista de \"quero ouvir\" de alguém", [OPT_MEMBRO, OPT_USUARIO]),
      sub("comparar", "Compatibilidade musical entre duas pessoas", [
        { type: 6, name: "membro", description: "Quem comparar", required: true },
        { type: 6, name: "outro", description: "Com quem (se não informar, é você)" },
      ]),
      sub("buscar", "A nota de cada um da galera para um álbum", [
        { type: 3, name: "nome", description: "Nome do álbum (pode incluir o artista)", required: true },
      ]),
      sub("recomenda", "Sorteia um álbum pra você ouvir, da galera ou geral, com gênero se quiser", [
        {
          type: 3, name: "fonte", description: "De onde vem a recomendação (padrão: galera)",
          choices: [
            { name: "👥 Galera (o que os amigos amaram no Musicboard)", value: "amigos" },
            { name: "🌍 Geral (álbuns mais ouvidos e bem avaliados)", value: "geral" },
          ],
        },
        {
          type: 3, name: "genero", description: "Gênero do álbum",
          choices: [
            ["pop", "🎤 Pop"], ["rap", "🎙️ Rap/Hip Hop"], ["alternativo", "🎸 Alternativo"], ["rock", "🤘 Rock"], ["rnb", "💜 R&B"],
            ["eletronica", "🎛️ Eletrônica"], ["folk", "🪕 Folk/Country"], ["jazz", "🎷 Jazz"], ["blues", "🎺 Blues"],
            ["soul", "🕺 Soul/Funk"], ["latina", "💃 Latina"], ["reggae", "🌴 Reggae"], ["classica", "🎻 Clássica"],
            ["trilha", "🎬 Trilha sonora/Ao vivo"],
          ].map(([value, name]) => ({ name, value })),
        },
      ]),
    ],
  },
  {
    name: "filme",
    description: "Comandos de filme (Letterboxd)",
    options: [
      sub("seguir", "Liga sua conta do Discord ao seu Letterboxd e posta seus filmes no canal", [
        { type: 3, name: "usuario", description: "Nome no Letterboxd (letterboxd.com/NOME)", required: true },
        { type: 6, name: "membro", description: "De quem é esse perfil (se não informar, é você)" },
      ]),
      sub("parar", "Para de postar os filmes de alguém", [OPT_MEMBRO, OPT_USUARIO_LB]),
      sub("recentes", "Os últimos filmes que alguém registrou", [OPT_MEMBRO, OPT_USUARIO_LB, OPT_QTD]),
      sub("perfil", "Resumo de cinema: média, notas por estrela, década favorita", [OPT_MEMBRO, OPT_USUARIO_LB]),
      sub("comparar", "Compatibilidade de cinema entre duas pessoas", [
        { type: 6, name: "membro", description: "Quem comparar", required: true },
        { type: 6, name: "outro", description: "Com quem (se não informar, é você)" },
      ]),
      sub("buscar", "A nota de cada um da galera para um filme", [
        { type: 3, name: "nome", description: "Nome do filme como está no Letterboxd (pode incluir o ano)", required: true },
      ]),
      sub("recomenda", "Sorteia um filme pra você ver, da galera ou geral, com gênero se quiser", [
        {
          type: 3, name: "fonte", description: "De onde vem a recomendação (padrão: galera)",
          choices: [
            { name: "👥 Galera (o que os amigos amaram no Letterboxd)", value: "amigos" },
            { name: "🌍 Geral (filmes mais bem avaliados)", value: "geral" },
          ],
        },
        {
          type: 3, name: "genero", description: "Gênero do filme",
          choices: [
            ["acao", "💥 Ação"], ["aventura", "🗺️ Aventura"], ["animacao", "🎨 Animação"], ["comedia", "😂 Comédia"], ["crime", "🔫 Crime"],
            ["documentario", "🎥 Documentário"], ["drama", "🎭 Drama"], ["familia", "👨‍👩‍👧 Família"], ["fantasia", "🧙 Fantasia"],
            ["historia", "📜 História"], ["terror", "👻 Terror"], ["musical", "🎶 Música"], ["misterio", "🔍 Mistério"],
            ["romance", "💘 Romance"], ["ficcao", "🚀 Ficção científica"], ["suspense", "😰 Suspense"], ["guerra", "🪖 Guerra"],
            ["faroeste", "🤠 Faroeste"],
          ].map(([value, name]) => ({ name, value })),
        },
        { type: 5, name: "nacional", description: "Só filmes brasileiros" },
      ]),
    ],
  },
  {
    name: "amigosecreto",
    description: "Amigo secreto de filmes",
    dm_permission: false,
    options: [
      sub("explicar", "Explica como funciona o amigo secreto de filmes, passo a passo"),
      sub("criar", "Abre as inscrições de um amigo secreto de filmes", [
        { type: 3, name: "tema", description: "Tema dos filmes (ex: terror, anos 90, nacional)", max_length: 100 },
        { type: 3, name: "prazo", description: "Data da revelação, ex: 25/12 (revela sozinho às 20h)", max_length: 10 },
      ]),
      sub("entrar", "Entra no amigo secreto"),
      sub("sair", "Sai do amigo secreto (só antes do sorteio)"),
      sub("participantes", "Quem está participando e como está o andamento"),
      sub("sortear", "Sorteia quem tirou quem e avisa cada um no privado"),
      sub("meu", "Mostra quem você tirou (só você vê)"),
      sub("indicar", "Indica o filme pro seu amigo secreto (só você vê a confirmação)", [
        { type: 3, name: "filme", description: "Link do Letterboxd (melhor) ou nome do filme", required: true, max_length: 200 },
        { type: 3, name: "mensagem", description: "Um recado pro seu amigo secreto (aparece na revelação)", max_length: 300 },
      ]),
      sub("revelar", "Revela todos os pares e os filmes"),
      sub("cancelar", "Cancela o amigo secreto atual"),
    ],
  },
  {
    name: "perfil",
    description: "Cartão de música e cinema de alguém, juntando Musicboard e Letterboxd",
    options: [{ type: 6, name: "membro", description: "De quem (se não informar, é você)" }],
  },
  {
    name: "clube",
    description: "Clube semanal: um álbum e um filme por semana pra galera avaliar",
    dm_permission: false,
    options: [
      sub("atual", "Mostra o álbum e o filme da semana e quem já avaliou"),
      sub("ativar", "Liga o clube semanal (só admins)", [OPT_TIPO_CLUBE]),
      sub("desativar", "Desliga o clube semanal (só admins)", [OPT_TIPO_CLUBE]),
      sub("proximo", "Revela as notas agora e sorteia o próximo (só admins)", [OPT_TIPO_CLUBE]),
    ],
  },
  {
    name: "jogo",
    description: "Joguinhos de música e cinema com a galera",
    dm_permission: false,
    options: [
      sub("quemfoi", "Adivinhe quem da galera deu essa nota"),
      sub("maiormenor", "Qual tem a nota maior? Faça a maior sequência de acertos", [OPT_TIPO_CLUBE]),
      sub("duelo", "Cria uma enquete: qual dos dois é melhor?", [OPT_TIPO_CLUBE]),
      sub("recordes", "Maiores sequências do maior ou menor"),
    ],
  },
  {
    name: "retrospectiva",
    description: "Retrospectiva do ano de música e cinema",
    options: [
      { type: 6, name: "membro", description: "De quem (se não informar, é você)" },
      { type: 5, name: "galera", description: "Mostrar a retrospectiva do grupo todo" },
    ],
  },
  {
    name: "pontos",
    description: "Pontos do mês: quem mais participa ganha destaque",
    dm_permission: false,
    options: [
      sub("ver", "Seus pontos (ou de alguém) e como ganhar mais", [OPT_MEMBRO]),
      sub("ranking", "Ranking de pontos do mês"),
      sub("cargo", "Escolhe o cargo que o destaque do mês recebe (só admins)", [
        { type: 8, name: "cargo", description: "Cargo do destaque do mês", required: true },
      ]),
    ],
  },
  {
    name: "automacoes",
    description: "Liga, desliga e escolhe o canal das automações do bot (só admins)",
    default_member_permissions: "16",
    dm_permission: false,
    options: [
      sub("ver", "Mostra o que está ligado e em qual canal"),
      sub("ligar", "Liga uma automação", [OPT_AUTOMACAO_OBRIG]),
      sub("desligar", "Desliga uma automação", [OPT_AUTOMACAO_OBRIG]),
      sub("canal", "Escolhe o canal de uma automação (ou de todas)", [
        { type: 7, name: "canal", description: "Em qual canal postar", required: true, channel_types: [0, 5] },
        { ...OPT_AUTOMACAO_OBRIG, required: false, description: "Qual automação (se não escolher, muda todas)" },
      ]),
    ],
  },
  { name: "ranking", description: "Ranking da galera nos últimos 7 dias (músicas e filmes)" },
  { name: "lista", description: "Mostra quem o bot está seguindo no Musicboard e no Letterboxd" },
  { name: "ajuda", description: "Explica o que o bot faz e como usar cada comando" },
  {
    name: "canal",
    description: "Escolhe em qual canal o bot posta músicas, filmes ou o resumo da semana",
    default_member_permissions: "16", // só quem pode gerenciar canais
    dm_permission: false,
    options: [
      {
        type: 3, name: "tipo", description: "O que vai ser postado", required: true,
        choices: [
          { name: "🎵 Músicas (Musicboard)", value: "musicas" },
          { name: "🎬 Filmes (Letterboxd)", value: "filmes" },
          { name: "📅 Resumo da semana", value: "resumo" },
        ],
      },
      { type: 7, name: "canal", description: "Em qual canal postar", required: true, channel_types: [0, 5] },
    ],
  },
];

// Subcomandos → nome interno usado pelos handlers.
const ROTAS = {
  "musica.seguir": "seguir", "musica.parar": "parar", "musica.recentes": "musicas", "musica.ultima": "ultima",
  "musica.perfil": "perfil", "musica.top": "top", "musica.queroouvir": "queroouvir", "musica.comparar": "comparar",
  "musica.buscar": "album", "musica.recomenda": "recomenda",
  "filme.seguir": "letterboxd", "filme.parar": "letterboxd", "filme.recentes": "filmes", "filme.perfil": "perfilfilmes",
  "filme.comparar": "compararfilmes", "filme.buscar": "filme", "filme.recomenda": "recomendafilme",
};

// Transforma "/musica perfil membro:@x" em { name: "perfil", options: [membro] } para os handlers.
function normalizar(inter) {
  const sc = inter.data.options?.[0];
  if (!sc || sc.type !== 1) {
    // /perfil (geral) não pode se confundir com o "perfil" interno de /musica perfil.
    return inter.data.name === "perfil" ? { ...inter, data: { ...inter.data, name: "perfilgeral" } } : inter;
  }
  const rota = `${inter.data.name}.${sc.name}`;
  const options = [...(sc.options || [])];
  if (rota === "filme.parar") options.push({ name: "parar", value: true });
  const name = ROTAS[rota] || rota; // amigo secreto fica como "amigosecreto.xxx"
  return { ...inter, data: { ...inter.data, name, options } };
}

const EXPLICAR_AMIGO = {
  color: 0xe0245e,
  title: "🎁 Como funciona o amigo secreto de filmes",
  description: "Cada pessoa tira alguém e dá um **filme de presente**. Na revelação todo mundo descobre quem tirou quem, " +
    "e depois eu acompanho no Letterboxd quem assistiu o presente e que nota deu. 🍿",
  fields: [
    { name: "1️⃣ Criar", value: "Alguém usa `/amigosecreto criar`. Dá pra escolher um **tema** (ex: terror, anos 90) e um **prazo** (ex: `25/12`). Quem cria já entra e vira o organizador 👑." },
    { name: "2️⃣ Entrar", value: "Quem quiser participar usa `/amigosecreto entrar`. Mudou de ideia? `/amigosecreto sair` (só antes do sorteio)." },
    { name: "3️⃣ Sortear", value: "O organizador (ou um admin) usa `/amigosecreto sortear`. Precisa de pelo menos 3 pessoas. Cada um recebe **no privado** quem tirou, junto com o Letterboxd da pessoa pra sacar o gosto dela. Ninguém tira a si mesmo." },
    { name: "4️⃣ Indicar", value: "Use `/amigosecreto indicar filme:LINK`, com um recado opcional. Só você vê a confirmação. Dá pra trocar até a revelação.\n💡 Cole o **link do Letterboxd** (o botão de compartilhar dá um `boxd.it/...`). Pelo nome eu posso não reconhecer quando a pessoa assistir." },
    { name: "5️⃣ Acompanhar", value: "`/amigosecreto meu` mostra quem você tirou (só você vê).\n`/amigosecreto participantes` mostra quem já indicou ✅ e quem falta ⏳, sem revelar nada." },
    { name: "6️⃣ Revelar", value: "O organizador usa `/amigosecreto revelar`, ou eu revelo sozinho às **20h** do dia do prazo. Posto um par por vez, com o pôster e o recado." },
    { name: "7️⃣ Assistir", value: "Quando alguém registrar no Letterboxd o filme que ganhou, eu aviso no canal com a nota. Quando todo mundo tiver assistido (ou depois de 45 dias), sai o **resultado final** com o 🏆 melhor presente." },
    { name: "⚠️ Importante", value: "Pra eu perceber quando você assistir, ligue seu Letterboxd com `/filme seguir usuario:SEU_NOME`. O organizador pode cancelar tudo com `/amigosecreto cancelar`." },
  ],
};

const AJUDA = {
  color: COR,
  title: "🎵🎬 Como usar o bot",
  description:
    "Eu acompanho o **Musicboard** e o **Letterboxd** da galera e posto no canal toda nota, review ou filme novo " +
    "(confiro a cada ~5 minutos).\n\n" +
    "Nos comandos, `membro` é um **@ do Discord** e `usuario` é o **nome no site**. Se não informar nenhum dos dois, o comando usa **você**.",
  fields: [
    { name: "🚀 Primeiro passo", value: "`/musica seguir usuario:SEU_NOME` → liga seu Musicboard\n`/filme seguir usuario:SEU_NOME` → liga seu Letterboxd" },
    { name: "🪪 /perfil", value: "Seu cartão de música e cinema juntos, com medalhas. Ex: `/perfil membro:@pessoa`" },
    {
      name: "🎵 /musica",
      value: "`recentes` últimas notas · `ultima` a mais recente com capa · `perfil` resumo · `top` álbuns favoritos · " +
        "`queroouvir` lista de quero ouvir · `comparar membro:@pessoa` compatibilidade · `buscar nome:Violeta` nota de cada um · " +
        "`recomenda` sorteia um álbum (da galera ou geral, com gênero) · `parar`",
    },
    {
      name: "🎬 /filme",
      value: "`recentes` últimos filmes · `perfil` resumo de cinema · `comparar membro:@pessoa` compatibilidade · " +
        "`buscar nome:Parasite` nota de cada um · `recomenda` sorteia um filme (da galera ou geral, com gênero e nacional) · `parar`",
    },
    {
      name: "🎁 /amigosecreto",
      value: "`explicar` passo a passo completo · `criar` abre as inscrições · `entrar` · `sortear` · `meu` quem você tirou · " +
        "`indicar filme:LINK` seu presente · `participantes` andamento · `revelar`\n" +
        "Depois da revelação, quando alguém registrar no Letterboxd o filme que ganhou, eu aviso com a nota. 🍿",
    },
    { name: "📅 /clube", value: "Um álbum e um filme por semana pra galera: sai na segunda às 12h e as notas são reveladas domingo às 19h. `/clube atual` mostra as escolhas e quem já avaliou." },
    { name: "🎮 /jogo", value: "`quemfoi` adivinhe quem deu a nota · `maiormenor` qual tem a nota maior (sequência e recordes) · `duelo` enquete entre dois · `recordes`" },
    { name: "🎁 /retrospectiva", value: "Seu ano em música e cinema (ou `galera:True` pro grupo todo). No dia 31/12 às 20h sai a da galera no canal." },
    { name: "🏆 /pontos", value: "Cada nota, filme, review, clube, amigo secreto e jogo vale pontos. Quem fizer mais no mês vira o destaque! `ver` · `ranking`" },
    { name: "📋 /ranking · /lista", value: "Ranking da semana e quem está sendo seguido. Todo dia às 13h tem 🎂 aniversário de algum álbum que a galera ama." },
    { name: "⚙️ Admins", value: "`/canal`: escolha o tipo (Músicas, Filmes ou Resumo) e o canal. `/automacoes` liga, desliga e escolhe o canal de cada automação. `/pontos cargo` escolhe o cargo do destaque do mês." },
    { name: "📅 Todo domingo às 20h", value: "Eu posto o resumo da semana." },
  ],
  footer: { text: "📝 = tem review escrita · ❤️ = curtiu · 🔁 = rewatch · ½ = meia estrela" },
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
  const ganhos = {}; // discordId -> pontos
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
          if (cfg.discord) ganhos[cfg.discord] = (ganhos[cfg.discord] || 0) + 1 + (review ? 1 : 0);
        }
        cfg.ultimo = nota.created_at;
        alterados[nome] = cfg;
      }
    } catch (e) {
      console.log(`Erro com ${nome}: ${e}`);
    }
  }

  await somarPontos(env, ganhos).catch((e) => console.log("pontos: " + e));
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
      ? `<@${id}> ainda não ligou a conta do Musicboard. Peça pra usar \`/musica seguir usuario:NOME\`.`
      : "Você ainda não ligou sua conta do Musicboard. Use `/musica seguir usuario:SEU_NOME` (o nome de musicboard.app/NOME).",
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
  const a = await automacao(env, "resumo");
  if (!a.ligado) return;
  const embed = await rankingCompleto(env, seguidos, "📅 Resumo da semana");
  if (embed) await postar(env, a.canal, { embeds: [embed], allowed_mentions: { parse: [] } });
}

// Gêneros do Musicboard (ids da própria API).
const GENEROS_MUSICA = {
  pop: [132, "🎤 Pop"], rap: [116, "🎙️ Rap/Hip Hop"], alternativo: [85, "🎸 Alternativo"], rock: [152, "🤘 Rock"],
  rnb: [165, "💜 R&B"], eletronica: [525, "🎛️ Eletrônica"], folk: [526, "🪕 Folk/Country"], jazz: [129, "🎷 Jazz"],
  blues: [153, "🎺 Blues"], soul: [527, "🕺 Soul/Funk"], latina: [528, "💃 Latina"], reggae: [144, "🌴 Reggae"],
  classica: [98, "🎻 Clássica"], trilha: [529, "🎬 Trilha sonora/Ao vivo"],
};
const nomeGeneroMusica = (g) => GENEROS_MUSICA[g][1].replace(/^\S+\s/, "").toLowerCase();

const albumEhDoGenero = async (id, genero) =>
  ((await mb("/albums/", { genres__id: GENEROS_MUSICA[genero][0], id, limit: 1 }))?.count || 0) > 0;

// Álbuns populares e bem avaliados no Musicboard (opcionalmente de um gênero), já embaralhados.
async function albunsBemAvaliados(genero) {
  const params = { order_by: "-ratings_count", limit: 50, offset: 50 * Math.floor(Math.random() * 4) };
  if (genero) params.genres__id = GENEROS_MUSICA[genero][0];
  const lista = (await mb("/albums/", params))?.results || [];
  return lista
    .filter((a) => (a.record_type || "album") === "album" && a.average_rating >= 8 && a.ratings_count >= 300)
    .sort(() => Math.random() - 0.5);
}

async function cmdRecomenda(env, inter, seguidos) {
  const quem = inter.member?.user?.id || inter.user?.id;
  const fonte = opcao(inter, "fonte") || "amigos";
  const genero = GENEROS_MUSICA[opcao(inter, "genero")] ? opcao(inter, "genero") : null;
  const eu = Object.entries(seguidos).find(([, c]) => c.discord === quem)?.[1];
  const filtro = genero ? ` (${nomeGeneroMusica(genero)})` : "";
  const jaAvaliei = async (id) => eu && (await mb("/ratings/", { creator: eu.uid, content_id: id, limit: 1 }))?.count > 0;

  if (fonte === "geral") {
    const lista = await albunsBemAvaliados(genero);
    for (const a of lista.slice(0, 6)) {
      if (await jaAvaliei(a.id)) continue;
      const ano = (a.release_date || "").slice(0, 4);
      const embed = {
        color: COR,
        author: { name: `🎲 Recomendação${filtro}` },
        title: `${nomeObra(a)}${ano ? ` (${ano})` : ""}`.slice(0, 256),
        url: linkObra(a),
        description: `⭐ **${(a.average_rating / 2).toFixed(1)}/5** no Musicboard · ${Number(a.ratings_count).toLocaleString("pt-BR")} avaliações` +
          (eu ? "\nE você ainda não avaliou. Bora ouvir? 🎧" : ""),
        footer: { text: "Entre os mais ouvidos e bem avaliados · Musicboard" },
      };
      const capa = a.cover_medium || a.cover;
      if (capa) embed.thumbnail = { url: capa };
      return responder(env, inter, { embeds: [embed] });
    }
    return responder(env, inter, `Não achei nenhum álbum${filtro} pra recomendar agora. Tente de novo ou mude o gênero.`);
  }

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

  for (const { n, g } of candidatos.slice(0, 8)) {
    if (genero && !(await albumEhDoGenero(n.content.id, genero))) continue;
    if (await jaAvaliei(n.content.id)) continue;
    const c = n.content;
    const embed = {
      color: COR,
      title: nomeObra(c).slice(0, 256),
      url: linkObra(c),
      description: `${quemE(g.nome, g.cfg)} deu **${estrelas(n.rating)}** ${quando(n.created_at)}.` + (eu ? "\nE você ainda não avaliou. Bora ouvir? 🎧" : ""),
      author: { name: `🎲 Recomendação da galera${filtro}` },
      footer: { text: "Musicboard" },
    };
    const capa = c.cover_medium || c.cover;
    if (capa) embed.thumbnail = { url: capa };
    return responder(env, inter, { embeds: [embed] });
  }
  return responder(env, inter,
    `Não achei nenhum álbum${filtro} com 4,5★ ou mais da galera nos últimos 60 dias que você ainda não tenha avaliado.` +
    `\nTente \`/musica recomenda fonte:Geral\`${genero ? " com o mesmo gênero" : ""}.`);
}

async function cmdComparar(env, inter, seguidos) {
  const quem = inter.member?.user?.id || inter.user?.id;
  const ids = [opcao(inter, "membro"), opcao(inter, "outro") || quem];
  if (ids[0] === ids[1]) return responder(env, inter, "Escolha duas pessoas diferentes. 😅");
  const pessoas = ids.map((id) => Object.entries(seguidos).find(([, c]) => c.discord === id));
  const falta = ids.find((id, i) => !pessoas[i]);
  if (falta) return responder(env, inter, `<@${falta}> ainda não ligou a conta do Musicboard. Use \`/musica seguir usuario:NOME\`.`);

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
  const ganhos = {};
  for (const [usuario, conta] of Object.entries(contas)) {
    try {
      const feed = await feedLetterboxd(usuario);
      if (!feed) continue;
      const novas = feed.itens.filter((e) => e.publicado > conta.ultimo).reverse();
      for (const e of novas.slice(0, 5)) {
        await postar(env, canal, embedFilme(e, conta, conta.discord));
        alterados[usuario] = e.publicado;
        if (conta.discord) ganhos[conta.discord] = (ganhos[conta.discord] || 0) + 1 + (e.tipo === "review" ? 1 : 0);
      }
      if (novas.length > 5) alterados[usuario] = novas.at(-1).publicado; // não despeja um monte de uma vez
    } catch (e) {
      console.log(`Letterboxd ${usuario}: ${e}`);
    }
  }
  await somarPontos(env, ganhos).catch((e) => console.log("pontos: " + e));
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
      ? `<@${id}> ainda não ligou o Letterboxd. Peça pra usar \`/filme seguir usuario:NOME\`.`
      : "Você ainda não ligou seu Letterboxd. Use `/filme seguir usuario:SEU_NOME` (o nome de letterboxd.com/NOME).",
  };
}

async function cmdLetterboxd(env, inter) {
  const quem = inter.member?.user?.id || inter.user?.id;
  const contas = await lerLetterboxd(env);
  const usuario = String(opcao(inter, "usuario") || "").trim().replace(/^@/, "").replace(/^https?:\/\/(www\.)?letterboxd\.com\//, "").replace(/\/.*$/, "").toLowerCase();

  if (opcao(inter, "parar") === true) {
    const alvo = usuario || Object.entries(contas).find(([, c]) => c.discord === (opcao(inter, "membro") || quem))?.[0];
    if (!alvo || !contas[alvo]) return responder(env, inter, "Esse Letterboxd não estava sendo seguido.");
    if (contas[alvo].discord !== quem && !ehAdmin(inter))
      return responder(env, inter, "Você só pode parar de seguir o seu próprio Letterboxd. Pra mexer no de outra pessoa, peça pra um admin. 🙂");
    delete contas[alvo];
    await salvarLetterboxd(env, contas);
    return responder(env, inter, `Parei de postar os filmes de **${alvo}**.`);
  }

  if (!usuario) return responder(env, inter, "Informe o nome no Letterboxd: `/filme seguir usuario:NOME` (o que aparece em letterboxd.com/NOME).");
  const dono = opcao(inter, "membro") || quem;
  if (dono !== quem && !ehAdmin(inter))
    return responder(env, inter, "Só admins podem ligar o Letterboxd de outra pessoa. Peça pra ela mesma usar `/filme seguir`. 🙂");
  if (contas[usuario]?.discord && contas[usuario].discord !== dono && !ehAdmin(inter))
    return responder(env, inter, `O Letterboxd **${usuario}** já está ligado a <@${contas[usuario].discord}>. Se estiver errado, peça pra um admin corrigir.`);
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
  if (falta) return responder(env, inter, `<@${falta}> ainda não ligou o Letterboxd. Use \`/filme seguir usuario:NOME\`.`);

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

// ------------------------------------------------------------------ TMDB (gêneros e notas gerais dos filmes)

const TMDB = "https://api.themoviedb.org/3";
const GENEROS = {
  acao: [28, "Ação"], aventura: [12, "Aventura"], animacao: [16, "Animação"], comedia: [35, "Comédia"], crime: [80, "Crime"],
  documentario: [99, "Documentário"], drama: [18, "Drama"], familia: [10751, "Família"], fantasia: [14, "Fantasia"],
  historia: [36, "História"], terror: [27, "Terror"], musical: [10402, "Música"], misterio: [9648, "Mistério"],
  romance: [10749, "Romance"], ficcao: [878, "Ficção científica"], suspense: [53, "Suspense"], guerra: [10752, "Guerra"],
  faroeste: [37, "Faroeste"],
};

async function tmdb(env, caminho, params = {}) {
  const token = String(env.TMDB_TOKEN || "").trim();
  if (!token) throw new Error("SEM_TMDB");
  const url = new URL(TMDB + caminho);
  url.searchParams.set("language", "pt-BR");
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  const headers = { Accept: "application/json" };
  // Aceita tanto a "API Key" (curta) quanto o "API Read Access Token" (longo, começa com eyJ).
  if (token.startsWith("eyJ")) headers.Authorization = `Bearer ${token}`;
  else url.searchParams.set("api_key", token);
  const r = await fetch(url, { headers });
  if (r.status === 401) throw new Error("TMDB_INVALIDO");
  if (!r.ok) throw new Error(`TMDB respondeu ${r.status}`);
  return r.json();
}

const posterTmdb = (p) => (p ? `https://image.tmdb.org/t/p/w342${p}` : null);
const linkLbTmdb = (id) => `${LB}/tmdb/${id}/`; // o Letterboxd redireciona pro filme certo

function erroTmdb(e) {
  if (e.message === "SEM_TMDB")
    return "Pra filtrar por gênero ou recomendar fora da galera, falta configurar a chave do **TMDB** (grátis). Peça pra quem cuida do bot adicionar `TMDB_TOKEN` no Cloudflare.";
  if (e.message === "TMDB_INVALIDO") return "A chave do TMDB configurada é inválida. Confira o `TMDB_TOKEN` no Cloudflare.";
  return `Não consegui falar com o TMDB agora (${e.message}).`;
}

function descricaoFiltro(genero, nacional) {
  const partes = [];
  if (genero) partes.push(GENEROS[genero][1].toLowerCase());
  if (nacional) partes.push("nacional");
  return partes.length ? ` (${partes.join(", ")})` : "";
}

async function cmdRecomendaFilme(env, inter) {
  const quem = inter.member?.user?.id || inter.user?.id;
  const fonte = opcao(inter, "fonte") || "amigos";
  const genero = GENEROS[opcao(inter, "genero")] ? opcao(inter, "genero") : null;
  const nacional = opcao(inter, "nacional") === true;
  const contas = await lerLetterboxd(env);
  const meuUsuario = Object.entries(contas).find(([, c]) => c.discord === quem)?.[0];

  // ---- Geral: filmes bem avaliados no TMDB, com filtros
  if (fonte === "geral") {
    const jaVi = new Set();
    if (meuUsuario) for (const e of (await feedLetterboxd(meuUsuario).catch(() => null))?.itens || []) if (e.tmdb) jaVi.add(String(e.tmdb));
    let lista = [];
    try {
      const base = { sort_by: "vote_average.desc", "vote_count.gte": nacional ? 150 : 1500, include_adult: "false" };
      if (genero) base.with_genres = GENEROS[genero][0];
      if (nacional) base.with_origin_country = "BR";
      const p1 = await tmdb(env, "/discover/movie", { ...base, page: 1 });
      const paginas = Math.min(p1.total_pages || 1, 10);
      const pag = 1 + Math.floor(Math.random() * paginas);
      lista = pag === 1 ? p1.results : (await tmdb(env, "/discover/movie", { ...base, page: pag })).results;
    } catch (e) {
      return responder(env, inter, erroTmdb(e));
    }
    const opcoes = (lista || []).filter((f) => !jaVi.has(String(f.id)));
    if (!opcoes.length) return responder(env, inter, `Não achei nenhum filme${descricaoFiltro(genero, nacional)} pra recomendar. Tente outro filtro.`);
    const f = opcoes[Math.floor(Math.random() * opcoes.length)];
    const ano = (f.release_date || "").slice(0, 4);
    const titulo = `${f.title}${f.original_title && f.original_title !== f.title ? ` · ${f.original_title}` : ""}${ano ? ` (${ano})` : ""}`;
    const embed = {
      color: COR_LB,
      author: { name: `🎲 Recomendação${descricaoFiltro(genero, nacional)}` },
      title: titulo.slice(0, 256),
      url: linkLbTmdb(f.id),
      description: `⭐ **${Number(f.vote_average || 0).toFixed(1)}/10** no TMDB · ${Number(f.vote_count || 0).toLocaleString("pt-BR")} votos` +
        (f.overview ? `\n\n${f.overview.length > 500 ? f.overview.slice(0, 500).trimEnd() + "…" : f.overview}` : "") +
        `\n\n[Ver no Letterboxd](${linkLbTmdb(f.id)})`,
      footer: { text: meuUsuario ? "Fora os que estão no seu diário recente · dados do TMDB" : "Dados do TMDB" },
    };
    const poster = posterTmdb(f.poster_path);
    if (poster) embed.thumbnail = { url: poster };
    return responder(env, inter, { embeds: [embed] });
  }

  // ---- Galera: filmes que os amigos amaram no Letterboxd
  if (!Object.keys(contas).length) return responder(env, inter, "Ninguém ligou o Letterboxd ainda. Use `/filme seguir usuario:NOME`.");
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
  candidatos.sort(() => Math.random() - 0.5);

  let escolha = null;
  let info = null;
  if (genero || nacional) {
    // Confere o gênero/país de cada candidato no TMDB (até 10 tentativas).
    try {
      for (const c of candidatos.filter((c) => c.e.tmdb).slice(0, 10)) {
        const d = await tmdb(env, `/movie/${c.e.tmdb}`);
        const okGenero = !genero || (d.genres || []).some((g) => g.id === GENEROS[genero][0]);
        const okPais = !nacional || (d.origin_country || []).includes("BR") || (d.production_countries || []).some((p) => p.iso_3166_1 === "BR");
        if (okGenero && okPais) { escolha = c; info = d; break; }
      }
    } catch (e) {
      return responder(env, inter, erroTmdb(e));
    }
  } else {
    escolha = candidatos[0] || null;
  }
  if (!escolha)
    return responder(env, inter,
      `Não achei nenhum filme${descricaoFiltro(genero, nacional)} que a galera amou recentemente e que você ainda não tenha visto. 🍿` +
      `\nTente \`/filme recomenda fonte:Geral\`${genero ? ` com o mesmo gênero` : ""}.`);

  const { e, f } = escolha;
  const embed = {
    color: COR_LB,
    author: { name: `🎲 Recomendação da galera${descricaoFiltro(genero, nacional)}` },
    title: (info?.title && info.title !== e.filme ? `${info.title} · ${nomeFilme(e)}` : nomeFilme(e)).slice(0, 256),
    url: paginaFilme(e),
    description: `${quemLb(f.usuario, f.c)} deu **${estrelas(e.nota)}**${e.curtiu ? " ❤️" : ""} ${quando(e.publicado)}.` +
      (e.tipo === "review" ? `\n[Ler a review](${e.link})` : "") + (meu ? "\nE você ainda não registrou esse. Bora ver? 🍿" : ""),
    footer: { text: "Letterboxd" },
  };
  if (info?.genres?.length) embed.fields = [{ name: "Gêneros", value: info.genres.map((g) => g.name).join(", "), inline: true }];
  if (e.poster) embed.thumbnail = { url: e.poster };
  return responder(env, inter, { embeds: [embed] });
}

async function cmdFilme(env, inter) {
  const busca = String(opcao(inter, "nome") || "").trim();
  const sem = (t) => String(t || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
  const palavras = sem(busca).split(/\s+/).filter(Boolean);
  const contas = await lerLetterboxd(env);
  if (!Object.keys(contas).length) return responder(env, inter, "Ninguém ligou o Letterboxd ainda. Use `/filme seguir usuario:NOME`.");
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
  const canal = opcao(inter, "canal") || inter.channel_id;
  try {
    await postarNoCanal(env, canal, { content: `✅ A partir de agora, os posts de **${NOMES_TIPO[tipo]}** aparecem aqui!` });
  } catch {
    return responder(env, inter,
      `Não consegui postar em <#${canal}>. 😕 O bot precisa das permissões **Ver canal**, **Enviar mensagens** e **Inserir links** lá ` +
      "(Editar canal → Permissões → adicione o bot). Depois use `/canal` de novo.");
  }
  await env.KV.put(`canal_${tipo}`, canal);
  const d = await destinos(env);
  const linha = (t) => `${NOMES_TIPO[t]} → ${d[t] ? `<#${d[t]}>` : env.DISCORD_WEBHOOK ? "webhook antigo" : "*nenhum*"}`;
  return responder(env, inter, `Feito! Configuração atual:\n${["musicas", "filmes", "resumo"].map(linha).join("\n")}`);
}

// ------------------------------------------------------------------ Amigo secreto de filmes

const COR_AMIGO = 0xe0245e;
const MAX_PARTICIPANTES = 20; // limite de requisições por execução do plano grátis
const DIAS_ACOMPANHAR = 45;
const idDe = (inter) => inter.member?.user?.id || inter.user?.id;
const chaveAmigo = (guild) => `amigo:${guild}`;
const lerAmigo = (env, guild) => env.KV.get(chaveAmigo(guild), "json");
const salvarAmigo = (env, a) => env.KV.put(chaveAmigo(a.guild), JSON.stringify(a));
const esperar = (ms) => new Promise((r) => setTimeout(r, ms));
const semAcento = (t) => String(t || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();

function ehAdmin(inter) {
  try {
    return (BigInt(inter.member?.permissions || "0") & 0x18n) !== 0n; // Administrador ou Gerenciar canais
  } catch {
    return false;
  }
}

// Lista de servidores com amigo secreto em andamento (o agendamento passa por eles).
async function indexarAmigo(env, guild, ativo) {
  const lista = new Set((await env.KV.get("amigos", "json")) || []);
  if (ativo) lista.add(guild);
  else lista.delete(guild);
  await env.KV.put("amigos", JSON.stringify([...lista]));
}

// "25/12" ou "25/12/2026" → 20h de Brasília (23h UTC) desse dia.
function lerPrazo(txt) {
  const m = String(txt || "").trim().match(/^(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?$/);
  if (!m) return null;
  const [, d, mes, ano] = m;
  const agora = new Date();
  const y = ano ? (Number(ano) < 100 ? 2000 + Number(ano) : Number(ano)) : agora.getUTCFullYear();
  let dt = new Date(Date.UTC(y, Number(mes) - 1, Number(d), 23, 0));
  if (dt.getUTCMonth() !== Number(mes) - 1) return null;
  if (!ano && dt < agora) dt = new Date(Date.UTC(y + 1, Number(mes) - 1, Number(d), 23, 0));
  return dt < agora ? null : dt.toISOString();
}
const dataBR = (iso) => {
  const d = new Date(new Date(iso).getTime() - 3 * 3600e3);
  return `${String(d.getUTCDate()).padStart(2, "0")}/${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
};

function decodificar(t) {
  return String(t || "")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&quot;/g, '"').replace(/&#039;|&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
}

// Aceita link do Letterboxd (letterboxd.com/film/x/, letterboxd.com/usuario/film/x/, boxd.it/xxxx) ou só o nome.
async function identificarFilme(texto) {
  const t = String(texto || "").trim();
  const m = t.match(/https?:\/\/(?:www\.)?(?:letterboxd\.com\/(?:[^/\s]+\/)?film\/([a-z0-9-]+)|boxd\.it\/[A-Za-z0-9]+)/i);
  if (!m) return { nome: t, slug: null, link: null, poster: null };
  let slug = m[1] ? m[1].toLowerCase() : null;
  let nome = null;
  let poster = null;
  try {
    const r = await fetch(m[1] ? `${LB}/film/${slug}/` : m[0], {
      headers: { "User-Agent": "Mozilla/5.0 (compatible; musicboard-discord-bot)" },
      redirect: "follow",
    });
    const final = String(r.url || "").match(/letterboxd\.com\/(?:[^/]+\/)?film\/([a-z0-9-]+)/i);
    if (final) slug = final[1].toLowerCase();
    if (r.ok) {
      const html = (await r.text()).slice(0, 80000);
      nome = decodificar((html.match(/<meta property="og:title" content="([^"]+)"/) || [])[1]) || null;
      poster = (html.match(/<meta property="og:image" content="([^"]+)"/) || [])[1] || null;
    }
  } catch {}
  if (!slug) return { nome: t, slug: null, link: null, poster: null };
  const bonito = slug.replace(/-/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
  return { nome: nome || bonito, slug, link: `${LB}/film/${slug}/`, poster };
}

const slugDoRegistro = (e) => (String(e.link || "").match(/\/film\/([a-z0-9-]+)\//i) || [])[1]?.toLowerCase();

function bateComIndicacao(e, ind) {
  if (ind.slug) return slugDoRegistro(e) === ind.slug;
  const alvo = semAcento(ind.nome).replace(/\b(19|20)\d{2}\b/g, "").trim();
  const titulo = semAcento(e.filme);
  return !!alvo && (titulo === alvo || (alvo.length >= 4 && (titulo.includes(alvo) || alvo.includes(titulo))));
}

async function mandarDM(env, usuarioId, payload) {
  const r = await fetch("https://discord.com/api/v10/users/@me/channels", {
    method: "POST",
    headers: { Authorization: `Bot ${env.DISCORD_BOT_TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify({ recipient_id: usuarioId }),
  });
  if (!r.ok) throw new Error(`DM ${r.status}`);
  await postarNoCanal(env, (await r.json()).id, payload);
}

const linkLetterboxdDe = (contas, discordId) => {
  const achado = Object.entries(contas).find(([, c]) => c.discord === discordId);
  return achado ? `${LB}/${achado[0]}/` : null;
};

function embedAberto(a) {
  return {
    color: COR_AMIGO,
    title: "🎁 Amigo secreto de filmes!",
    description:
      (a.tema ? `**Tema:** ${a.tema}\n` : "") +
      (a.prazo ? `**Revelação:** ${dataBR(a.prazo)} às 20h\n` : "") +
      `\nUse **\`/amigosecreto entrar\`** pra participar!\n` +
      `Depois do sorteio, cada um recebe no privado quem tirou e indica um filme com \`/amigosecreto indicar\`.`,
    footer: { text: `Organizado por quem criou · ${a.participantes.length} participante(s)` },
  };
}

async function revelarAmigo(env, a) {
  a.status = "revelado";
  a.reveladoEm = new Date().toISOString();
  await salvarAmigo(env, a);
  await postarNoCanal(env, a.canal, {
    embeds: [{ color: COR_AMIGO, title: "🎁 Hora da revelação do amigo secreto!", description: a.tema ? `Tema: **${a.tema}**` : "Vamos ver quem tirou quem... 👀" }],
  });
  for (const doador of Object.keys(a.pares)) {
    await esperar(800);
    const ind = a.indicacoes[doador];
    const embed = {
      color: COR_AMIGO,
      description: `<@${doador}> tirou <@${a.pares[doador]}>\n\n` +
        (ind
          ? `🎬 **${ind.link ? `[${ind.nome}](${ind.link})` : ind.nome}**` + (ind.mensagem ? `\n💬 *"${ind.mensagem}"*` : "")
          : "😶 ...e não indicou nenhum filme!"),
    };
    if (ind?.poster) embed.thumbnail = { url: ind.poster };
    await postarNoCanal(env, a.canal, { embeds: [embed], allowed_mentions: { parse: [] } });
  }
  await postarNoCanal(env, a.canal, {
    content: "🍿 Agora é assistir! Quando alguém registrar no Letterboxd o filme que ganhou, eu aviso aqui com a nota.",
  });
}

function embedResultado(a, final) {
  const linhas = Object.keys(a.pares).map((doador) => {
    const ind = a.indicacoes[doador];
    const v = a.assistidos[doador];
    const filme = ind ? (ind.link ? `[${ind.nome}](${ind.link})` : ind.nome) : "*nada*";
    const status = v ? `${v.nota ? estrelasCurtas(v.nota) : "sem nota"}${v.curtiu ? " ❤️" : ""}` : ind ? "⏳ ainda não viu" : "";
    return { doador, nota: v?.nota || 0, curtiu: !!v?.curtiu, txt: `<@${doador}> → <@${a.pares[doador]}>: ${filme} · ${status}` };
  });
  const vistos = linhas.filter((l) => a.assistidos[l.doador]).sort((x, y) => y.nota - x.nota || y.curtiu - x.curtiu);
  const fields = [];
  if (vistos.length && vistos[0].nota)
    fields.push({ name: "🏆 Melhor presente", value: `<@${vistos[0].doador}> acertou em cheio com ${a.indicacoes[vistos[0].doador].nome} (${estrelasCurtas(vistos[0].nota)})` });
  return {
    color: COR_AMIGO,
    title: final ? "🏁 Resultado final do amigo secreto" : "🎁 Amigo secreto — andamento",
    description: linhas.map((l) => l.txt).join("\n").slice(0, 4000),
    fields,
  };
}

async function cmdAmigo(env, inter, acao) {
  const guild = inter.guild_id;
  if (!guild) return responder(env, inter, "O amigo secreto só funciona dentro de um servidor.");
  const eu = idDe(inter);
  const a = await lerAmigo(env, guild);
  const ativo = !!a && ["inscricoes", "sorteado"].includes(a.status);
  const pode = a && (a.criador === eu || ehAdmin(inter));

  if (acao === "criar") {
    if (ativo) return responder(env, inter, `Já tem um amigo secreto em andamento (${a.status === "inscricoes" ? "inscrições abertas" : "já sorteado"}). Termine ou use \`/amigosecreto cancelar\`.`);
    const prazoTxt = opcao(inter, "prazo");
    const prazo = prazoTxt ? lerPrazo(prazoTxt) : null;
    if (prazoTxt && !prazo) return responder(env, inter, "Não entendi o prazo. Use o formato **dia/mês**, tipo `25/12`, e uma data que ainda não passou.");
    const novo = {
      guild, criador: eu, canal: inter.channel_id, tema: (opcao(inter, "tema") || "").trim() || null, prazo,
      status: "inscricoes", participantes: [eu], pares: {}, indicacoes: {}, assistidos: {}, criadoEm: new Date().toISOString(),
    };
    await salvarAmigo(env, novo);
    await indexarAmigo(env, guild, true);
    return responder(env, inter, { content: `<@${eu}> abriu um amigo secreto de filmes e já está dentro!`, embeds: [embedAberto(novo)] });
  }

  if (!a || (!ativo && !["participantes", "meu"].includes(acao)))
    return responder(env, inter, "Não tem nenhum amigo secreto em andamento. Crie um com `/amigosecreto criar`.");

  if (acao === "entrar") {
    if (a.status !== "inscricoes") return responder(env, inter, "As inscrições já fecharam: o sorteio já foi feito. 😕");
    if (a.participantes.includes(eu)) return responder(env, inter, "Você já está participando! 🎁");
    if (a.participantes.length >= MAX_PARTICIPANTES) return responder(env, inter, `Chegou no limite de ${MAX_PARTICIPANTES} participantes.`);
    a.participantes.push(eu);
    await salvarAmigo(env, a);
    return responder(env, inter, `🎁 <@${eu}> entrou no amigo secreto! Agora são **${a.participantes.length}** participantes.`);
  }

  if (acao === "sair") {
    if (a.status !== "inscricoes") return responder(env, inter, "Não dá pra sair depois do sorteio. Fale com quem organizou.");
    if (!a.participantes.includes(eu)) return responder(env, inter, "Você não está participando.");
    a.participantes = a.participantes.filter((p) => p !== eu);
    await salvarAmigo(env, a);
    return responder(env, inter, `<@${eu}> saiu do amigo secreto. Ficaram **${a.participantes.length}** participantes.`);
  }

  if (acao === "participantes") {
    if (!ativo) return responder(env, inter, { embeds: [embedResultado(a, a.status === "encerrado")] });
    const linhas = a.participantes.map((p) =>
      `• <@${p}>` + (a.status === "sorteado" ? (a.indicacoes[p] ? " ✅ já indicou" : " ⏳ falta indicar") : "") + (p === a.criador ? " 👑" : "")
    );
    return responder(env, inter, {
      embeds: [{
        color: COR_AMIGO,
        title: `🎁 Amigo secreto — ${a.status === "inscricoes" ? "inscrições abertas" : "sorteado"}`,
        description: (a.tema ? `**Tema:** ${a.tema}\n` : "") + (a.prazo ? `**Revelação:** ${dataBR(a.prazo)} às 20h\n` : "") +
          `\n**${a.participantes.length} participantes:**\n${linhas.join("\n")}`,
        footer: { text: "👑 = quem organizou" },
      }],
    });
  }

  if (acao === "meu") {
    if (a.status === "inscricoes") return responder(env, inter, "O sorteio ainda não foi feito. ⏳");
    if (!a.pares[eu]) return responder(env, inter, "Você não está participando desse amigo secreto.");
    const alvo = a.pares[eu];
    const lb = linkLetterboxdDe(await lerLetterboxd(env), alvo);
    const ind = a.indicacoes[eu];
    return responder(env, inter,
      `🤫 Você tirou **<@${alvo}>**!` + (a.tema ? `\nTema: **${a.tema}**` : "") +
      (lb ? `\nDá uma olhada no gosto dela: ${lb}` : "") +
      (ind ? `\n\nSua indicação: **${ind.nome}**${ind.mensagem ? ` — *"${ind.mensagem}"*` : ""}` : "\n\nIndique com `/amigosecreto indicar filme:LINK_DO_LETTERBOXD`.") +
      (a.prazo && a.status === "sorteado" ? `\nRevelação: ${dataBR(a.prazo)} às 20h.` : ""));
  }

  if (acao === "indicar") {
    if (a.status !== "sorteado") return responder(env, inter, "Ainda não dá pra indicar: o sorteio não foi feito. ⏳");
    if (!a.pares[eu]) return responder(env, inter, "Você não está participando desse amigo secreto.");
    const filme = await identificarFilme(opcao(inter, "filme"));
    if (!filme.nome) return responder(env, inter, "Me diga qual filme. 🙂");
    const mensagem = (opcao(inter, "mensagem") || "").trim() || null;
    a.indicacoes[eu] = { ...filme, mensagem, em: new Date().toISOString() };
    await salvarAmigo(env, a);
    const faltam = a.participantes.filter((p) => !a.indicacoes[p]).length;
    if (!faltam) {
      await postarNoCanal(env, a.canal, {
        content: `🎉 Todo mundo já indicou seu filme no amigo secreto!` + (a.prazo ? ` A revelação é dia ${dataBR(a.prazo)} às 20h.` : ` <@${a.criador}>, já pode revelar com \`/amigosecreto revelar\`.`),
        allowed_mentions: { users: [a.criador] },
      }).catch(() => {});
    }
    return responder(env, inter,
      `🎁 Anotado! Você indicou **${filme.link ? `[${filme.nome}](${filme.link})` : filme.nome}** pra <@${a.pares[eu]}>.` +
      (mensagem ? `\n💬 *"${mensagem}"*` : "") +
      `\nPode trocar usando o comando de novo até a revelação.` +
      (filme.slug ? "" : "\n\n💡 Dica: cole o **link do filme no Letterboxd** pra eu reconhecer certinho quando a pessoa assistir."));
  }

  // Daqui pra baixo, só quem organizou ou admins.
  if (!pode) return responder(env, inter, "Só quem criou o amigo secreto ou um admin pode fazer isso.");

  if (acao === "sortear") {
    if (a.status !== "inscricoes") return responder(env, inter, "O sorteio já foi feito.");
    if (a.participantes.length < 3) return responder(env, inter, `Precisa de pelo menos 3 participantes (tem ${a.participantes.length}).`);
    // Embaralha e forma uma roda: cada um tira o próximo, ninguém tira a si mesmo.
    const roda = [...a.participantes];
    for (let i = roda.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [roda[i], roda[j]] = [roda[j], roda[i]];
    }
    a.pares = Object.fromEntries(roda.map((p, i) => [p, roda[(i + 1) % roda.length]]));
    a.status = "sorteado";
    a.sorteadoEm = new Date().toISOString();
    await salvarAmigo(env, a);

    const contas = await lerLetterboxd(env);
    const semDM = [];
    for (const [doador, alvo] of Object.entries(a.pares)) {
      const lb = linkLetterboxdDe(contas, alvo);
      try {
        await mandarDM(env, doador, {
          embeds: [{
            color: COR_AMIGO,
            title: "🤫 Amigo secreto de filmes",
            description: `Você tirou **<@${alvo}>**!` + (a.tema ? `\n\n**Tema:** ${a.tema}` : "") +
              (lb ? `\n\nDá uma olhada no Letterboxd pra sacar o gosto: ${lb}` : "") +
              `\n\nNo servidor, indique o filme com **\`/amigosecreto indicar\`** (de preferência colando o link do Letterboxd).` +
              (a.prazo ? `\nRevelação: **${dataBR(a.prazo)} às 20h**.` : ""),
          }],
        });
      } catch {
        semDM.push(doador);
      }
    }
    return responder(env, inter,
      `🎲 **Sorteio feito!** ${roda.length} participantes. Cada um recebeu no privado quem tirou.` +
      (semDM.length ? `\n\n📪 Não consegui mandar DM pra ${semDM.map((p) => `<@${p}>`).join(", ")}: usem \`/amigosecreto meu\` pra ver quem tiraram.` : "") +
      `\n\nAgora é só indicar com \`/amigosecreto indicar\`. 🎬`);
  }

  if (acao === "revelar") {
    if (a.status !== "sorteado") return responder(env, inter, a.status === "inscricoes" ? "Ainda falta sortear." : "Já foi revelado.");
    await responder(env, inter, a.canal === inter.channel_id ? "🥁 Revelando..." : `🥁 Revelando em <#${a.canal}>...`);
    await revelarAmigo(env, a);
    return;
  }

  if (acao === "cancelar") {
    await env.KV.put(chaveAmigo(guild), "null");
    await indexarAmigo(env, guild, false);
    return responder(env, inter, "Amigo secreto cancelado. 🗑️");
  }

  return responder(env, inter, "Comando desconhecido.");
}

// Agendamento: revela no prazo e acompanha no Letterboxd quem assistiu o presente.
async function checarAmigos(env) {
  const guilds = (await env.KV.get("amigos", "json")) || [];
  if (!guilds.length) return;
  let contas = null;
  const feeds = {};
  for (const guild of guilds) {
    const a = await lerAmigo(env, guild);
    if (!a) { await indexarAmigo(env, guild, false); continue; }
    try {
      if (a.status === "sorteado" && a.prazo && new Date() >= new Date(a.prazo)) {
        await revelarAmigo(env, a);
        continue;
      }
      if (a.status !== "revelado") continue;

      contas ??= await lerLetterboxd(env);
      let mudou = false;
      for (const [doador, alvo] of Object.entries(a.pares)) {
        const ind = a.indicacoes[doador];
        if (!ind || a.assistidos[doador]) continue;
        const usuario = Object.entries(contas).find(([, c]) => c.discord === alvo)?.[0];
        if (!usuario) continue;
        feeds[usuario] ??= await feedLetterboxd(usuario).then((f) => f?.itens || []).catch(() => []);
        const e = feeds[usuario].find((x) => x.publicado >= a.sorteadoEm && bateComIndicacao(x, ind));
        if (!e) continue;
        a.assistidos[doador] = { nota: e.nota, curtiu: e.curtiu, link: e.link, em: e.publicado };
        await somarPontos(env, { [doador]: 3, [alvo]: 2 }).catch(() => {});
        mudou = true;
        const embed = {
          color: COR_AMIGO,
          description: `🍿 <@${alvo}> assistiu o presente de <@${doador}>!\n\n**[${nomeFilme(e)}](${e.link})**\n` +
            `${e.nota ? `**${estrelas(e.nota)}**` : "*sem nota*"}${e.curtiu ? "  ·  ❤️" : ""}` +
            (e.texto ? `\n\n${e.spoiler ? `||${e.texto.slice(0, 1500)}||` : e.texto.slice(0, 1500)}` : ""),
        };
        if (e.poster || ind.poster) embed.thumbnail = { url: e.poster || ind.poster };
        await postarNoCanal(env, a.canal, { embeds: [embed], allowed_mentions: { parse: [] } });
      }

      const pendentes = Object.keys(a.pares).filter((d) => a.indicacoes[d] && !a.assistidos[d]);
      const venceu = Date.now() - new Date(a.reveladoEm).getTime() > DIAS_ACOMPANHAR * 864e5;
      if (!pendentes.length || venceu) {
        await postarNoCanal(env, a.canal, { embeds: [embedResultado(a, true)], allowed_mentions: { parse: [] } });
        a.status = "encerrado";
        await salvarAmigo(env, a);
        await indexarAmigo(env, guild, false);
      } else if (mudou) {
        await salvarAmigo(env, a);
      }
    } catch (e) {
      console.log(`Amigo secreto ${guild}: ${e}`);
    }
  }
}

// ------------------------------------------------------------------ Clube semanal (álbum e filme)
// Segunda 12h (Brasília) sorteia; domingo 19h revela as notas da galera.

const COR_CLUBE = 0x5865f2;
const lerClube = async (env) => (await env.KV.get("clube", "json")) || { album: { ativo: false, historico: [] }, filme: { ativo: false, historico: [] } };
const salvarClube = (env, c) => env.KV.put("clube", JSON.stringify(c));
const NOME_CLUBE = { album: "📀 Clube do álbum", filme: "🎬 Clube do filme" };

async function escolherAlbum(env, seguidos, historico) {
  const usados = new Set(historico.map(String));
  // Às vezes vem do que a galera amou, às vezes dos clássicos bem avaliados.
  if (Math.random() < 0.6) {
    const galera = await notasRecentesDaGalera(seguidos, 90, 40);
    const amados = galera.flatMap((g) => g.notas.filter((n) => n.rating >= 9 && n.content?.type === "album" && !usados.has(String(n.content.id))).map((n) => ({ n, g })));
    if (amados.length) {
      const { n, g } = amados[Math.floor(Math.random() * amados.length)];
      const c = n.content;
      return { id: c.id, titulo: c.title, artista: c.artist?.name || "", link: linkObra(c), capa: c.cover_medium || c.cover || null, motivo: `${quemE(g.nome, g.cfg)} deu ${estrelasCurtas(n.rating)}` };
    }
  }
  const a = (await albunsBemAvaliados(null)).find((x) => !usados.has(String(x.id)));
  if (!a) return null;
  return { id: a.id, titulo: a.title, artista: a.artist?.name || "", link: linkObra(a), capa: a.cover_medium || a.cover || null, motivo: `⭐ ${(a.average_rating / 2).toFixed(1)}/5 no Musicboard` };
}

async function escolherFilme(env, historico) {
  const usados = new Set(historico.map(String));
  const contas = await lerLetterboxd(env);
  if (Math.random() < 0.6 && Object.keys(contas).length) {
    const feeds = await feedsDaGalera(env, contas);
    const amados = feeds.flatMap((f) => f.itens.filter((e) => e.tmdb && e.nota >= 9 && !usados.has(String(e.tmdb))).map((e) => ({ e, f })));
    if (amados.length) {
      const { e, f } = amados[Math.floor(Math.random() * amados.length)];
      return { tmdb: e.tmdb, titulo: e.filme, ano: e.ano, link: paginaFilme(e), poster: e.poster, motivo: `${quemLb(f.usuario, f.c)} deu ${estrelasCurtas(e.nota)}` };
    }
  }
  try {
    const p = 1 + Math.floor(Math.random() * 5);
    const lista = ((await tmdb(env, "/discover/movie", { sort_by: "vote_average.desc", "vote_count.gte": 2000, page: p }))?.results || [])
      .filter((f) => !usados.has(String(f.id)));
    const f = lista[Math.floor(Math.random() * lista.length)];
    if (!f) return null;
    return {
      tmdb: String(f.id), titulo: f.title, ano: (f.release_date || "").slice(0, 4), link: linkLbTmdb(f.id),
      poster: posterTmdb(f.poster_path), motivo: `⭐ ${Number(f.vote_average).toFixed(1)}/10 no TMDB`,
    };
  } catch {
    return null;
  }
}

async function sortearClube(env, tipo, clube) {
  const c = clube[tipo];
  const escolha = tipo === "album" ? await escolherAlbum(env, await lerSeguidos(env), c.historico) : await escolherFilme(env, c.historico);
  if (!escolha) return null;
  c.atual = { ...escolha, desde: new Date().toISOString(), revelado: false };
  c.historico = [...c.historico, escolha.id || escolha.tmdb].slice(-100);
  await salvarClube(env, clube);
  const d = await destinos(env);
  const nome = tipo === "album" ? `${escolha.titulo}${escolha.artista ? ` — ${escolha.artista}` : ""}` : `${escolha.titulo}${escolha.ano ? ` (${escolha.ano})` : ""}`;
  const embed = {
    color: COR_CLUBE,
    title: `${NOME_CLUBE[tipo]} da semana`,
    description: `**[${nome}](${escolha.link})**\nEscolhido porque ${escolha.motivo}.\n\n` +
      (tipo === "album"
        ? "🎧 Ouçam e deem nota no **Musicboard** até **domingo às 19h**, quando eu revelo as notas da galera!"
        : "🍿 Assistam e registrem no **Letterboxd** até **domingo às 19h**, quando eu revelo as notas da galera!"),
  };
  const img = escolha.capa || escolha.poster;
  if (img) embed.thumbnail = { url: img };
  await postar(env, (await automacao(env, "clube", tipo)).canal, { embeds: [embed], allowed_mentions: { parse: [] } });
  return c.atual;
}

// Quem da galera já deu nota pra escolha atual.
async function notasDoClube(env, tipo, atual) {
  if (tipo === "album") {
    const seguidos = await lerSeguidos(env);
    const res = await Promise.all(ativos(seguidos).map(async ([nome, cfg]) => {
      try {
        const r = (await mb("/ratings/", { creator: cfg.uid, content_id: atual.id, limit: 1 }))?.results?.[0];
        return { id: cfg.discord, quem: quemE(nome, cfg), nota: r?.rating || null, review: !!r?.review_uid, curtiu: false };
      } catch {
        return { quem: quemE(nome, cfg), nota: null };
      }
    }));
    return res;
  }
  const feeds = await feedsDaGalera(env, await lerLetterboxd(env));
  return feeds.map((f) => {
    const e = f.itens.find((x) => String(x.tmdb) === String(atual.tmdb));
    return { id: f.c.discord, quem: quemLb(f.usuario, f.c), nota: e ? e.nota || 0 : null, curtiu: !!e?.curtiu, review: e?.tipo === "review" };
  });
}

async function revelarClube(env, tipo, clube) {
  const c = clube[tipo];
  const atual = c.atual;
  const notas = await notasDoClube(env, tipo, atual);
  const deram = notas.filter((n) => n.nota !== null).sort((a, b) => (b.nota || 0) - (a.nota || 0));
  const faltou = notas.filter((n) => n.nota === null);
  const comNota = deram.filter((n) => n.nota);
  const m = media(comNota.map((n) => n.nota));
  const nome = tipo === "album" ? `${atual.titulo}${atual.artista ? ` — ${atual.artista}` : ""}` : `${atual.titulo}${atual.ano ? ` (${atual.ano})` : ""}`;
  const embed = {
    color: COR_CLUBE,
    title: `${NOME_CLUBE[tipo]}: as notas da galera!`,
    description: `**[${nome}](${atual.link})**\n\n` +
      (deram.length
        ? (comNota.length ? `**Média: ${estrelasCurtas(Math.round(m))} (${(m / 2).toFixed(1)})**\n\n` : "") +
          deram.map((n) => `${n.nota ? estrelasCurtas(n.nota) : "sem nota"}${n.curtiu ? " ❤️" : ""}${n.review ? " 📝" : ""} ${n.quem}`).join("\n")
        : "Ninguém deu nota essa semana. 😴") +
      (faltou.length ? `\n\n${tipo === "album" ? "🙉 Não ouviram" : "🙈 Não viram"}: ${faltou.map((n) => n.quem).join(", ")}` : ""),
    footer: { text: "Segunda às 12h sai a próxima escolha!" },
  };
  const img = atual.capa || atual.poster;
  if (img) embed.thumbnail = { url: img };
  const d = await destinos(env);
  await postar(env, (await automacao(env, "clube", tipo)).canal, { embeds: [embed], allowed_mentions: { parse: [] } });
  atual.revelado = true;
  await salvarClube(env, clube);
  await somarPontos(env, Object.fromEntries(deram.filter((n) => n.id).map((n) => [n.id, 3]))).catch(() => {});
}

async function cmdClube(env, inter, acao) {
  const clube = await lerClube(env);
  const tipo = opcao(inter, "tipo");

  if (acao === "atual") {
    const blocos = [];
    for (const t of ["album", "filme"]) {
      const c = clube[t];
      if (!c.ativo || !c.atual) { blocos.push(`**${NOME_CLUBE[t]}:** ${c.ativo ? "sorteio na próxima segunda" : "desligado"}`); continue; }
      const a = c.atual;
      const nome = t === "album" ? `${a.titulo}${a.artista ? ` — ${a.artista}` : ""}` : `${a.titulo}${a.ano ? ` (${a.ano})` : ""}`;
      let linha = `**${NOME_CLUBE[t]}:** [${nome}](${a.link})`;
      if (a.revelado) linha += "\n*Notas já reveladas. A próxima escolha sai segunda às 12h.*";
      else {
        const ja = (await notasDoClube(env, t, a)).filter((n) => n.nota !== null);
        linha += `\n${ja.length ? `✅ Já ${t === "album" ? "ouviram" : "viram"}: ${ja.map((n) => n.quem).join(", ")}` : "Ninguém deu nota ainda."} · revelação domingo às 19h`;
      }
      blocos.push(linha);
    }
    return responder(env, inter, { embeds: [{ color: COR_CLUBE, title: "📅 Clube da semana", description: blocos.join("\n\n") }] });
  }

  if (!ehAdmin(inter)) return responder(env, inter, "Só admins podem mexer no clube. Use `/clube atual` pra ver as escolhas da semana.");
  if (!NOME_CLUBE[tipo]) return responder(env, inter, "Tipo inválido.");
  const c = clube[tipo];

  if (acao === "ativar") {
    c.ativo = true;
    await salvarClube(env, clube);
    if (c.atual && !c.atual.revelado) return responder(env, inter, `${NOME_CLUBE[tipo]} ligado! A escolha atual continua valendo.`);
    const novo = await sortearClube(env, tipo, clube);
    if (!novo) return responder(env, inter, `${NOME_CLUBE[tipo]} ligado, mas não achei nada pra sortear agora.` + (tipo === "filme" ? " Precisa ter alguém com Letterboxd ligado ou a chave do TMDB." : "") + " Tento de novo na segunda.");
    return responder(env, inter, `${NOME_CLUBE[tipo]} ligado! Já sorteei a primeira escolha: **${novo.titulo}**. 🎉`);
  }

  if (acao === "desativar") {
    c.ativo = false;
    await salvarClube(env, clube);
    return responder(env, inter, `${NOME_CLUBE[tipo]} desligado.`);
  }

  if (acao === "proximo") {
    if (c.atual && !c.atual.revelado) await revelarClube(env, tipo, clube);
    const novo = await sortearClube(env, tipo, clube);
    return responder(env, inter, novo ? `Pronto! Revelei as notas e sorteei a próxima: **${novo.titulo}**.` : "Revelei as notas, mas não achei nada pra sortear agora.");
  }
  return responder(env, inter, "Comando desconhecido.");
}

async function checarClube(env) {
  const agora = new Date();
  const dia = agora.getUTCDay();
  const hora = agora.getUTCHours();
  const revelar = dia === 0 && hora === 22; // domingo 19h Brasília
  const sortear = dia === 1 && hora === 15; // segunda 12h Brasília
  if (!revelar && !sortear) return;
  const clube = await lerClube(env);
  for (const tipo of ["album", "filme"]) {
    const c = clube[tipo];
    if (!c.ativo) continue;
    try {
      // Só revela se a escolha tiver pelo menos 2 dias (quem ligou numa sexta tem até o outro domingo).
      if (revelar && c.atual && !c.atual.revelado && Date.now() - new Date(c.atual.desde).getTime() > 2 * 864e5)
        await revelarClube(env, tipo, clube);
      if (sortear && (!c.atual || c.atual.revelado)) await sortearClube(env, tipo, clube);
    } catch (e) {
      console.log(`Clube ${tipo}: ${e}`);
    }
  }
}

// ------------------------------------------------------------------ /perfil: cartão de música + cinema

function avatarDiscord(id, u) {
  if (u?.avatar) return `https://cdn.discordapp.com/avatars/${id}/${u.avatar}.${u.avatar.startsWith("a_") ? "gif" : "png"}?size=256`;
  try {
    return `https://cdn.discordapp.com/embed/avatars/${Number((BigInt(id) >> 22n) % 6n)}.png`;
  } catch {
    return null;
  }
}

async function statsMusica(cfg) {
  const contar = async (extra) => (await mb("/ratings/", { creator: cfg.uid, limit: 1, ...extra }))?.count || 0;
  const [recentes, reviews, favs, ...porNota] = await Promise.all([
    mb("/ratings/", { creator: cfg.uid, limit: 30 }),
    mb("/reviews/", { creator: cfg.uid, limit: 1 }).then((d) => d?.count || 0),
    mb("/favorite_albums/", { creator: cfg.uid, limit: 20 }).then((d) => d?.results || []).catch(() => []),
    ...Array.from({ length: 10 }, (_, i) => contar({ rating: i + 1 })),
  ]);
  const lista = recentes?.results || [];
  const comNota = porNota.reduce((a, b) => a + b, 0);
  return {
    total: recentes?.count || 0,
    reviews,
    media: comNota ? porNota.reduce((s, c, i) => s + c * (i + 1), 0) / comNota : 0,
    favorita: porNota.indexOf(Math.max(...porNota)) + 1,
    semana: lista.filter((n) => n.created_at >= dias(7)).length,
    mes: lista.filter((n) => n.created_at >= dias(30)).length,
    ultima: lista[0] || null,
    favorito: [...favs].sort((a, b) => a.priority - b.priority)[0]?.album || null,
  };
}

function statsCinema(itens) {
  const comNota = itens.filter((e) => e.nota);
  const decadas = {};
  for (const e of itens) if (e.ano) decadas[`${String(e.ano).slice(0, 3)}0`] = (decadas[`${String(e.ano).slice(0, 3)}0`] || 0) + 1;
  return {
    total: itens.length,
    media: media(comNota.map((e) => e.nota)),
    temNota: comNota.length > 0,
    curtidos: itens.filter((e) => e.curtiu).length,
    rewatches: itens.filter((e) => e.rewatch).length,
    reviews: itens.filter((e) => e.tipo === "review").length,
    semana: itens.filter((e) => e.publicado >= dias(7)).length,
    mes: itens.filter((e) => e.publicado >= dias(30)).length,
    decada: Object.entries(decadas).sort((a, b) => b[1] - a[1])[0]?.[0] || null,
    decadaQtd: Object.values(decadas).sort((a, b) => b - a)[0] || 0,
    ultimo: itens[0] || null,
    melhor: [...comNota].sort((a, b) => b.nota - a.nota || b.curtiu - a.curtiu)[0] || null,
  };
}

function medalhas(m, c) {
  const lista = [];
  const medias = [m && m.total ? m.media : null, c && c.temNota ? c.media : null].filter((x) => x !== null);
  const geral = media(medias);
  if (m && m.semana >= 10) lista.push("🎧 Viciado em música");
  if (c && c.semana >= 5) lista.push("🍿 Maratonista");
  if (m && m.total >= 500) lista.push("🏅 Veterano do Musicboard");
  if (medias.length && geral >= 8) lista.push("😇 Coração mole");
  if (medias.length && geral && geral <= 6) lista.push("🧐 Crítico exigente");
  if ((m && m.total >= 10 && m.reviews / m.total >= 0.25) || (c && c.total >= 5 && c.reviews / c.total >= 0.3)) lista.push("✍️ Escritor");
  if (c && c.total >= 5 && c.curtidos / c.total >= 0.5) lista.push("❤️ Apaixonado por cinema");
  if (c && c.rewatches >= 3) lista.push("🔁 Nostálgico");
  if (c && c.decada && Number(c.decada) <= 1990 && c.decadaQtd >= 2 && c.decadaQtd / c.total >= 0.3) lista.push("📼 Old school");
  if (m && c && m.total && c.temNota && Math.abs(m.media - c.media) >= 2) lista.push("🎭 Duas faces");
  return lista.slice(0, 4);
}

async function cmdPerfilGeral(env, inter) {
  const eu = inter.member?.user?.id || inter.user?.id;
  const id = opcao(inter, "membro") || eu;
  const resolvido = inter.data.resolved || {};
  const usuario = id === eu ? inter.member?.user || inter.user : resolvido.users?.[id];
  const apelido = id === eu ? inter.member?.nick : resolvido.members?.[id]?.nick;
  const nome = apelido || usuario?.global_name || usuario?.username || "Perfil";

  const seguidos = await lerSeguidos(env);
  const contas = await lerLetterboxd(env);
  const mbEntrada = Object.entries(seguidos).find(([, c]) => c.discord === id && c.uid);
  const lbEntrada = Object.entries(contas).find(([, c]) => c.discord === id);
  if (!mbEntrada && !lbEntrada)
    return responder(env, inter, (id === eu ? "Você ainda não ligou nenhuma conta." : `<@${id}> ainda não ligou nenhuma conta.`) +
      " Use `/musica seguir usuario:NOME` (Musicboard) e/ou `/filme seguir usuario:NOME` (Letterboxd).");

  const [m, c] = await Promise.all([
    mbEntrada ? statsMusica(mbEntrada[1]).catch(() => null) : null,
    lbEntrada ? feedLetterboxd(lbEntrada[0]).then((f) => (f ? statsCinema(f.itens) : null)).catch(() => null) : null,
  ]);

  const fields = [];
  if (mbEntrada) {
    const user = mbEntrada[1].perfil?.username || mbEntrada[0];
    fields.push({
      name: "🎵 Música",
      inline: true,
      value: m
        ? [
            `**${m.total}** nota${m.total === 1 ? "" : "s"} · **${m.reviews}** review${m.reviews === 1 ? "" : "s"}`,
            m.media ? `Média ${estrelasCurtas(Math.round(m.media))} (${(m.media / 2).toFixed(1)})` : null,
            m.favorita ? `Nota que mais dá: ${estrelasCurtas(m.favorita)}` : null,
            m.favorito ? `💿 Favorito: [${nomeObra(m.favorito)}](${linkObra(m.favorito)})` : null,
            m.ultima ? `🕐 Última: ${m.ultima.rating ? estrelasCurtas(m.ultima.rating) + " " : ""}[${nomeObra(m.ultima.content || {})}](${linkObra(m.ultima.content || {})}) ${quando(m.ultima.created_at)}` : null,
            `[Ver no Musicboard](${SITE}/${user}/)`,
          ].filter(Boolean).join("\n").slice(0, 1024)
        : "Não consegui ler o Musicboard agora.",
    });
  } else fields.push({ name: "🎵 Música", inline: true, value: "Não ligado.\n`/musica seguir`" });

  if (lbEntrada) {
    fields.push({
      name: "🎬 Cinema",
      inline: true,
      value: c
        ? [
            `**${c.total}** filme${c.total === 1 ? "" : "s"} recente${c.total === 1 ? "" : "s"} · **${c.reviews}** review${c.reviews === 1 ? "" : "s"}`,
            c.temNota ? `Média ${estrelasCurtas(Math.round(c.media))} (${(c.media / 2).toFixed(1)})` : null,
            `❤️ ${c.curtidos} curtido${c.curtidos === 1 ? "" : "s"} · 🔁 ${c.rewatches} rewatch${c.rewatches === 1 ? "" : "es"}`,
            c.decada ? `📅 Década favorita: anos ${c.decada.slice(2)}` : null,
            c.melhor ? `🏆 Destaque: [${nomeFilme(c.melhor)}](${paginaFilme(c.melhor)}) ${estrelasCurtas(c.melhor.nota)}` : null,
            c.ultimo ? `🕐 Último: [${nomeFilme(c.ultimo)}](${paginaFilme(c.ultimo)}) ${quando(c.ultimo.publicado)}` : null,
            `[Ver no Letterboxd](${LB}/${lbEntrada[0]}/)`,
          ].filter(Boolean).join("\n").slice(0, 1024)
        : "Não consegui ler o Letterboxd agora.",
    });
  } else fields.push({ name: "🎬 Cinema", inline: true, value: "Não ligado.\n`/filme seguir`" });

  const linhas = [];
  const pts = (await lerPontos(env)).pts[id] || 0;
  const badges = medalhas(m, c);
  if (badges.length) linhas.push(badges.map((b) => `\`${b}\``).join(" "));
  if (m || c) {
    const mesM = m?.mes || 0;
    const mesC = c?.mes || 0;
    if (mesM || mesC)
      linhas.push(`**Último mês:** ${mesM} nota${mesM === 1 ? "" : "s"} de música · ${mesC} filme${mesC === 1 ? "" : "s"}` +
        (mesM && mesC ? (mesM > mesC * 2 ? " · mais na vibe da música 🎶" : mesC > mesM * 2 ? " · mais na vibe do cinema 🎞️" : " · equilibrado ⚖️") : ""));
    else linhas.push("*Sem atividade no último mês.* 😴");
  }
  if (pts) linhas.push(`🏆 **${pts}** ponto${pts === 1 ? "" : "s"} em ${nomeMes(mesAtual())}`);

  const embed = {
    color: COR,
    author: { name: `Perfil de ${nome}` },
    description: (`<@${id}>\n` + linhas.join("\n")).slice(0, 4000),
    fields,
    footer: { text: "Música: Musicboard · Cinema: diário recente do Letterboxd" },
  };
  const avatar = avatarDiscord(id, usuario);
  if (avatar) embed.thumbnail = { url: avatar };
  const capa = m?.favorito?.cover_medium || m?.favorito?.cover || m?.ultima?.content?.cover_medium || c?.melhor?.poster;
  if (capa) embed.image = { url: capa };
  return responder(env, inter, { embeds: [embed] });
}

// ------------------------------------------------------------------ Pontos do mês

const COR_PONTOS = 0xf1c40f;
const mesAtual = () => new Date(Date.now() - 3 * 3600e3).toISOString().slice(0, 7); // "2026-12" no horário de Brasília
const NOMES_MES = ["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];
const nomeMes = (m) => `${NOMES_MES[Number(m.slice(5, 7)) - 1]} de ${m.slice(0, 4)}`;
const lerPontos = async (env) => (await env.KV.get("pontos", "json")) || { mes: mesAtual(), pts: {}, historico: [], cargo: null };

// Soma pontos de várias pessoas numa gravação só. mapa = { discordId: pontos }
async function somarPontos(env, mapa) {
  const entradas = Object.entries(mapa).filter(([id, n]) => id && id !== "undefined" && n);
  if (!entradas.length) return;
  const p = await lerPontos(env);
  if (p.mes !== mesAtual()) return; // a virada do mês ainda não rodou; ela zera tudo logo em seguida
  for (const [id, n] of entradas) p.pts[id] = (p.pts[id] || 0) + n;
  await env.KV.put("pontos", JSON.stringify(p));
}

const COMO_GANHAR =
  "🎵 Nota no Musicboard: **1** (+1 se tiver review)\n" +
  "🎬 Filme no Letterboxd: **1** (+1 se tiver review)\n" +
  "📅 Avaliar a escolha do clube da semana: **3**\n" +
  "🎁 Amigo secreto: **3** pra quem deu o presente e **2** pra quem assistiu\n" +
  "🎯 Acertar o *quem deu essa nota*: **2**\n" +
  "⬆️ Maior ou menor: **1** a cada 2 acertos seguidos";

async function cmdPontos(env, inter, acao) {
  const p = await lerPontos(env);
  const eu = inter.member?.user?.id || inter.user?.id;
  const ranking = Object.entries(p.pts).sort((a, b) => b[1] - a[1]);

  if (acao === "ver") {
    const id = opcao(inter, "membro") || eu;
    const pos = ranking.findIndex(([x]) => x === id);
    return responder(env, inter, {
      embeds: [{
        color: COR_PONTOS,
        title: `🏆 Pontos de ${nomeMes(p.mes)}`,
        description: `<@${id}> tem **${p.pts[id] || 0}** ponto${p.pts[id] === 1 ? "" : "s"}` + (pos >= 0 ? ` · **${pos + 1}º** lugar` : "") +
          `\n\n**Como ganhar:**\n${COMO_GANHAR}` +
          (p.cargo ? `\n\nNo fim do mês, quem tiver mais pontos ganha o cargo <@&${p.cargo.role}>.` : ""),
      }],
    });
  }

  if (acao === "ranking") {
    if (!ranking.length) return responder(env, inter, `Ninguém fez ponto em ${nomeMes(p.mes)} ainda. Bora avaliar alguma coisa! 🎧`);
    const ultimo = p.historico.at(-1);
    return responder(env, inter, {
      embeds: [{
        color: COR_PONTOS,
        title: `🏆 Ranking de ${nomeMes(p.mes)}`,
        description: ranking.slice(0, 15).map(([id, n], i) => `${["🥇", "🥈", "🥉"][i] || `**${i + 1}.**`} <@${id}> — **${n}**`).join("\n") +
          (ultimo ? `\n\n*Destaque de ${nomeMes(ultimo.mes)}: <@${ultimo.vencedor}> (${ultimo.pts} pontos)*` : ""),
        footer: { text: "Use /pontos ver pra saber como ganhar pontos" },
      }],
    });
  }

  if (acao === "cargo") {
    if (!ehAdmin(inter)) return responder(env, inter, "Só admins podem escolher o cargo do destaque do mês.");
    p.cargo = { guild: inter.guild_id, role: opcao(inter, "cargo") };
    await env.KV.put("pontos", JSON.stringify(p));
    return responder(env, inter,
      `Pronto! No fim de cada mês, quem tiver mais pontos ganha <@&${p.cargo.role}> (e quem tinha perde).\n\n` +
      "⚠️ Pra funcionar, o bot precisa da permissão **Gerenciar cargos**, e o cargo do bot tem que estar **acima** desse cargo na lista de cargos do servidor.");
  }
  return responder(env, inter, "Comando desconhecido.");
}

async function trocarCargo(env, cargo, tirar, dar) {
  const url = (u) => `https://discord.com/api/v10/guilds/${cargo.guild}/members/${u}/roles/${cargo.role}`;
  const h = { Authorization: `Bot ${env.DISCORD_BOT_TOKEN}`, "X-Audit-Log-Reason": "Destaque do mes" };
  if (tirar && tirar !== dar) await fetch(url(tirar), { method: "DELETE", headers: h }).catch(() => {});
  if (dar) {
    const r = await fetch(url(dar), { method: "PUT", headers: h });
    if (!r.ok) throw new Error(`cargo ${r.status}`);
  }
}

// Roda em todo agendamento: quando o mês muda, anuncia o destaque, troca o cargo e zera os pontos.
async function viradaDoMes(env) {
  const p = await env.KV.get("pontos", "json");
  if (!p || p.mes === mesAtual()) return;
  const ranking = Object.entries(p.pts).sort((a, b) => b[1] - a[1]);
  const antigo = p.historico.at(-1)?.vencedor || null;
  const fim = { mes: mesAtual(), pts: {}, historico: p.historico, cargo: p.cargo };
  if (ranking.length) {
    const [vencedor, pts] = ranking[0];
    fim.historico = [...p.historico, { mes: p.mes, vencedor, pts }].slice(-24);
    let avisoCargo = "";
    if (p.cargo && (await automacao(env, "destaque")).ligado) {
      try {
        await trocarCargo(env, p.cargo, antigo, vencedor);
        avisoCargo = `\n\nE leva o cargo <@&${p.cargo.role}> até o fim do mês! 👑`;
      } catch {
        avisoCargo = "\n\n*(Não consegui dar o cargo: confira se o bot tem **Gerenciar cargos** e se o cargo dele está acima.)*";
      }
    }
    await env.KV.put("pontos", JSON.stringify(fim));
    const auto = await automacao(env, "destaque");
    if (!auto.ligado) return;
    await postar(env, auto.canal, {
      embeds: [{
        color: COR_PONTOS,
        title: `🏆 Destaque de ${nomeMes(p.mes)}`,
        description: `Parabéns <@${vencedor}>, com **${pts}** pontos! 🎉\n\n` +
          ranking.slice(0, 5).map(([id, n], i) => `${["🥇", "🥈", "🥉"][i] || `**${i + 1}.**`} <@${id}> — ${n}`).join("\n") + avisoCargo +
          "\n\nOs pontos zeraram. Valendo o mês novo!",
      }],
      allowed_mentions: { users: [vencedor] },
    }).catch((e) => console.log("anúncio do mês: " + e));
  } else {
    await env.KV.put("pontos", JSON.stringify(fim));
  }
}

// ------------------------------------------------------------------ Jogos

const COR_JOGO = 0x9b59b6;
const novoId = () => Math.random().toString(36).slice(2, 10);
const DIA = { expirationTtl: 86400 }; // estado dos jogos some sozinho depois de 1 dia
const embaralhar = (xs) => { const a = [...xs]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };

// ---- 🎯 Quem deu essa nota?

async function cmdQuemFoi(env, inter) {
  const seguidos = await lerSeguidos(env);
  const contas = await lerLetterboxd(env);
  // Todo mundo que pode aparecer como opção (com ou sem Discord ligado).
  const pessoas = new Map();
  for (const [nome, c] of ativos(seguidos)) pessoas.set(c.discord || `mb:${nome}`, { id: c.discord || null, nome: c.perfil?.name || c.perfil?.username || nome });
  for (const [u, c] of Object.entries(contas)) if (!pessoas.has(c.discord || `lb:${u}`)) pessoas.set(c.discord || `lb:${u}`, { id: c.discord || null, nome: c.nome || u });
  if (pessoas.size < 3) return responder(env, inter, "Precisa de pelo menos 3 pessoas ligadas (Musicboard ou Letterboxd) pra jogar. 😅");

  const candidatos = [];
  const [galera, feeds] = await Promise.all([notasRecentesDaGalera(seguidos, 120, 30), feedsDaGalera(env, contas)]);
  for (const g of galera) for (const n of g.notas) if (n.rating) candidatos.push({ tipo: "mb", chave: g.cfg.discord || `mb:${g.nome}`, n });
  for (const f of feeds) for (const e of f.itens) if (e.nota) candidatos.push({ tipo: "lb", chave: f.c.discord || `lb:${f.usuario}`, e });
  if (!candidatos.length) return responder(env, inter, "Não achei notas recentes da galera pra montar o jogo.");
  // Dá preferência pra notas com review (mais divertido de adivinhar).
  const comTexto = candidatos.filter((c) => c.n?.review_uid || c.e?.texto);
  const pool = comTexto.length && Math.random() < 0.7 ? comTexto : candidatos;
  const alvo = pool[Math.floor(Math.random() * pool.length)];

  let obra, link, capa, nota, texto = "";
  if (alvo.tipo === "mb") {
    const c = alvo.n.content || {};
    obra = nomeObra(c); link = linkObra(c); capa = c.cover_medium || c.cover; nota = alvo.n.rating;
    if (alvo.n.review_uid) texto = ((await mb(`/reviews/${alvo.n.review_uid}/`).catch(() => null))?.description || "").trim();
  } else {
    obra = nomeFilme(alvo.e); link = paginaFilme(alvo.e); capa = alvo.e.poster; nota = alvo.e.nota;
    texto = alvo.e.spoiler ? "" : alvo.e.texto;
  }
  const outras = embaralhar([...pessoas.keys()].filter((k) => k !== alvo.chave)).slice(0, 3);
  const opcoes = embaralhar([alvo.chave, ...outras]);
  const gid = novoId();
  await env.KV.put(`qf:${gid}`, JSON.stringify({ certo: opcoes.indexOf(alvo.chave), opcoes: opcoes.map((k) => pessoas.get(k)), respostas: {}, acertos: 0 }), DIA);

  const embed = {
    color: COR_JOGO,
    title: "🎯 Quem deu essa nota?",
    description: `Alguém da galera deu **${estrelas(nota)}** pra **[${obra}](${link})**` +
      (texto ? `\n\n> ${texto.slice(0, 500).replace(/\n+/g, "\n> ")}${texto.length > 500 ? "…" : ""}` : "") +
      "\n\nClique em quem você acha que foi. A resposta aparece só pra você!",
    footer: { text: "0 respostas" },
  };
  if (capa) embed.thumbnail = { url: capa };
  return responder(env, inter, {
    embeds: [embed],
    components: [{
      type: 1,
      components: opcoes.map((k, i) => ({ type: 2, style: 2, label: pessoas.get(k).nome.slice(0, 80), custom_id: `qf|${gid}|${i}` })),
    }],
  });
}

async function cliqueQuemFoi(env, inter, gid, escolha, ctx) {
  const quem = inter.member?.user?.id || inter.user?.id;
  const estado = await env.KV.get(`qf:${gid}`, "json");
  if (!estado) return json({ type: 4, data: { content: "Esse jogo já acabou. Comece outro com `/jogo quemfoi`!", flags: 64 } });
  if (estado.respostas[quem] !== undefined) return json({ type: 4, data: { content: "Você já respondeu esse! 😉", flags: 64 } });
  const acertou = Number(escolha) === estado.certo;
  estado.respostas[quem] = Number(escolha);
  if (acertou) estado.acertos++;
  await env.KV.put(`qf:${gid}`, JSON.stringify(estado), DIA);
  const certo = estado.opcoes[estado.certo];
  const total = Object.keys(estado.respostas).length;

  // Atualiza o contador na mensagem e manda o resultado só pra quem clicou.
  const msg = inter.message || {};
  const embeds = (msg.embeds || []).map((e, i) => (i === 0 ? { ...e, footer: { text: `${total} resposta${total === 1 ? "" : "s"} · ${estado.acertos} acerto${estado.acertos === 1 ? "" : "s"}` } } : e));
  ctx.waitUntil((async () => {
    if (acertou) await somarPontos(env, { [quem]: 2 });
    await fetch(`https://discord.com/api/v10/webhooks/${env.DISCORD_APP_ID}/${inter.token}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        content: acertou ? `✅ **Acertou!** Foi ${certo.id ? `<@${certo.id}>` : `**${certo.nome}**`}. +2 pontos 🏆` : `❌ **Errou!** Foi ${certo.id ? `<@${certo.id}>` : `**${certo.nome}**`}.`,
        flags: 64,
        allowed_mentions: { parse: [] },
      }),
    }).catch(() => {});
  })());
  return json({ type: 7, data: { embeds, components: msg.components } });
}

// ---- ⬆️⬇️ Maior ou menor

async function poolMaiorMenor(env, tipo) {
  if (tipo === "album") {
    const lista = (await mb("/albums/", { order_by: "-ratings_count", limit: 50, offset: 50 * Math.floor(Math.random() * 8) }))?.results || [];
    return embaralhar(lista.filter((a) => (a.record_type || "album") === "album" && a.ratings_count >= 300 && a.average_rating))
      .map((a) => ({ n: nomeObra(a), v: Math.round(a.average_rating * 10) / 10, mostra: `${(a.average_rating / 2).toFixed(2)}/5`, capa: a.cover_medium || a.cover || null, link: linkObra(a) }));
  }
  const pags = embaralhar([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]).slice(0, 2);
  const res = await Promise.all(pags.map((page) => tmdb(env, "/discover/movie", { sort_by: "popularity.desc", "vote_count.gte": 2000, page })));
  return embaralhar(res.flatMap((r) => r.results || []).filter((f) => f.vote_average))
    .map((f) => ({ n: `${f.title}${f.release_date ? ` (${f.release_date.slice(0, 4)})` : ""}`, v: Math.round(f.vote_average * 10) / 10, mostra: `${f.vote_average.toFixed(1)}/10`, capa: posterTmdb(f.poster_path), link: linkLbTmdb(f.id) }));
}

function telaMaiorMenor(g, aviso) {
  const fonte = g.tipo === "album" ? "Musicboard" : "TMDB";
  const a = g.pool[g.i], b = g.pool[g.i + 1];
  const ea = { color: COR_JOGO, title: a.n.slice(0, 256), url: a.link, description: `⭐ **${a.mostra}** no ${fonte}` };
  const eb = { color: 0x2c2f33, title: b.n.slice(0, 256), url: b.link, description: `❓ **???** no ${fonte}\n\nTem nota **maior** ou **menor** que *${a.n.slice(0, 80)}*?` };
  if (a.capa) ea.thumbnail = { url: a.capa };
  if (b.capa) eb.thumbnail = { url: b.capa };
  return {
    content: `${aviso ? aviso + "\n" : ""}<@${g.dono}> · ⬆️⬇️ **Maior ou menor** (${g.tipo === "album" ? "álbuns" : "filmes"}) · Sequência: **${g.streak}**`,
    embeds: [ea, eb],
    components: [{ type: 1, components: [
      { type: 2, style: 3, label: "Maior", emoji: { name: "⬆️" }, custom_id: `mm|${g.id}|maior` },
      { type: 2, style: 4, label: "Menor", emoji: { name: "⬇️" }, custom_id: `mm|${g.id}|menor` },
    ] }],
    allowed_mentions: { parse: [] },
  };
}

async function cmdMaiorMenor(env, inter) {
  const tipo = opcao(inter, "tipo") === "filme" ? "filme" : "album";
  let pool;
  try {
    pool = await poolMaiorMenor(env, tipo);
  } catch (e) {
    return responder(env, inter, tipo === "filme" ? erroTmdb(e) : `Não consegui buscar os álbuns agora (${e.message}).`);
  }
  // Tira valores repetidos em sequência pra não ter empate toda hora.
  pool = pool.filter((x, i, arr) => i === 0 || x.v !== arr[i - 1].v).slice(0, 40);
  if (pool.length < 2) return responder(env, inter, "Não achei itens suficientes pra jogar agora. Tente de novo!");
  const g = { id: novoId(), dono: inter.member?.user?.id || inter.user?.id, tipo, pool, i: 0, streak: 0 };
  await env.KV.put(`mm:${g.id}`, JSON.stringify(g), DIA);
  return responder(env, inter, telaMaiorMenor(g));
}

async function cliqueMaiorMenor(env, inter, gid, palpite, ctx) {
  const quem = inter.member?.user?.id || inter.user?.id;
  const g = await env.KV.get(`mm:${gid}`, "json");
  if (!g) return json({ type: 4, data: { content: "Esse jogo já acabou. Comece outro com `/jogo maiormenor`!", flags: 64 } });
  if (g.dono !== quem) return json({ type: 4, data: { content: "Esse jogo é de outra pessoa. Comece o seu com `/jogo maiormenor`! 🎮", flags: 64 } });
  const a = g.pool[g.i], b = g.pool[g.i + 1];
  const acertou = palpite === "maior" ? b.v >= a.v : b.v <= a.v;
  const revelado = `**${b.n}** tem **${b.mostra}** (${a.n} tem ${a.mostra})`;

  if (acertou && g.i + 2 < g.pool.length) {
    g.i++;
    g.streak++;
    await env.KV.put(`mm:${gid}`, JSON.stringify(g), DIA);
    return json({ type: 7, data: telaMaiorMenor(g, `✅ Acertou! ${revelado}`) });
  }

  // Fim de jogo (errou ou acabaram os itens).
  if (acertou) g.streak++;
  await env.KV.delete?.(`mm:${gid}`);
  const recordes = (await env.KV.get("recordes", "json")) || { album: {}, filme: {} };
  const anterior = recordes[g.tipo][quem] || 0;
  const novoRecorde = g.streak > anterior;
  if (novoRecorde) {
    recordes[g.tipo][quem] = g.streak;
    await env.KV.put("recordes", JSON.stringify(recordes));
  }
  const pts = Math.floor(g.streak / 2);
  if (pts) ctx.waitUntil(somarPontos(env, { [quem]: pts }));
  return json({
    type: 7,
    data: {
      content: `${acertou ? "🏁 **Acabaram os itens!** Zerou o jogo!" : `❌ **Errou!** ${revelado}`}\n` +
        `<@${quem}> fez **${g.streak}** acerto${g.streak === 1 ? "" : "s"} seguido${g.streak === 1 ? "" : "s"}` +
        (novoRecorde ? " · 🎉 **novo recorde pessoal!**" : ` · recorde: ${anterior}`) + (pts ? ` · +${pts} ponto${pts === 1 ? "" : "s"} 🏆` : ""),
      embeds: [],
      components: [],
      allowed_mentions: { parse: [] },
    },
  });
}

async function cmdRecordes(env, inter) {
  const r = (await env.KV.get("recordes", "json")) || { album: {}, filme: {} };
  const bloco = (t) => {
    const l = Object.entries(r[t]).sort((a, b) => b[1] - a[1]).slice(0, 10);
    return l.length ? l.map(([id, n], i) => `${["🥇", "🥈", "🥉"][i] || `**${i + 1}.**`} <@${id}> — **${n}**`).join("\n") : "*Ninguém jogou ainda.*";
  };
  return responder(env, inter, {
    embeds: [{
      color: COR_JOGO,
      title: "⬆️⬇️ Recordes do maior ou menor",
      fields: [{ name: "📀 Álbuns", value: bloco("album"), inline: true }, { name: "🎬 Filmes", value: bloco("filme"), inline: true }],
      footer: { text: "Jogue com /jogo maiormenor" },
    }],
  });
}

// ---- ⚔️ Duelo (enquete do Discord)

async function montarDuelo(env, tipo) {
  if (tipo === "album") {
    const galera = await notasRecentesDaGalera(await lerSeguidos(env), 90, 30);
    const vistos = new Set();
    let opcoes = galera.flatMap((g) => g.notas.filter((n) => n.rating >= 9 && n.content?.type === "album")).filter((n) => !vistos.has(n.content.id) && vistos.add(n.content.id)).map((n) => nomeObra(n.content));
    if (opcoes.length < 2) opcoes = (await albunsBemAvaliados(null)).map((a) => nomeObra(a));
    return embaralhar(opcoes).slice(0, 2);
  }
  const feeds = await feedsDaGalera(env, await lerLetterboxd(env));
  const vistos = new Set();
  let opcoes = feeds.flatMap((f) => f.itens.filter((e) => e.nota >= 9)).filter((e) => !vistos.has(chaveFilme(e)) && vistos.add(chaveFilme(e))).map(nomeFilme);
  if (opcoes.length < 2) {
    try {
      opcoes = ((await tmdb(env, "/discover/movie", { sort_by: "vote_average.desc", "vote_count.gte": 3000, page: 1 + Math.floor(Math.random() * 5) }))?.results || [])
        .map((f) => `${f.title}${f.release_date ? ` (${f.release_date.slice(0, 4)})` : ""}`);
    } catch {}
  }
  return embaralhar(opcoes).slice(0, 2);
}

async function postarDuelo(env, tipo, canal) {
  const [a, b] = await montarDuelo(env, tipo);
  if (!a || !b) return false;
  await postarNoCanal(env, canal, {
    content: `⚔️ **Duelo ${tipo === "album" ? "de álbuns" : "de filmes"}!** Qual é melhor? A votação fica aberta por 24h.`,
    poll: {
      question: { text: tipo === "album" ? "Qual álbum é melhor?" : "Qual filme é melhor?" },
      answers: [a, b].map((t, i) => ({ poll_media: { text: t.slice(0, 55), emoji: { name: i ? "🅱️" : "🅰️" } } })),
      duration: 24,
      allow_multiselect: false,
    },
  });
  return true;
}

async function cmdDuelo(env, inter) {
  const tipo = opcao(inter, "tipo") === "filme" ? "filme" : "album";
  const chave = `duelo_${tipo}`;
  const ultimo = Number(await env.KV.get(chave)) || 0;
  if (!ehAdmin(inter) && Date.now() - ultimo < 6 * 3600e3)
    return responder(env, inter, "Já teve um duelo desse tipo há pouco. Espere umas horas (admins podem criar quando quiserem). ⏳");
  try {
    if (!(await postarDuelo(env, tipo, inter.channel_id))) return responder(env, inter, "Não achei opções pro duelo agora. 😕");
  } catch {
    return responder(env, inter, "Não consegui criar a enquete aqui. O bot precisa das permissões **Enviar mensagens** e **Criar enquetes** neste canal.");
  }
  await env.KV.put(chave, String(Date.now()));
  return responder(env, inter, "⚔️ Duelo criado! Votem aí. 👇");
}

// Toda quarta às 15h (Brasília), se o clube daquele tipo estiver ligado.
async function dueloSemanal(env) {
  const agora = new Date();
  if (agora.getUTCDay() !== 3 || agora.getUTCHours() !== 18) return;
  const hoje = agora.toISOString().slice(0, 10);
  if ((await env.KV.get("duelo_semanal")) === hoje) return;
  await env.KV.put("duelo_semanal", hoje);
  for (const tipo of ["album", "filme"]) {
    const a = await automacao(env, "duelo", tipo);
    if (a.ligado && a.canal) await postarDuelo(env, tipo, a.canal).catch((e) => console.log("duelo: " + e));
  }
}

async function cmdJogo(env, inter, acao) {
  if (acao === "quemfoi") return cmdQuemFoi(env, inter);
  if (acao === "maiormenor") return cmdMaiorMenor(env, inter);
  if (acao === "recordes") return cmdRecordes(env, inter);
  if (acao === "duelo") return cmdDuelo(env, inter);
  return responder(env, inter, "Jogo desconhecido.");
}

// ------------------------------------------------------------------ Retrospectiva e aniversário de álbum
// O Musicboard não filtra por data, então uma "varredura" em segundo plano lê uma página de notas
// por execução (a cada 5 min), monta a retrospectiva de cada pessoa e guarda os álbuns que a galera amou.

const COR_RETRO = 0xe67e22;
const anoRetro = () => {
  const d = new Date(Date.now() - 3 * 3600e3);
  return d.getUTCMonth() === 0 && d.getUTCDate() <= 15 ? d.getUTCFullYear() - 1 : d.getUTCFullYear();
};
const hojeBR = () => new Date(Date.now() - 3 * 3600e3).toISOString().slice(0, 10);
const MAX_ACERVO = 800;
const statsVazio = (ano) => ({ ano, total: 0, porNota: Array(10).fill(0), porMes: Array(12).fill(0), reviews: 0, top: [], artistas: {}, parcial: false });

async function varredura(env) {
  let v = await env.KV.get("varredura", "json");
  const hoje = hojeBR();
  const hora = new Date().getUTCHours();
  const seguidos = await lerSeguidos(env);
  if (!v || (!v.atual && !v.fila.length && v.rodada !== hoje && (hora >= 6 && hora < 10))) {
    // Começa uma rodada nova (a primeira na hora; depois, uma por dia de madrugada).
    v = { rodada: hoje, fila: ativos(seguidos).map(([nome]) => nome), atual: null };
  }
  if (!v.atual && !v.fila.length) return; // rodada do dia já terminou

  if (!v.atual) v.atual = { nome: v.fila.shift(), offset: 0, stats: statsVazio(anoRetro()) };
  const cfg = seguidos[v.atual.nome];
  if (!cfg?.uid) { v.atual = null; await env.KV.put("varredura", JSON.stringify(v)); return; }

  const pagina = await mb("/ratings/", { creator: cfg.uid, limit: 100, offset: v.atual.offset });
  const notas = pagina?.results || [];
  const s = v.atual.stats;
  const inicio = `${s.ano}-01-01`;
  const fim = `${s.ano + 1}-01-01`;
  const acervo = (await env.KV.get("acervo", "json")) || {};
  let acervoMudou = false;

  for (const n of notas) {
    const c = n.content || {};
    if (n.created_at >= inicio && n.created_at < fim) {
      s.total++;
      if (n.rating) s.porNota[n.rating - 1]++;
      s.porMes[Number(n.created_at.slice(5, 7)) - 1]++;
      if (n.review_uid) s.reviews++;
      if (c.artist?.name) s.artistas[c.artist.name] = (s.artistas[c.artist.name] || 0) + 1;
      if (n.rating === 10 && c.type === "album" && s.top.length < 10 && !s.top.some((x) => x.id === c.id))
        s.top.push({ id: c.id, t: c.title, a: c.artist?.name || "", c: c.cover_medium || c.cover || null, l: linkObra(c) });
    }
    if (n.rating >= 9 && c.type === "album" && c.id) {
      const a = (acervo[c.id] ??= { t: c.title, a: c.artist?.name || "", c: c.cover_medium || c.cover || null, l: linkObra(c), n: {} });
      a.n[v.atual.nome] = n.rating;
      acervoMudou = true;
    }
  }
  // Guarda só os 30 artistas mais avaliados pra não crescer demais.
  s.artistas = Object.fromEntries(Object.entries(s.artistas).sort((a, b) => b[1] - a[1]).slice(0, 30));

  const maisAntiga = notas.at(-1)?.created_at || "";
  v.atual.offset += 100;
  const acabou = !notas.length || !pagina.next || (maisAntiga < inicio && v.atual.offset >= 300) || v.atual.offset >= 1000;
  if (acabou) {
    s.parcial = v.atual.offset >= 1000 && maisAntiga >= inicio;
    s.atualizado = new Date().toISOString();
    await env.KV.put(`retro:${v.atual.nome}`, JSON.stringify(s));
    v.atual = null;
  }

  // Aproveita pra descobrir a data de lançamento de até 3 álbuns do acervo (pro aniversário).
  const semData = Object.entries(acervo).filter(([, a]) => !a.d).slice(0, 3);
  for (const [id] of semData) {
    const al = (await mb("/albums/", { id }).catch(() => null))?.results?.[0];
    acervo[id].d = al?.release_date || "?";
    acervoMudou = true;
  }
  if (acervoMudou) {
    const ids = Object.keys(acervo);
    if (ids.length > MAX_ACERVO) {
      ids.sort((x, y) => Object.keys(acervo[x].n).length - Object.keys(acervo[y].n).length);
      for (const id of ids.slice(0, ids.length - MAX_ACERVO)) delete acervo[id];
    }
    await env.KV.put("acervo", JSON.stringify(acervo));
  }
  await env.KV.put("varredura", JSON.stringify(v));
}

const barrinhas = (xs) => { const max = Math.max(...xs, 1); return xs.map((x) => "▁▂▃▄▅▆▇█"[Math.min(7, Math.round((x / max) * 7))]).join(""); };
const MESES_CURTOS = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];

async function cmdRetrospectiva(env, inter) {
  const eu = inter.member?.user?.id || inter.user?.id;
  const seguidos = await lerSeguidos(env);
  const ano = anoRetro();

  if (opcao(inter, "galera") === true) return responder(env, inter, { embeds: [await embedRetroGalera(env, seguidos, ano)] });

  const id = opcao(inter, "membro") || eu;
  const mbEntrada = Object.entries(seguidos).find(([, c]) => c.discord === id && c.uid);
  const lbEntrada = Object.entries(await lerLetterboxd(env)).find(([, c]) => c.discord === id);
  if (!mbEntrada && !lbEntrada) return responder(env, inter, `${id === eu ? "Você ainda não ligou" : `<@${id}> ainda não ligou`} nenhuma conta. Use \`/musica seguir\` e/ou \`/filme seguir\`.`);

  const fields = [];
  let destaque = null;
  if (mbEntrada) {
    const s = await env.KV.get(`retro:${mbEntrada[0]}`, "json");
    if (!s || s.ano !== ano) {
      const v = await env.KV.get("varredura", "json");
      fields.push({ name: "🎵 Música", value: `⏳ Ainda estou montando (leio o histórico aos poucos).${v ? ` Faltam ${v.fila.length + (v.atual ? 1 : 0)} pessoa(s) na fila.` : ""} Tente de novo mais tarde!` });
    } else {
      const comNota = s.porNota.reduce((a, b) => a + b, 0);
      const m = comNota ? s.porNota.reduce((acc, c, i) => acc + c * (i + 1), 0) / comNota : 0;
      const mesTop = s.porMes.indexOf(Math.max(...s.porMes));
      const artistas = Object.entries(s.artistas).slice(0, 3);
      destaque = s.top[0]?.c || null;
      fields.push({
        name: "🎵 Música",
        value: [
          `**${s.total}${s.parcial ? "+" : ""}** notas em ${ano} · **${s.reviews}** reviews`,
          comNota ? `Média ${estrelasCurtas(Math.round(m))} (${(m / 2).toFixed(2)})` : null,
          s.total ? `📈 \`${barrinhas(s.porMes)}\` · mês mais ativo: **${MESES_CURTOS[mesTop]}** (${s.porMes[mesTop]})` : null,
          artistas.length ? `🎤 Mais ouvidos: ${artistas.map(([a, n]) => `**${a}** (${n})`).join(", ")}` : null,
          s.top.length ? `💯 Notas 5★: ${s.top.slice(0, 5).map((x) => `[${x.t}](${x.l})`).join(", ")}${s.top.length > 5 ? "…" : ""}` : null,
        ].filter(Boolean).join("\n").slice(0, 1024),
      });
    }
  }
  if (lbEntrada) {
    const f = await feedLetterboxd(lbEntrada[0]).catch(() => null);
    const doAno = (f?.itens || []).filter((e) => e.publicado.startsWith(String(ano)));
    if (doAno.length) {
      const c = statsCinema(doAno);
      fields.push({
        name: "🎬 Cinema",
        value: [
          `**${c.total}** filmes no diário recente · ❤️ ${c.curtidos}`,
          c.temNota ? `Média ${estrelasCurtas(Math.round(c.media))} (${(c.media / 2).toFixed(2)})` : null,
          c.melhor ? `🏆 Melhor: [${nomeFilme(c.melhor)}](${paginaFilme(c.melhor)}) ${estrelasCurtas(c.melhor.nota)}` : null,
          c.decada ? `📅 Década favorita: anos ${c.decada.slice(2)}` : null,
        ].filter(Boolean).join("\n"),
      });
      destaque ||= c.melhor?.poster || null;
    } else fields.push({ name: "🎬 Cinema", value: `Nenhum filme de ${ano} no diário recente.` });
  }

  const embed = {
    color: COR_RETRO,
    title: `🎁 Retrospectiva ${ano}`,
    description: `<@${id}>`,
    fields,
    footer: { text: "Cinema: só o diário recente do Letterboxd entra" },
  };
  if (destaque) embed.thumbnail = { url: destaque };
  return responder(env, inter, { embeds: [embed] });
}

async function embedRetroGalera(env, seguidos, ano) {
  const pessoas = ativos(seguidos);
  const lidos = (await Promise.all(pessoas.map(async ([nome, c]) => ({ nome, c, s: await env.KV.get(`retro:${nome}`, "json") })))).filter((x) => x.s?.ano === ano);
  if (!lidos.length) return { color: COR_RETRO, title: `🎁 Retrospectiva ${ano} da galera`, description: "⏳ Ainda estou montando as retrospectivas. Volte mais tarde!" };
  const total = lidos.reduce((a, x) => a + x.s.total, 0);
  const porMes = Array(12).fill(0);
  const artistas = {};
  const amados = {};
  for (const x of lidos) {
    x.s.porMes.forEach((n, i) => (porMes[i] += n));
    for (const [a, n] of Object.entries(x.s.artistas)) artistas[a] = (artistas[a] || 0) + n;
    for (const t of x.s.top) {
      const am = (amados[t.id] ??= { ...t, quem: [] });
      if (!am.quem.includes(x)) am.quem.push(x);
    }
  }
  const medias = lidos.map((x) => {
    const c = x.s.porNota.reduce((a, b) => a + b, 0);
    return { x, m: c ? x.s.porNota.reduce((acc, n, i) => acc + n * (i + 1), 0) / c : 0, c };
  }).filter((y) => y.c >= 10).sort((a, b) => b.m - a.m);
  const ranking = [...lidos].sort((a, b) => b.s.total - a.s.total);
  const topArtistas = Object.entries(artistas).sort((a, b) => b[1] - a[1]).slice(0, 5);
  const topAlbum = Object.values(amados).sort((a, b) => b.quem.length - a.quem.length)[0];
  const mesTop = porMes.indexOf(Math.max(...porMes));
  const fields = [
    { name: "🏅 Quem mais avaliou", value: ranking.slice(0, 5).map((x, i) => `${["🥇", "🥈", "🥉"][i] || `**${i + 1}.**`} ${quemE(x.nome, x.c)} — ${x.s.total}`).join("\n") },
  ];
  if (medias.length >= 2) {
    fields.push({ name: "😇 Mais generoso", value: `${quemE(medias[0].x.nome, medias[0].x.c)} (${(medias[0].m / 2).toFixed(2)}★)`, inline: true });
    fields.push({ name: "🧐 Mais exigente", value: `${quemE(medias.at(-1).x.nome, medias.at(-1).x.c)} (${(medias.at(-1).m / 2).toFixed(2)}★)`, inline: true });
  }
  if (topArtistas.length) fields.push({ name: "🎤 Artistas da galera", value: topArtistas.map(([a, n], i) => `${i + 1}. **${a}** (${n})`).join("\n") });
  if (topAlbum) fields.push({ name: "💯 Álbum mais amado", value: `[${topAlbum.t}${topAlbum.a ? ` — ${topAlbum.a}` : ""}](${topAlbum.l}) · 5★ de ${topAlbum.quem.map((x) => quemE(x.nome, x.c)).join(", ")}` });
  const embed = {
    color: COR_RETRO,
    title: `🎁 Retrospectiva ${ano} da galera`,
    description: `**${total}** notas no Musicboard em ${ano}\n📈 \`${barrinhas(porMes)}\` · mês mais animado: **${MESES_CURTOS[mesTop]}**`,
    fields,
    footer: { text: `${lidos.length} de ${pessoas.length} pessoas com retrospectiva pronta` },
  };
  if (topAlbum?.c) embed.thumbnail = { url: topAlbum.c };
  return embed;
}

// 31/12 às 20h (Brasília): posta a retrospectiva da galera.
async function retroFimDeAno(env) {
  const d = new Date(Date.now() - 3 * 3600e3);
  if (d.getUTCMonth() !== 11 || d.getUTCDate() !== 31 || d.getUTCHours() !== 20) return;
  const marca = `retro_galera_${d.getUTCFullYear()}`;
  if (await env.KV.get(marca)) return;
  await env.KV.put(marca, "1");
  const auto = await automacao(env, "retrospectiva");
  if (!auto.ligado) return;
  const embed = await embedRetroGalera(env, await lerSeguidos(env), d.getUTCFullYear());
  await postar(env, auto.canal, { content: "🎆 Fechando o ano! Retrospectiva da galera:", embeds: [embed], allowed_mentions: { parse: [] } });
}

// Todo dia às 13h (Brasília): aniversário de um álbum que a galera amou.
async function aniversarioDoDia(env) {
  const d = new Date(Date.now() - 3 * 3600e3);
  if (d.getUTCHours() !== 13) return;
  const hoje = d.toISOString().slice(0, 10);
  if ((await env.KV.get("aniversario")) === hoje) return;
  await env.KV.put("aniversario", hoje);
  const auto = await automacao(env, "aniversario");
  if (!auto.ligado) return;
  const acervo = (await env.KV.get("acervo", "json")) || {};
  const mmdd = hoje.slice(5);
  const ano = Number(hoje.slice(0, 4));
  const opcoes = Object.values(acervo)
    .filter((a) => a.d && a.d !== "?" && a.d.slice(5) === mmdd && Number(a.d.slice(0, 4)) < ano)
    .map((a) => { const anos = ano - Number(a.d.slice(0, 4)); return { a, anos, peso: (anos % 10 === 0 ? 30 : anos % 5 === 0 ? 20 : 0) + Object.keys(a.n).length }; })
    .sort((x, y) => y.peso - x.peso);
  if (!opcoes.length) return;
  const { a, anos } = opcoes[0];
  const seguidos = await lerSeguidos(env);
  const notas = Object.entries(a.n);
  const m = media(notas.map(([, n]) => n));
  const embed = {
    color: COR_RETRO,
    title: `🎂 ${anos === 1 ? "Há 1 ano" : `Há ${anos} anos`} saía ${a.t}`,
    url: a.l,
    description: `**[${a.t}${a.a ? ` — ${a.a}` : ""}](${a.l})** faz aniversário hoje!\n\n` +
      `💛 Quem amou:\n` + notas.map(([nome, n]) => `${estrelasCurtas(n)} ${quemE(nome, seguidos[nome])}`).join("\n") +
      "\n\nBora ouvir de novo? 🎧",
  };
  if (a.c) embed.thumbnail = { url: a.c };
  await postar(env, auto.canal, { embeds: [embed], allowed_mentions: { parse: [] } });
}

// ------------------------------------------------------------------ Automações: liga/desliga e canal de cada uma

const AUTOMACOES = {
  resumo: { nome: "📅 Resumo da semana", quando: "domingo 20h", padrao: (d) => d.resumo },
  aniversario: { nome: "🎂 Aniversário de álbum", quando: "todo dia 13h", padrao: (d) => d.musicas },
  destaque: { nome: "🏆 Destaque do mês", quando: "dia 1º", padrao: (d) => d.resumo },
  retrospectiva: { nome: "🎁 Retrospectiva da galera", quando: "31/12 20h", padrao: (d) => d.resumo },
  duelo: { nome: "⚔️ Duelo da semana", quando: "quarta 15h", padrao: (d, tipo) => (tipo === "filme" ? d.filmes : d.musicas) },
  clube: { nome: "📀🎬 Clube da semana", quando: "segunda 12h e domingo 19h", padrao: (d, tipo) => (tipo === "filme" ? d.filmes : d.musicas) },
};
const lerAutomacoes = async (env) => (await env.KV.get("automacoes", "json")) || {};

// Diz se a automação está ligada e em qual canal ela posta.
async function automacao(env, chave, tipo) {
  const cfg = (await lerAutomacoes(env))[chave] || {};
  const d = await destinos(env);
  let ligado = cfg.ligado ?? true;
  if (chave === "duelo" && cfg.ligado === undefined) ligado = !!(await lerClube(env))[tipo]?.ativo; // padrão antigo: segue o clube
  if (chave === "clube") ligado = !!(await lerClube(env))[tipo]?.ativo;
  return { ligado, canal: cfg.canal || AUTOMACOES[chave].padrao(d, tipo) };
}

async function cmdAutomacoes(env, inter, acao) {
  if (!ehAdmin(inter)) return responder(env, inter, "Só admins podem mexer nas automações.");
  const autos = await lerAutomacoes(env);
  const chave = opcao(inter, "automacao");

  if (acao === "ver") {
    const clube = await lerClube(env);
    const d = await destinos(env);
    const linhas = Object.entries(AUTOMACOES).map(([k, a]) => {
      const cfg = autos[k] || {};
      let ligado = cfg.ligado ?? true;
      let extra = "";
      if (k === "clube") { ligado = clube.album?.ativo || clube.filme?.ativo; extra = ` (álbum ${clube.album?.ativo ? "✅" : "❌"} · filme ${clube.filme?.ativo ? "✅" : "❌"})`; }
      if (k === "duelo" && cfg.ligado === undefined) { ligado = clube.album?.ativo || clube.filme?.ativo; extra = " (segue o clube)"; }
      const canal = cfg.canal ? `<#${cfg.canal}>` : ["duelo", "clube"].includes(k) ? "canal de músicas/filmes" : (a.padrao(d) ? `<#${a.padrao(d)}>` : "*nenhum*");
      return `${ligado ? "🟢" : "🔴"} **${a.nome}**${extra}\n   ${a.quando} · ${canal}`;
    });
    return responder(env, inter, {
      embeds: [{
        color: COR,
        title: "⚙️ Automações",
        description: linhas.join("\n") +
          "\n\n`/automacoes ligar` · `/automacoes desligar` · `/automacoes canal` (escolha uma ou deixe em branco pra mudar todas)",
        footer: { text: "Os posts de notas e filmes novos seguem o /canal" },
      }],
    });
  }

  if (acao === "ligar" || acao === "desligar") {
    if (!AUTOMACOES[chave]) return responder(env, inter, "Escolha qual automação.");
    const ligar = acao === "ligar";
    if (chave === "clube") {
      const clube = await lerClube(env);
      const sorteados = [];
      for (const tipo of ["album", "filme"]) {
        clube[tipo].ativo = ligar;
        await salvarClube(env, clube);
        if (ligar && (!clube[tipo].atual || clube[tipo].atual.revelado)) {
          const novo = await sortearClube(env, tipo, clube).catch(() => null);
          if (novo) sorteados.push(novo.titulo);
        }
      }
      return responder(env, inter, ligar
        ? `🟢 Clube da semana ligado (álbum e filme).${sorteados.length ? ` Já sorteei: **${sorteados.join("** e **")}**.` : ""}\nPra ligar só um dos dois, use \`/clube ativar\`.`
        : "🔴 Clube da semana desligado (álbum e filme).");
    }
    autos[chave] = { ...autos[chave], ligado: ligar };
    await env.KV.put("automacoes", JSON.stringify(autos));
    return responder(env, inter, `${ligar ? "🟢" : "🔴"} **${AUTOMACOES[chave].nome}** ${ligar ? "ligado" : "desligado"}.` +
      (chave === "destaque" && !ligar ? "\n(Os pontos continuam zerando todo mês; só o anúncio e o cargo param.)" : ""));
  }

  if (acao === "canal") {
    const canal = opcao(inter, "canal");
    const alvos = chave ? [chave] : Object.keys(AUTOMACOES);
    if (chave && !AUTOMACOES[chave]) return responder(env, inter, "Automação inválida.");
    try {
      await postarNoCanal(env, canal, {
        content: `✅ A partir de agora, ${alvos.length > 1 ? "as **automações** do bot" : `**${AUTOMACOES[chave].nome}**`} aparece${alvos.length > 1 ? "m" : ""} aqui!`,
      });
    } catch {
      return responder(env, inter, `Não consegui postar em <#${canal}>. 😕 O bot precisa de **Ver canal**, **Enviar mensagens**, **Inserir links** e **Criar enquetes** (pro duelo) lá.`);
    }
    for (const k of alvos) autos[k] = { ...autos[k], canal };
    await env.KV.put("automacoes", JSON.stringify(autos));
    return responder(env, inter, `Pronto! ${alvos.map((k) => AUTOMACOES[k].nome).join(", ")} → <#${canal}>`);
  }
  return responder(env, inter, "Comando desconhecido.");
}

async function executar(env, inter) {
  const cmd = inter.data.name;
  if (cmd.startsWith("amigosecreto.")) return cmdAmigo(env, inter, cmd.split(".")[1]);
  if (cmd.startsWith("clube.")) return cmdClube(env, inter, cmd.split(".")[1]);
  if (cmd === "perfilgeral") return cmdPerfilGeral(env, inter);
  if (cmd.startsWith("jogo.")) return cmdJogo(env, inter, cmd.split(".")[1]);
  if (cmd.startsWith("pontos.")) return cmdPontos(env, inter, cmd.split(".")[1]);
  if (cmd === "retrospectiva") return cmdRetrospectiva(env, inter);
  if (cmd.startsWith("automacoes.")) return cmdAutomacoes(env, inter, cmd.split(".")[1]);
  const quem = inter.member?.user?.id || inter.user?.id;
  const seguidos = await lerSeguidos(env);

  if (cmd === "seguir") {
    const nome = limparNome(opcao(inter, "usuario"));
    const dono = opcao(inter, "membro") || quem;
    const soReviews = opcao(inter, "so_reviews") === true;
    if (dono !== quem && !ehAdmin(inter))
      return responder(env, inter, "Só admins podem ligar o perfil de outra pessoa. Peça pra ela mesma usar `/musica seguir`. 🙂");
    const u = nome && (await acharUsuario(nome));
    if (!u) return responder(env, inter, `Não achei **${nome || "?"}** no Musicboard. Use o nome que aparece em musicboard.app/NOME.`);
    const chave = u.username.toLowerCase();
    const donoAtual = seguidos[chave]?.discord;
    if (donoAtual && donoAtual !== dono && !ehAdmin(inter))
      return responder(env, inter, `O perfil **${u.username}** já está ligado a <@${donoAtual}>. Se estiver errado, peça pra um admin corrigir.`);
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
    let txt = linhas.length ? `**🎵 Musicboard (${linhas.length}):**\n${linhas.join("\n")}` : "**🎵 Musicboard:** ninguém ainda. Use `/musica seguir`.";
    txt += lb.length ? `\n\n**🎬 Letterboxd (${lb.length}):**\n${lb.join("\n")}` : "\n\n**🎬 Letterboxd:** ninguém ainda. Use `/filme seguir`.";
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
    if (seguidos[alvo.nome].discord !== quem && !ehAdmin(inter))
      return responder(env, inter, "Você só pode parar de seguir o seu próprio perfil. Pra mexer no de outra pessoa, peça pra um admin. 🙂");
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
const CHAVES = ["DISCORD_APP_ID", "DISCORD_PUBLIC_KEY", "DISCORD_BOT_TOKEN", "DISCORD_WEBHOOK", "TMDB_TOKEN"];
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
      // Pode ser aberto por qualquer um, então só deixa registrar uma vez a cada 5 minutos.
      const ultimo = Number(await env.KV.get("registrado_em")) || 0;
      if (Date.now() - ultimo < 5 * 60e3) return new Response("Os comandos foram registrados há pouco. Tente de novo em alguns minutos.", { status: 429 });
      await env.KV.put("registrado_em", String(Date.now()));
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
        ok(!!d.musicas || !!env.DISCORD_WEBHOOK, d.musicas ? "Canal de músicas definido" : env.DISCORD_WEBHOOK ? "Músicas ainda pelo webhook antigo (use /canal)" : "Nenhum canal de músicas (use /canal)");
        if (d.musicas) ok(true, `Filmes: ${d.filmes === d.musicas ? "mesmo canal das músicas" : "canal próprio"} · Resumo: ${d.resumo === d.musicas ? "mesmo canal das músicas" : "canal próprio"}`);
      }
      if (!env.TMDB_TOKEN) linhas.push("⚪ TMDB não configurado (opcional: gêneros e recomendação geral)");
      else {
        try { await tmdb(env, "/genre/movie/list"); ok(true, "TMDB configurado"); } catch (e) { ok(false, "TMDB: " + (e.message === "TMDB_INVALIDO" ? "chave inválida" : e.message)); }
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

    const inter = normalizar(JSON.parse(corpo));
    if (inter.type === 1) return json({ type: 1 }); // PING do Discord
    if (inter.type === 3) {
      const [tipoJogo, gid, valor] = String(inter.data?.custom_id || "").split("|");
      if (tipoJogo === "qf") return cliqueQuemFoi(env, inter, gid, valor, ctx);
      if (tipoJogo === "mm") return cliqueMaiorMenor(env, inter, gid, valor, ctx);
      return json({ type: 6 });
    }
    if (inter.type === 2) {
      if (inter.data.name === "ajuda") {
        return json({ type: 4, data: { embeds: [AJUDA], flags: 64 } }); // 64 = só quem pediu vê
      }
      if (inter.data.name === "amigosecreto.explicar") {
        return json({ type: 4, data: { embeds: [EXPLICAR_AMIGO], flags: 64 } });
      }
      ctx.waitUntil(
        executar(env, inter).catch((e) => responder(env, inter, `Deu erro: ${e.message}`))
      );
      const privado = ["amigosecreto.meu", "amigosecreto.indicar"].includes(inter.data.name);
      return json(privado ? { type: 5, data: { flags: 64 } } : { type: 5 }); // "pensando..." (64 = só quem usou vê)
    }
    return new Response("tipo não suportado", { status: 400 });
  },

  async scheduled(event, envOriginal, ctx) {
    const env = await comConfig(envOriginal);
    // Primeiro a virada do mês, pra nenhum ponto cair no mês errado.
    await viradaDoMes(env).catch((e) => console.log("pontos: " + e));
    if ((await env.KV.get("comandos")) !== VERSAO_COMANDOS) {
      ctx.waitUntil(registrarComandos(env).catch((e) => console.log(e.message)));
    }
    ctx.waitUntil(checar(env));
    ctx.waitUntil(checarLetterboxd(env).catch((e) => console.log("letterboxd: " + e)));
    ctx.waitUntil(lerSeguidos(env).then((sg) => resumoSemanal(env, sg)).catch((e) => console.log("resumo: " + e)));
    ctx.waitUntil(checarAmigos(env).catch((e) => console.log("amigo secreto: " + e)));
    ctx.waitUntil(checarClube(env).catch((e) => console.log("clube: " + e)));
    ctx.waitUntil(dueloSemanal(env).catch((e) => console.log("duelo: " + e)));
    ctx.waitUntil(varredura(env).catch((e) => console.log("varredura: " + e)));
    ctx.waitUntil(retroFimDeAno(env).catch((e) => console.log("retro: " + e)));
    ctx.waitUntil(aniversarioDoDia(env).catch((e) => console.log("aniversário: " + e)));
  },
};
