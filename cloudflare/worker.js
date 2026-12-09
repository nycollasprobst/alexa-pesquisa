/* =====================================================================
   Modo Pesquisa — skill da Alexa hospedada no Cloudflare Workers (grátis)
   Fluxo: pergunta -> pesquisa na web (Tavily, opcional) -> Gemini resume
          em português falado -> Alexa responde e continua ouvindo.

   Configure em Cloudflare > seu Worker > Settings > Variables and Secrets:
     GEMINI_API_KEY  (secret, obrigatória)   https://aistudio.google.com/apikey
     TAVILY_API_KEY  (secret, recomendada)   https://app.tavily.com
     SKILL_ID        (secret, obrigatória)   ID da skill no console da Alexa (amzn1.ask.skill....)
   Opcionais (texto):
     BUSCA_WEB = auto | sempre | nunca          (padrão: auto)
     TAMANHO_RESPOSTA = curta | media | longa   (padrão: media)
     CONTINUAR_OUVINDO = sim | nao              (padrão: sim)
     GEMINI_MODELOS = lista separada por vírgula
   ===================================================================== */

const MODELOS_PADRAO = ['gemini-flash-lite-latest', 'gemini-3.1-flash-lite', 'gemini-flash-latest'];
const PRAZO_TOTAL_MS = 7300;   // a Alexa espera ~8 s
const PRAZO_BUSCA_MS = 2600;
const MAX_HISTORICO = 4;

// Palavras de início que fazem parte da pergunta (intents do modelo de voz)
const PREFIXOS = {
  PrefixoQuemIntent: 'quem', PrefixoOQueIntent: 'o que', PrefixoQueIntent: 'que', PrefixoQualIntent: 'qual',
  PrefixoQuaisIntent: 'quais', PrefixoComoIntent: 'como', PrefixoQuandoIntent: 'quando', PrefixoOndeIntent: 'onde',
  PrefixoAondeIntent: 'aonde', PrefixoQuantoIntent: 'quanto', PrefixoQuantaIntent: 'quanta', PrefixoQuantosIntent: 'quantos',
  PrefixoQuantasIntent: 'quantas', PrefixoPorQueIntent: 'por que', PrefixoPraQueIntent: 'pra que',
  PrefixoSeraQueIntent: 'será que', PrefixoEVerdadeIntent: 'é verdade que', PrefixoExisteIntent: 'existe',
  PrefixoTemIntent: 'tem', PrefixoDaPraIntent: 'dá pra', PrefixoPossoIntent: 'posso',
};

// Perguntas com estas palavras dependem de informação atual -> pesquisa na web
const ATUAL = /(^|\s)(hoje|ontem|amanh[ãa]|agora|atual|atualmente|recente|[uú]ltim[oa]s?|esta semana|essa semana|este m[eê]s|este ano|nesse ano|neste ano|20[2-9]\d|not[ií]cias?|aconteceu|acontecendo|placar|jogo|partida|campeonato|rodada|ganhou|venceu|perdeu|resultado|elei[çc][ãa]o|pre[çc]o|cota[çc][ãa]o|d[oó]lar|euro|bitcoin|a[çc][õo]es|bolsa|previs[ãa]o|tempo em|clima em|temperatura|chover|chuva|lan[çc]amento|lan[çc]ou|estreia|estreou|morreu|faleceu|presidente|ministro|prefeito|governador|ceo|aberto|funciona hoje|hor[aá]rio|tr[aâ]nsito|show|filme em cartaz|quanto custa|onde comprar)(?=\s|$|[?.!,])/i;

// ------------------------------------------------------------------ entrada
export default {
  async fetch(request, env) {
    if (request.method !== 'POST') return new Response('Modo Pesquisa está no ar.', { status: 200 });
    let req;
    try { req = await request.json(); } catch (_) { return new Response('JSON inválido', { status: 400 }); }

    // Segurança: só aceita pedidos da SUA skill, e recentes.
    const appId = (req.context && req.context.System && req.context.System.application && req.context.System.application.applicationId)
      || (req.session && req.session.application && req.session.application.applicationId);
    if (!env.SKILL_ID || appId !== env.SKILL_ID.trim()) return new Response('Skill não autorizada', { status: 403 });
    const ts = Date.parse(req.request && req.request.timestamp);
    if (!ts || Math.abs(Date.now() - ts) > 150000) return new Response('Pedido expirado', { status: 400 });

    let resposta;
    try {
      resposta = await tratar(req, env);
    } catch (e) {
      console.log('Erro:', e && e.stack);
      resposta = montar('Desculpe, algo deu errado. Tente de novo.', { reprompt: 'O que você quer saber?' });
    }
    return new Response(JSON.stringify(resposta), { headers: { 'Content-Type': 'application/json;charset=UTF-8' } });
  },
};

