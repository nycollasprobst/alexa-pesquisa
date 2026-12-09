# Modo Pesquisa: skill da Alexa com IA

Pergunte qualquer coisa para a Echo, por voz. A pergunta vai para uma pesquisa na internet
(Tavily) e uma IA (Google Gemini) resume a resposta em português falado.
Tudo nos planos gratuitos.

```
Você:   Alexa, abrir modo pesquisa
Alexa:  Modo pesquisa. Pode perguntar.
Você:   Quem ganhou o jogo do Flamengo ontem?
Alexa:  Deixa eu ver… (resposta)
Você:   E quem fez os gols?          ← sem dizer "Alexa"; ela lembra do contexto
Alexa:  (resposta)
Você:   Obrigado.
```

Também funciona numa frase só: **"Alexa, pergunta pro modo pesquisa como funciona a inflação"**.

---

## Configuração (uma vez, uns 15 minutos)

Recomendo fazer pelo **computador**: o site de desenvolvedor da Amazon é ruim no celular.

### 1. Pegue as chaves gratuitas

| Serviço | Para quê | Onde | Obrigatória? |
|---|---|---|---|
| Google Gemini | A IA que responde | https://aistudio.google.com/apikey → **Create API key** | Sim |
| Tavily | Pesquisa na internet em tempo real (notícias, resultados, preços) | https://app.tavily.com → crie a conta → copie a chave `tvly-…` | Recomendada |

Sem a Tavily a skill funciona, mas só com o conhecimento da IA, sem notícias do dia.

### 2. Entre no console de desenvolvedor da Alexa

Acesse https://developer.amazon.com/alexa/console/ask e entre com **a mesma conta Amazon da sua Echo**.
Na primeira vez ele pede para criar o perfil de desenvolvedor (gratuito).

### 3. Crie a skill importando este repositório

1. **Create Skill**
2. Nome: `Modo Pesquisa` · Idioma principal: **Portuguese (BR)**
3. Tipo / modelo: **Other** → **Custom**
4. Hospedagem: **Alexa-hosted (Node.js)** · Região: **US East (N. Virginia)**
5. Na tela de templates, clique em **Import skill** e cole:
   ```
   https://github.com/nycollasprobst/alexa-pesquisa.git
   ```
6. Aguarde 1 ou 2 minutos até a skill abrir.

### 4. Cole as chaves

1. Aba **Code** → abra `lambda/config.js`
2. Cole as chaves entre as aspas:
   ```js
   GEMINI_API_KEY: "sua-chave-do-gemini",
   TAVILY_API_KEY: "tvly-sua-chave",
   ```
3. Clique em **Save** e depois em **Deploy** (espere a mensagem de sucesso).

### 5. Ative para a sua Echo

1. Aba **Build** → se aparecer, clique em **Build skill** e espere terminar.
2. Aba **Test** → troque **Off** por **Development**.
3. Teste digitando ali: `abrir modo pesquisa` e depois `quem descobriu o Brasil`.

Pronto: a skill já funciona em todas as Echos da sua conta. Ela fica só para você, sem publicar nada.

---

## Como perguntar

As perguntas precisam começar com uma destas palavras (é uma regra da Alexa para frases livres):

- **quem, o que, que, qual, quais, como, quando, onde, quanto(s), por que, será que, é verdade que, existe, tem, dá pra, posso**
- ou **pesquisar / pesquisa / procure / me diga / me fala / me explica / quero saber / e…** + o assunto

Exemplos: "qual a previsão do tempo para amanhã em Curitiba", "pesquisar preço do dólar hoje",
"me explica o que é taxa Selic", "e quanto custava no ano passado?".

Para sair: **obrigado**, **tchau**, **parar** ou **não** (quando ela perguntar se tem mais alguma pergunta).

## Ajustes (em `lambda/config.js`)

- `BUSCA_WEB`: `"auto"` (padrão: pesquisa na internet só quando a pergunta depende de algo atual, ou quando você diz "pesquisar…"), `"sempre"` ou `"nunca"`
- `TAMANHO_RESPOSTA`: `"curta"`, `"media"` ou `"longa"`
- `CONTINUAR_OUVINDO`: `false` para ela encerrar depois de cada resposta
- `GEMINI_MODELOS`: ordem dos modelos (se um sair do ar, usa o próximo)

Depois de mudar, clique em **Deploy**.

**Trocar o nome de chamada** (ex.: "assistente pesquisa"): aba **Build** → **Invocations** → **Skill Invocation Name**
→ **Save** → **Build skill**. Use pelo menos duas palavras.

## Limites dos planos gratuitos

- **Gemini**: limite diário de perguntas por modelo (veja em https://aistudio.google.com/rate-limit). Se um modelo
  estourar, a skill tenta o próximo da lista.
- **Tavily**: 1.000 pesquisas por mês. No modo `"auto"` só gasta quando a pergunta é sobre algo atual,
  então perguntas como "por que o céu é azul" não contam. Se acabar, a skill continua respondendo só com a IA.
- **Alexa**: espera cerca de 8 segundos pela resposta, por isso as respostas são curtas e diretas.
- Se a IA falhar, a skill lê o trecho mais relevante encontrado na pesquisa.

## Problemas

- **"Não consegui uma resposta agora"**: aba **Code** → **CloudWatch Logs** mostra o erro (chave errada, limite atingido…).
- **A Echo diz que não conhece a skill**: confira se a aba **Test** está em **Development** e se a conta é a mesma da Echo.
- **Ela não entende a pergunta**: comece com "pesquisar …".

## Estrutura

```
lambda/index.js        lógica da skill (pesquisa + IA + conversa)
lambda/config.js       chaves e preferências
lambda/prefixos.json   palavras de início de pergunta
skill-package/         manifesto e modelo de voz (pt-BR)
```
