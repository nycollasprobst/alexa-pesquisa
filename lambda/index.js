/* =====================================================================
   Modo Pesquisa — skill da Alexa que responde perguntas com IA
   Fluxo: pergunta -> pesquisa na web (Tavily, opcional) -> Gemini resume
          em português falado -> Alexa responde e continua ouvindo.
   ===================================================================== */
const Alexa = require('ask-sdk-core');
const https = require('https');
const config = require('./config');
const PREFIXOS = require('./prefixos.json');

// A Alexa espera no máximo ~8 s pela resposta. Deixamos margem.
const PRAZO_TOTAL_MS = 7300;
const PRAZO_BUSCA_MS = 2600;
const MAX_HISTORICO = 4;

// ------------------------------------------------------------------ HTTP
// Objeto separado para poder ser trocado nos testes.
const transporte = {
  postJson(host, path, headers, body, timeoutMs) {
    return new Promise((resolve, reject) => {
      const data = JSON.stringify(body);
      const req = https.request({
        host, path, method: 'POST',
        headers: Object.assign({ 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) }, headers),
      }, (res) => {
        let txt = '';
        res.setEncoding('utf8');
        res.on('data', (c) => (txt += c));
        res.on('end', () => {
          let json = null;
          try { json = JSON.parse(txt); } catch (_) { /* resposta não-JSON */ }
          resolve({ status: res.statusCode, json, texto: txt });
        });
      });
      req.on('error', reject);
      req.setTimeout(Math.max(500, timeoutMs), () => req.destroy(new Error('tempo esgotado')));
      req.write(data);
      req.end();
    });
  },
};

// ------------------------------------------------------------------ pesquisa na web
// Palavras que indicam que a resposta depende de informação atual.
const ATUAL = /\b(hoje|ontem|amanh[ãa]|agora|atual|atualmente|recente|[uú]ltim[oa]s?|esta semana|essa semana|este m[eê]s|este ano|nesse ano|neste ano|20[2-9]\d|not[ií]cias?|aconteceu|acontecendo|placar|jogo|partida|campeonato|rodada|ganhou|venceu|perdeu|resultado|elei[çc][ãa]o|pre[çc]o|cota[çc][ãa]o|d[oó]lar|euro|bitcoin|a[çc][õo]es|bolsa|previs[ãa]o|tempo em|clima em|temperatura|chover|chuva|lan[çc]amento|lan[çc]ou|estreia|estreou|morreu|faleceu|presidente|ministro|prefeito|governador|ceo|aberto|funciona hoje|hor[aá]rio|tr[aâ]nsito|show|filme em cartaz|quanto custa|onde comprar)\b/i;

function precisaPesquisar(pergunta, forcar) {
  if (!config.TAVILY_API_KEY) return false;
  const modo = config.BUSCA_WEB || 'auto';
  if (modo === 'nunca') return false;
  if (modo === 'sempre' || forcar) return true;
  return ATUAL.test(pergunta);
}

async function pesquisarWeb(pergunta) {
  if (!config.TAVILY_API_KEY) return null;
  try {
    const r = await transporte.postJson('api.tavily.com', '/search',
      { Authorization: `Bearer ${config.TAVILY_API_KEY}` },
      { query: pergunta, search_depth: 'basic', max_results: 5, include_answer: false },
      PRAZO_BUSCA_MS);
    if (r.status !== 200 || !r.json || !Array.isArray(r.json.results)) {
      console.log('Tavily falhou', r.status, (r.texto || '').slice(0, 200));
      return null;
    }
    return r.json.results.slice(0, 5).map((x) => ({
      titulo: x.title || '',
      texto: String(x.content || '').slice(0, 700),
      fonte: x.url || '',
    }));
  } catch (e) {
    console.log('Tavily erro:', e.message);
    return null;
  }
}

// ------------------------------------------------------------------ IA (Gemini)
function hojeEmSP() {
  return new Date().toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', dateStyle: 'full', timeStyle: 'short' });
}

function instrucoes(resultados) {
  const tamanho = {
    curta: 'Responda em 1 ou 2 frases curtas.',
    media: 'Responda em no máximo 4 frases curtas (cerca de 70 palavras).',
    longa: 'Responda em até 8 frases.',
  }[config.TAMANHO_RESPOSTA] || 'Responda em no máximo 4 frases curtas.';
  let s = `Você é um assistente de voz respondendo pela Alexa, em português do Brasil. ${tamanho} ` +
    'Escreva como alguém falaria: frases naturais, sem markdown, sem listas, sem emojis, sem links e sem símbolos. ' +
    'Escreva números e unidades de forma que soem bem em voz alta. Vá direto ao ponto, sem repetir a pergunta. ' +
    'Se não tiver certeza ou a informação não estiver disponível, diga isso com honestidade em vez de inventar. ' +
    `Agora é ${hojeEmSP()}, horário de Brasília.`;
  if (resultados && resultados.length) {
    s += '\n\nResultados de uma pesquisa na internet feita agora (use quando forem relevantes; prefira os dados mais recentes; não cite URLs):\n' +
      resultados.map((r, i) => `[${i + 1}] ${r.titulo}: ${r.texto}`).join('\n');
  }
  return s;
}