// ------------------------------------------------------------------ roteamento
async function tratar(req, env) {
  const tipo = req.request.type;
  const sessao = (req.session && req.session.attributes) || {};
  const cfg = lerConfig(env);

  if (tipo === 'LaunchRequest') return montar('Modo pesquisa. Pode perguntar.', { reprompt: 'O que você quer saber?' });
  if (tipo === 'SessionEndedRequest') return { version: '1.0', response: {} };
  if (tipo !== 'IntentRequest') return montar('Pode perguntar.', { reprompt: 'O que você quer saber?' });

  const nome = req.request.intent.name;
  switch (nome) {
    case 'AMAZON.YesIntent':
      return montar('Pode perguntar.', { reprompt: 'O que você quer saber?' });
    case 'AMAZON.HelpIntent':
      return montar('Faça qualquer pergunta começando com quem, o que, como, quando, onde, qual, ou diga pesquisar e o assunto. Por exemplo: pesquisar a previsão do tempo para amanhã. Para sair, diga obrigado.', { reprompt: 'O que você quer saber?' });
    case 'AMAZON.StopIntent': case 'AMAZON.CancelIntent': case 'AMAZON.NoIntent':
    case 'AMAZON.NavigateHomeIntent': case 'EncerrarIntent':
      return montar('Até mais!', { fim: true });
    case 'AMAZON.FallbackIntent':
      return montar('Não entendi a pergunta. Tente começar com pesquisar, ou com quem, o que, como, quando ou onde.', { reprompt: 'O que você quer saber?' });
  }
  if (nome !== 'PesquisaIntent' && !PREFIXOS[nome]) return montar('Pode perguntar.', { reprompt: 'O que você quer saber?' });

  // ----- pergunta
  const inicio = Date.now();
  const slots = req.request.intent.slots || {};
  const valor = (slots.pergunta && slots.pergunta.value) || '';
  const pergunta = (PREFIXOS[nome] ? `${PREFIXOS[nome]} ${valor}` : valor).trim();
  if (pergunta.length < 2) return montar('Pode perguntar.', { reprompt: 'O que você quer saber?' });
  if (!env.GEMINI_API_KEY) return montar('A chave do Gemini ainda não foi configurada no Cloudflare.', { fim: true });

  const historico = Array.isArray(sessao.historico) ? sessao.historico : [];
  const usarWeb = precisaPesquisar(pergunta, nome === 'PesquisaIntent', cfg, env);

  const [, resultados] = await Promise.all([
    avisarQueEstaPesquisando(req),
    usarWeb ? pesquisarWeb(pergunta, env) : Promise.resolve(null),
  ]);

  let texto;
  try {
    texto = await perguntarIA(pergunta, historico, resultados, PRAZO_TOTAL_MS - (Date.now() - inicio), cfg, env);
  } catch (e) {
    console.log('Falha na IA:', e.message);
    if (resultados && resultados.length) {
      texto = 'Não consegui resumir agora, mas encontrei isto: ' + resultados[0].texto.split(/(?<=[.!?])\s/).slice(0, 2).join(' ');
    } else {
      return montar('Desculpe, não consegui uma resposta agora. Tente perguntar de novo.', { reprompt: 'Mais alguma pergunta?', sessao });
    }
  }

  historico.push({ p: pergunta, r: texto });
  sessao.historico = historico.slice(-MAX_HISTORICO);
  console.log(JSON.stringify({ pergunta, ms: Date.now() - inicio, web: !!(resultados && resultados.length) }));
  return cfg.continuar
    ? montar(paraFala(texto), { reprompt: 'Mais alguma pergunta?', sessao })
    : montar(paraFala(texto), { fim: true, sessao });
}

function lerConfig(env) {
  const modelos = (env.GEMINI_MODELOS || '').split(',').map((s) => s.trim()).filter(Boolean);
  return {
    busca: (env.BUSCA_WEB || 'auto').toLowerCase(),
    tamanho: (env.TAMANHO_RESPOSTA || 'media').toLowerCase(),
    continuar: !/^(nao|não|false|0)$/i.test(env.CONTINUAR_OUVINDO || 'sim'),
    modelos: modelos.length ? modelos : MODELOS_PADRAO,
  };
}

// ------------------------------------------------------------------ resposta no formato da Alexa
function montar(fala, { reprompt, fim, sessao } = {}) {
  const r = {
    version: '1.0',
    sessionAttributes: sessao || {},
    response: {
      outputSpeech: { type: 'SSML', ssml: `<speak>${fala}</speak>` },
      shouldEndSession: !!fim || !reprompt,
    },
  };
  if (reprompt && !fim) r.response.reprompt = { outputSpeech: { type: 'SSML', ssml: `<speak>${reprompt}</speak>` } };
  return r;
}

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

