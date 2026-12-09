# Reviews do Musicboard no Discord (via GitHub Actions)

Roda sozinho no GitHub a cada 10 minutos, de graça, sem precisar deixar o PC ligado.

## Passo a passo

1. **Webhook no Discord:** no canal → ⚙️ Editar canal → Integrações → Webhooks → Novo webhook → dê nome e foto → **Copiar URL do webhook**.
2. **Repositório no GitHub:** crie um repositório **público** (em público as Actions são ilimitadas e grátis) e envie estes arquivos, incluindo a pasta `.github`.
3. **Secret:** no repositório → Settings → Secrets and variables → Actions → **New repository secret**. Nome: `DISCORD_WEBHOOK`. Valor: a URL do webhook.
4. **Quem seguir:** edite `seguidos.txt` e coloque um usuário por linha.
5. **Testar:** aba Actions → "Reviews do Musicboard" → **Run workflow**.
   Na primeira rodada ele só marca onde cada pessoa está (não posta o histórico antigo). Daí em diante, cada review nova aparece no canal.

Para seguir ou parar de seguir alguém, é só editar o `seguidos.txt` pelo próprio site do GitHub.

## Observações

- O link do webhook fica escondido no secret; não coloque ele em nenhum arquivo.
- O GitHub pode atrasar as execuções agendadas alguns minutos.
- Se o GitHub pausar o agendamento (acontece em repositórios sem atividade por muito tempo), é só reativar na aba Actions.
- O Musicboard não tem API oficial; se mudarem a API interna, o script pode parar de funcionar.
