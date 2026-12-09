# Modo Conversa: skill da Alexa com IA

Converse com a Echo como numa conversa com IA: você fala livremente, ela responde, lembra do que foi dito
e, quando o assunto é algo atual, pesquisa na internet (Tavily).
IA: **Groq** (rápida, principal) com **Google Gemini** de reserva. Tudo gratuito, hospedado no
**Cloudflare Workers** (sem cartão de crédito).

```
Você:   Alexa, abrir modo conversa
Alexa:  Oi! Pode falar.
Você:   Estou pensando em viajar no fim do ano, mas não sei pra onde.
Alexa:  (sugestões…) Você prefere praia ou serra?
Você:   Praia, e não muito caro.         ← sem dizer "Alexa"; ela lembra do contexto
Alexa:  (resposta)
Você:   Qual a previsão do tempo pra Salvador amanhã?   ← pesquisa na internet
Alexa:  Deixa eu ver… (resposta)
Você:   Obrigado.
```

Também funciona numa frase só: **"Alexa, pergunta pro modo conversa como funciona a inflação"**.

> Por que Cloudflare? Desde 8/12/2026 a Amazon não permite mais criar skills "Alexa-hosted".

---

## Configuração (uma vez)

### 1. Pegue as chaves gratuitas

| Serviço | Para quê | Onde |
|---|---|---|
| Groq (recomendada) | IA principal, rápida | https://console.groq.com/keys → **Create API Key** |
| Google Gemini (recomendada) | IA de reserva | https://aistudio.google.com/apikey → **Create API key** |
| Tavily (recomendada) | Pesquisa na internet em tempo real | https://app.tavily.com → crie a conta → copie a chave `tvly-…` |

### 2. Crie a skill no console da Alexa

Em https://developer.amazon.com/alexa/console/ask (com a **mesma conta Amazon da Echo**):

1. **Create Skill** → nome `Modo Conversa`, idioma **Portuguese (BR)**
2. Tipo **Other** → modelo **Custom** → hospedagem **Provision your own**
3. Template **Start from Scratch** → **Create skill**
4. Copie o **Skill ID** (começa com `amzn1.ask.skill.`): aparece em **Build › Endpoint**, ou na lista de
   skills em **Copy Skill ID**.

### 3. Publique o Worker no Cloudflare

1. Crie a conta grátis em https://dash.cloudflare.com/sign-up
2. **Workers & Pages** → **Create** → **Start with Hello World** (ou "Create Worker") → nome `modo-pesquisa` → **Deploy**
3. **Edit code** → apague tudo e cole o conteúdo de
   [`cloudflare/worker.js`](https://raw.githubusercontent.com/nycollasprobst/alexa-pesquisa/main/cloudflare/worker.js)
   → **Deploy**
4. Volte ao Worker → **Settings** → **Variables and Secrets** → **Add**, escolha o tipo **Secret** para cada uma:

   | Nome | Valor |
   |---|---|
   | `GROQ_API_KEY` | sua chave da Groq |
   | `GEMINI_API_KEY` | sua chave do Gemini |
   | `TAVILY_API_KEY` | sua chave da Tavily |
   | `SKILL_ID` | o Skill ID copiado no passo 2 |

   → **Deploy**
5. Copie o endereço do Worker: `https://modo-pesquisa.SEU-NOME.workers.dev`
   (abrindo no navegador deve aparecer "Modo Conversa está no ar.")

### 4. Ligue a skill ao Worker

No console da Alexa, dentro da skill:

1. **Build › Interaction Model › JSON Editor** → apague tudo e cole o conteúdo de
   [`skill-package/interactionModels/custom/pt-BR.json`](https://raw.githubusercontent.com/nycollasprobst/alexa-pesquisa/main/skill-package/interactionModels/custom/pt-BR.json)
   → **Save Model** → **Build Model** (espere terminar)
2. **Build › Endpoint** → escolha **HTTPS**
   - **Default Region**: cole o endereço do Worker
   - Tipo de certificado: **"My development endpoint is a sub-domain of a domain that has a wildcard certificate from a certificate authority"**
   - **Save Endpoints**
3. **Test** → troque **Off** por **Development**, e teste na Echo: **"Alexa, abrir modo conversa"**

Pronto: funciona em todas as Echos da sua conta, só para você, sem publicar nada.

---

## Como conversar

Depois de "Alexa, abrir modo conversa", fale normalmente. Ela continua ouvindo depois de cada resposta,
então você não precisa repetir "Alexa". Responder "sim" ou "não" a uma pergunta dela também funciona.

Se ela não entender uma frase, comece com **"pesquisar…"**, **"me explica…"** ou com quem, o que, como, quando, onde.

Para sair: **obrigado**, **tchau** ou **parar**.

## Ajustes opcionais (Cloudflare › Settings › Variables, tipo texto)

| Variável | Valores | Padrão |
|---|---|---|
| `BUSCA_WEB` | `auto` (pesquisa só quando a pergunta é sobre algo atual, ou quando você diz "pesquisar…"), `sempre`, `nunca` | `auto` |
| `TAMANHO_RESPOSTA` | `curta`, `media`, `longa` | `media` |
| `CONTINUAR_OUVINDO` | `sim`, `nao` | `sim` |
| `GROQ_MODELOS` | lista separada por vírgula | `openai/gpt-oss-120b,qwen/qwen3.8-27b,openai/gpt-oss-20b` |
| `GEMINI_MODELOS` | lista separada por vírgula | `gemini-flash-lite-latest,gemini-3.1-flash-lite,gemini-flash-latest` |

**Trocar o nome de chamada**: **Build › Invocations › Skill Invocation Name** → **Save** → **Build Model** (use pelo menos duas palavras).

## Limites dos planos gratuitos

- **Cloudflare Workers**: 100.000 pedidos por dia.
- **Groq**: limite diário por modelo (veja em https://console.groq.com/settings/limits). Se um esgotar, usa o próximo e depois o Gemini.
- **Gemini**: limite diário por modelo (veja em https://aistudio.google.com/rate-limit). Se um esgotar, a skill usa o próximo.
- **Tavily**: 1.000 pesquisas por mês, gastas só quando a pergunta precisa de informação atual. Se acabar, responde só com a IA.
- **Alexa**: espera ~8 segundos pela resposta, por isso as respostas são curtas.

## Problemas

- **"Não consegui uma resposta agora"**: Cloudflare › seu Worker › **Logs** (ative "Real-time logs") mostra o erro.
- **A Alexa diz que houve um problema com a skill**: confira o endereço em **Endpoint**, o tipo de certificado e o `SKILL_ID`.
- **A Echo não conhece a skill**: confira **Test › Development** e se a conta é a mesma da Echo.

## Segurança

O Worker só responde a pedidos com o ID da sua skill e com horário recente; pedidos de outras origens são recusados.
As chaves ficam guardadas como *secrets* no Cloudflare, nunca neste repositório.