// "Deixa eu ver" enquanto pesquisa (resposta progressiva da Alexa)
async function avisarQueEstaPesquisando(req) {
  try {
    const sys = req.context.System;
    await fetch(`${sys.apiEndpoint}/v1/directives`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${sys.apiAccessToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ header: { requestId: req.request.requestId }, directive: { type: 'VoicePlayer.Speak', speech: 'Deixa eu ver.' } }),
      signal: AbortSignal.timeout(1500),
    });
  } catch (_) { /* não é essencial */ }
}

// ------------------------------------------------------------------ pesquisa na web
function precisaPesquisar(pergunta, forcar, cfg, env) {
  if (!env.TAVILY_API_KEY || cfg.busca === 'nunca') return false;
  if (cfg.busca === 'sempre' || forcar) return true;
  return ATUAL.test(pergunta);
}

async function pesquisarWeb(pergunta, env) {
  try {
    const r = await fetch('https://api.tavily.com/search', {
      method: 'POST',
      headers: { Authorization: `Bearer ${env.TAVILY_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: pergunta, search_depth: 'basic', max_results: 5, include_answer: false }),
      signal: AbortSignal.timeout(PRAZO_BUSCA_MS),
    });
    if (!r.ok) { console.log('Tavily HTTP', r.status, (await r.text()).slice(0, 200)); return null; }
    const j = await r.json();
    if (!Array.isArray(j.results)) return null;
    return j.results.slice(0, 5).map((x) => ({ titulo: x.title || '', texto: String(x.content || '').slice(0, 700) }));
  } catch (e) {
    console.log('Tavily erro:', e.message);
    return null;
  }
}

// ------------------------------------------------------------------ IA (Gemini)
function instrucoes(resultados, cfg) {
  const tamanho = {
    curta: 'Responda em 1 ou 2 frases curtas.',
    media: 'Responda em no máximo 4 frases curtas (cerca de 70 palavras).',
    longa: 'Responda em até 8 frases.',
  }[cfg.tamanho] || 'Responda em no máximo 4 frases curtas.';
  const agora = new Date().toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', dateStyle: 'full', timeStyle: 'short' });
  let s = `Você é um assistente de voz respondendo pela Alexa, em português do Brasil. ${tamanho} ` +
    'Escreva como alguém falaria: frases naturais, sem markdown, sem listas, sem emojis, sem links e sem símbolos. ' +
    'Escreva números e unidades de forma que soem bem em voz alta. Vá direto ao ponto, sem repetir a pergunta. ' +
    'Se não tiver certeza ou a informação não estiver disponível, diga isso com honestidade em vez de inventar. ' +
    `Agora é ${agora}, horário de Brasília.`;
  if (resultados && resultados.length) {
    s += '\n\nResultados de uma pesquisa na internet feita agora (use quando forem relevantes; prefira os dados mais recentes; não cite URLs):\n' +
      resultados.map((r, i) => `[${i + 1}] ${r.titulo}: ${r.texto}`).join('\n');
  }
  return s;
}

async function perguntarIA(pergunta, historico, resultados, prazoMs, cfg, env) {
  const contents = [];
  historico.forEach((h) => {
    contents.push({ role: 'user', parts: [{ text: String(h.p) }] });
    contents.push({ role: 'model', parts: [{ text: String(h.r) }] });
  });
  contents.push({ role: 'user', parts: [{ text: pergunta }] });

  const inicio = Date.now();
  let ultimoErro = null;
  for (const modelo of cfg.modelos) {
    for (const pensamentoMinimo of [true, false]) {
      const resta = prazoMs - (Date.now() - inicio);
      if (resta < 900) throw ultimoErro || new Error('tempo esgotado');
      const generationConfig = { maxOutputTokens: 400, temperature: 0.4 };
      if (pensamentoMinimo) generationConfig.thinkingConfig = { thinkingLevel: 'minimal' };
      try {
        const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(modelo)}:generateContent`, {
          method: 'POST',
          headers: { 'x-goog-api-key': env.GEMINI_API_KEY, 'Content-Type': 'application/json' },
          body: JSON.stringify({ systemInstruction: { parts: [{ text: instrucoes(resultados, cfg) }] }, contents, generationConfig }),
          signal: AbortSignal.timeout(resta),
        });
        if (r.ok) {
          const j = await r.json();
          const c = j.candidates && j.candidates[0];
          const t = ((c && c.content && c.content.parts) || []).filter((p) => p.text && !p.thought).map((p) => p.text).join(' ').trim();
          if (t) return t;
          ultimoErro = new Error('resposta vazia');
          break;
        }
        ultimoErro = new Error(`Gemini ${modelo} HTTP ${r.status}: ${(await r.text()).slice(0, 200)}`);
        console.log(ultimoErro.message);
        if (!(r.status === 400 && pensamentoMinimo)) break; // 400: tenta sem thinkingConfig; outros: próximo modelo
      } catch (e) {
        ultimoErro = e;
        console.log('Gemini erro:', modelo, e.message);
        break;
      }
    }
  }
  throw ultimoErro || new Error('falha na IA');
}
