"""
Versão "sem servidor" do bot: roda no GitHub Actions a cada X minutos,
olha as reviews novas no Musicboard e posta num canal via webhook do Discord.

- Quem seguir: arquivo seguidos.txt (um usuário por linha; escreva "nome notas"
  para postar também as notas sem texto).
- O que já foi postado fica em estado.json (o workflow salva no repositório).
- O link do webhook vem do secret DISCORD_WEBHOOK.
"""

import json
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

API = "https://api.musicboard.app/v2"
SITE = "https://musicboard.app"
COR = 0xF2C94C
WEBHOOK = os.environ.get("DISCORD_WEBHOOK", "")
SEGUIDOS = Path("seguidos.txt")
ESTADO = Path("estado.json")
TIPOS = {"album": "álbum", "track": "faixa", "artist": "artista"}


def get(caminho: str, **params) -> dict | None:
    url = f"{API}{caminho}"
    if params:
        url += "?" + urllib.parse.urlencode(params)
    req = urllib.request.Request(url, headers={"User-Agent": "musicboard-discord-bot"})
    try:
        with urllib.request.urlopen(req, timeout=20) as r:
            return json.load(r)
    except urllib.error.HTTPError as e:
        if e.code == 404:
            return None
        raise


def achar_usuario(nome: str) -> dict | None:
    for u in (get("/users/", username=nome) or {}).get("results", []):
        if u["username"].lower() == nome.lower():
            return u
    return None


def estrelas(nota) -> str:
    if not nota:
        return "sem nota"
    cheias, meia = divmod(nota, 2)
    return "★" * cheias + ("½" if meia else "") + f"  ({nota / 2:g}/5)"


def montar_embed(nota: dict, review: dict | None, perfil: dict) -> dict:
    c = nota.get("content") or {}
    if c.get("type") == "artist":
        titulo, artista, capa = c.get("name", "?"), "", c.get("picture_medium")
    else:
        album = c.get("album") or {}
        titulo = c.get("title", "?")
        artista = (c.get("artist") or {}).get("name", "")
        capa = c.get("cover_medium") or c.get("cover") or album.get("cover_medium") or album.get("cover")

    if review:
        link = SITE + review.get("url_slug", "")
        texto = (review.get("description") or "").strip()
        cabecalho = (review.get("title") or "").strip()
        acao = "escreveu uma review de"
        perfil = review.get("creator") or perfil
    else:
        link = SITE + c.get("url_slug", "")
        texto = cabecalho = ""
        acao = "deu nota para"

    desc = f"**{estrelas(nota.get('rating'))}**"
    if nota.get("first_listen"):
        desc += "  ·  primeira escuta"
    if cabecalho:
        desc += f"\n\n**{cabecalho}**"
    if texto:
        if len(texto) > 3500:
            texto = texto[:3500].rstrip() + f"… [continuar lendo]({link})"
        desc += f"\n\n{texto}"

    embed = {
        "title": (f"{titulo} — {artista}" if artista else titulo)[:256],
        "url": link,
        "color": COR,
        "description": desc,
        "author": {
            "name": f"{perfil.get('name') or perfil['username']} {acao} {TIPOS.get(c.get('type'), '')}",
            "url": f"{SITE}/{perfil['username']}/",
        },
        "footer": {"text": "Musicboard"},
        "timestamp": (review or nota).get("created_at"),
    }
    foto = perfil.get("profile_picture_small") or perfil.get("profile_picture")
    if foto:
        embed["author"]["icon_url"] = foto
    if capa:
        embed["thumbnail"] = {"url": capa}
    return embed


def enviar(embed: dict) -> None:
    corpo = json.dumps({"embeds": [embed]}).encode()
    req = urllib.request.Request(
        WEBHOOK, data=corpo, method="POST",
        headers={"Content-Type": "application/json", "User-Agent": "musicboard-discord-bot"},
    )
    for _ in range(3):
        try:
            urllib.request.urlopen(req, timeout=20).close()
            return
        except urllib.error.HTTPError as e:
            if e.code == 429:  # limite do Discord: espera e tenta de novo
                time.sleep(float(json.load(e).get("retry_after", 2)) + 0.5)
                continue
            raise
    raise RuntimeError("Discord recusou o envio 3 vezes")


def ler_seguidos() -> dict[str, bool]:
    seguidos = {}
    for linha in SEGUIDOS.read_text(encoding="utf-8").splitlines():
        partes = linha.split("#")[0].split()
        if partes:
            seguidos[partes[0].lstrip("@").lower()] = len(partes) > 1 and partes[1].lower() == "notas"
    return seguidos


def main() -> int:
    if not WEBHOOK:
        print("Faltou o secret DISCORD_WEBHOOK")
        return 1
    estado = json.loads(ESTADO.read_text(encoding="utf-8")) if ESTADO.exists() else {}
    erros = 0

    for nome, incluir_notas in ler_seguidos().items():
        try:
            info = estado.get(nome)
            if not info:
                u = achar_usuario(nome)
                if not u:
                    print(f"Usuário não encontrado: {nome}")
                    continue
                notas = (get("/ratings/", creator=u["uid"], limit=1) or {}).get("results", [])
                # Primeira vez: marca o mais recente como visto, sem postar o histórico.
                estado[nome] = {
                    "uid": u["uid"],
                    "ultimo": notas[0]["created_at"] if notas else "1970",
                    "perfil": {k: u.get(k) for k in ("username", "name", "profile_picture_small")},
                }
                print(f"Começando a seguir {nome}")
                continue

            notas = (get("/ratings/", creator=info["uid"], limit=20) or {}).get("results", [])
            novas = [n for n in notas if n["created_at"] > info["ultimo"]]
            for nota in reversed(novas):
                review = get(f"/reviews/{nota['review_uid']}/") if nota.get("review_uid") else None
                if review or incluir_notas:
                    enviar(montar_embed(nota, review, info["perfil"]))
                    print(f"Postado: {nome} — {(nota.get('content') or {}).get('title')}")
                    time.sleep(1)
                info["ultimo"] = nota["created_at"]
        except Exception as err:
            erros += 1
            print(f"Erro com {nome}: {err!r}")
        time.sleep(1)

    ESTADO.write_text(json.dumps(estado, indent=2, ensure_ascii=False), encoding="utf-8")
    return 0  # erro num usuário não deve marcar o workflow como falho


if __name__ == "__main__":
    sys.exit(main())