function extrairTexto(json) {
  const c = json && json.candidates && json.candidates[0];
  const partes = (c && c.content && c.content.parts) || [];
  return partes.filter((p) => p.text && !p.thought).map((p) => p.text).join(' ').trim();
}

async function perguntarIA(pergunta, historico, resultados, prazoMs) {
  if (!config.GEMINI_API_KEY) throw new Error('SEM_CHAVE');
  const contents = [];
  (historico || []).forEach((h) => {
    contents.push({ role: 'user', parts: [{ text: h.p }] });
    contents.push({ role: 'model', parts: [{ text: h.r }] });
  });
  contents.push({ role: 'user', parts: [{ text: pergunta }] });

  const inicio = Date.now();
  let ultimoErro = null;
  for (const modelo of config.GEMINI_MODELOS) {
    for (const comPensamentoMinimo of [true, false]) {
      const resta = prazoMs - (Date.now() - inicio);
      if (resta < 900) throw ultimoErro || new Error('tempo esgotado');
      const generationConfig = { maxOutputTokens: 400, temperature: 0.4 };
      if (comPensamentoMinimo) generationConfig.thinkingConfig = { thinkingLevel: 'minimal' };
      const body = { systemInstruction: { parts: [{ text: instrucoes(resultados) }] }, contents, generationConfig };
      try {
        const r = await transporte.postJson('generativelanguage.googleapis.com',
          `/v1beta/models/${encodeURIComponent(modelo)}:generateContent`,
          { 'x-goog-api-key': config.GEMINI_API_KEY }, body, resta);
        if (r.status === 200) {
          const t = extrairTexto(r.json);
          if (t) return t;
          ultimoErro = new Error('resposta vazia');
          break; // tenta o próximo modelo
        }
        ultimoErro = new Error(`Gemini ${modelo} HTTP ${r.status}: ${(r.texto || '').slice(0, 200)}`);
        console.log(ultimoErro.message);
        // 400 com thinkingConfig: tenta o mesmo modelo sem ele. Outros erros: próximo modelo.
        if (!(r.status === 400 && comPensamentoMinimo)) break;
      } catch (e) {
        ultimoErro = e;
        console.log('Gemini erro:', modelo, e.message);
        break;
      }
    }
  }
  throw ultimoErro || new Error('falha na IA');
}

// ------------------------------------------------------------------ fala
function paraFala(texto) {
  return String(texto)
    .replace(/https?:\/\/\S+/g, '')
    .replace(/[*_#`>|~]+/g, ' ')
    .replace(/\[(\d+)\]/g, '')
    .replace(/&/g, ' e ')
    .replace(/[<>]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 6000);
}

async function avisarQueEstaPesquisando(handlerInput) {
  try {
    const svc = handlerInput.serviceClientFactory.getDirectiveServiceClient();
    await svc.enqueue({
      header: { requestId: handlerInput.requestEnvelope.request.requestId },
      directive: { type: 'VoicePlayer.Speak', speech: 'Deixa eu ver.' },
    });
  } catch (_) { /* não é essencial */ }
}

function montarPergunta(handlerInput) {
  const nome = Alexa.getIntentName(handlerInput.requestEnvelope);
  const slot = Alexa.getSlotValue(handlerInput.requestEnvelope, 'pergunta') || '';
  const prefixo = PREFIXOS[nome];
  return (prefixo ? `${prefixo} ${slot}` : slot).trim();
}

function responder(handlerInput, fala) {
  const rb = handlerInput.responseBuilder.speak(fala);
  if (config.CONTINUAR_OUVINDO) rb.reprompt('Mais alguma pergunta?');
  else rb.withShouldEndSession(true);
  return rb.getResponse();
}

// ------------------------------------------------------------------ handlers
const PerguntaHandler = {
  canHandle(h) {
    if (Alexa.getRequestType(h.requestEnvelope) !== 'IntentRequest') return false;
    const n = Alexa.getIntentName(h.requestEnvelope);
    return n === 'PesquisaIntent' || Object.prototype.hasOwnProperty.call(PREFIXOS, n);
  },
  async handle(h) {
    const inicio = Date.now();
    const pergunta = montarPergunta(h);
    if (pergunta.length < 2) return responder(h, 'Pode perguntar.');

    const sessao = h.attributesManager.getSessionAttributes();
    const historico = sessao.historico || [];

    // "pesquisar ..." sempre busca na web; as outras perguntas só quando parecem depender de algo atual.
    const forcar = Alexa.getIntentName(h.requestEnvelope) === 'PesquisaIntent';
    const usarWeb = precisaPesquisar(pergunta, forcar);
    // Avisa ("Deixa eu ver") enquanto pesquisa, em paralelo.
    const [, resultados] = await Promise.all([
      avisarQueEstaPesquisando(h),
      usarWeb ? pesquisarWeb(pergunta) : Promise.resolve(null),
    ]);

    let resposta;
    try {
      resposta = await perguntarIA(pergunta, historico, resultados, PRAZO_TOTAL_MS - (Date.now() - inicio));
    } catch (e) {
      console.log('Falha na IA:', e.message);
      if (e.message === 'SEM_CHAVE') {
        return h.responseBuilder.speak('A chave do Gemini ainda não foi configurada. Abra o arquivo config ponto js no site da Amazon e cole a sua chave.').withShouldEndSession(true).getResponse();
      }
      if (resultados && resultados.length) {
        resposta = `Não consegui resumir agora, mas encontrei isto: ${resultados[0].texto.split(/(?<=[.!?])\s/).slice(0, 2).join(' ')}`;
      } else {
        return responder(h, 'Desculpe, não consegui uma resposta agora. Tente perguntar de novo.');
      }
    }

    historico.push({ p: pergunta, r: resposta });
    sessao.historico = historico.slice(-MAX_HISTORICO);
    h.attributesManager.setSessionAttributes(sessao);
    console.log(JSON.stringify({ pergunta, ms: Date.now() - inicio, web: !!(resultados && resultados.length) }));
    return responder(h, paraFala(resposta));
  },
};

const AbrirHandler = {
  canHandle(h) { return Alexa.getRequestType(h.requestEnvelope) === 'LaunchRequest'; },
  handle(h) {
    return h.responseBuilder.speak('Modo pesquisa. Pode perguntar.').reprompt('O que você quer saber?').getResponse();
  },
};

const SimHandler = {
  canHandle(h) {
    return Alexa.getRequestType(h.requestEnvelope) === 'IntentRequest' && Alexa.getIntentName(h.requestEnvelope) === 'AMAZON.YesIntent';
  },
  handle(h) { return h.responseBuilder.speak('Pode perguntar.').reprompt('O que você quer saber?').getResponse(); },
};

const AjudaHandler = {
  canHandle(h) {
    return Alexa.getRequestType(h.requestEnvelope) === 'IntentRequest' && Alexa.getIntentName(h.requestEnvelope) === 'AMAZON.HelpIntent';
  },
  handle(h) {
    return h.responseBuilder
      .speak('Faça qualquer pergunta começando com quem, o que, como, quando, onde, qual, ou diga pesquisar e o assunto. Por exemplo: pesquisar a previsão do tempo para amanhã. Para sair, diga obrigado.')
      .reprompt('O que você quer saber?').getResponse();
  },
};

const SairHandler = {
  canHandle(h) {
    if (Alexa.getRequestType(h.requestEnvelope) !== 'IntentRequest') return false;
    return ['AMAZON.StopIntent', 'AMAZON.CancelIntent', 'AMAZON.NoIntent', 'AMAZON.NavigateHomeIntent', 'EncerrarIntent']
      .includes(Alexa.getIntentName(h.requestEnvelope));
  },
  handle(h) { return h.responseBuilder.speak('Até mais!').withShouldEndSession(true).getResponse(); },
};

const NaoEntendiHandler = {
  canHandle(h) {
    return Alexa.getRequestType(h.requestEnvelope) === 'IntentRequest' && Alexa.getIntentName(h.requestEnvelope) === 'AMAZON.FallbackIntent';
  },
  handle(h) {
    return h.responseBuilder
      .speak('Não entendi a pergunta. Tente começar com pesquisar, ou com quem, o que, como, quando ou onde.')
      .reprompt('O que você quer saber?').getResponse();
  },
};

const FimDeSessaoHandler = {
  canHandle(h) { return Alexa.getRequestType(h.requestEnvelope) === 'SessionEndedRequest'; },
  handle(h) { return h.responseBuilder.getResponse(); },
};

const ErroHandler = {
  canHandle() { return true; },
  handle(h, erro) {
    console.log('Erro:', erro && erro.stack);
    return h.responseBuilder.speak('Desculpe, algo deu errado. Tente de novo.').reprompt('O que você quer saber?').getResponse();
  },
};

exports.handler = Alexa.SkillBuilders.custom()
  .addRequestHandlers(AbrirHandler, PerguntaHandler, SimHandler, AjudaHandler, SairHandler, NaoEntendiHandler, FimDeSessaoHandler)
  .addErrorHandlers(ErroHandler)
  .withApiClient(new Alexa.DefaultApiClient())
  .lambda();

// Para testes locais
exports._interno = { transporte, montarPergunta, paraFala, perguntarIA, pesquisarWeb, precisaPesquisar, config };
