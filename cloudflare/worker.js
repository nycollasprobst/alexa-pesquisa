/* =====================================================================
   Modo Conversa — skill da Alexa com IA, hospedada no Cloudflare Workers
   Fluxo: você fala -> (pesquisa na web, se precisar) -> IA responde
          -> Alexa fala e continua ouvindo, lembrando a conversa.

   IA: Groq (rápida, principal) e Google Gemini (reserva). Use pelo menos uma.

   Cloudflare > seu Worker > Settings > Variables and Secrets (tipo Secret):
     GROQ_API_KEY    recomendada   https://console.groq.com/keys
     GEMINI_API_KEY  recomendada   https://aistudio.google.com/apikey
     TAVILY_API_KEY  opcional      https://app.tavily.com   (pesquisa na internet)
     SKILL_ID        obrigatória   ID da skill (amzn1.ask.skill....). Várias? Separe por vírgula.
   Opcionais (texto):
     BUSCA_WEB = auto | sempre | nunca          (padrão: auto)
     TAMANHO_RESPOSTA = curta | media | longa   (padrão: media)
     CONTINUAR_OUVINDO = sim | nao              (padrão: sim)
     GROQ_MODELOS / GEMINI_MODELOS = listas separadas por vírgula
   ===================================================================== */

const GROQ_PADRAO = ['openai/gpt-oss-120b', 'qwen/qwen3.8-27b', 'openai/gpt-oss-20b'];
const GEMINI_PADRAO = ['gemini-flash-lite-latest', 'gemini-3.1-flash-lite', 'gemini-flash-latest'];
const PRAZO_TOTAL_MS = 7300;   // a Alexa espera ~8 s
const PRAZO_BUSCA_MS = 2200;
const MAX_HISTORICO = 8;       // trocas lembradas na conversa

// Modelos que recusaram parâmetros extras (memória enquanto o Worker está quente)
const SEM_EXTRAS = new Set();

const PREFIXOS = {
  PrefixoQuemIntent: 'quem', PrefixoOQueIntent: 'o que', PrefixoQueIntent: 'que', PrefixoQualIntent: 'qual',
  PrefixoQuaisIntent: 'quais', PrefixoComoIntent: 'como', PrefixoQuandoIntent: 'quando', PrefixoOndeIntent: 'onde',
  PrefixoAondeIntent: 'aonde', PrefixoQuantoIntent: 'quanto', PrefixoQuantaIntent: 'quanta', PrefixoQuantosIntent: 'quantos',
  PrefixoQuantasIntent: 'quantas', PrefixoPorQueIntent: 'por que', PrefixoPraQueIntent: 'pra que',
  PrefixoSeraQueIntent: 'será que', PrefixoEVerdadeIntent: 'é verdade que', PrefixoExisteIntent: 'existe',
  PrefixoTemIntent: 'tem', PrefixoDaPraIntent: 'dá pra', PrefixoPossoIntent: 'posso',
};

// Indica que a resposta depende de informação atual -> pesquisa na web
const ATUAL = /(^|\s)(hoje|ontem|amanh[ãa]|agora|atualmente|recente|recentemente|esta semana|essa semana|semana passada|este m[eê]s|este ano|neste ano|20[2-9]\d|not[ií]cias?|aconteceu|acontecendo|placar|jogo|partida|campeonato|rodada|ganhou|venceu|perdeu|resultado|elei[çc][ãa]o|pre[çc]o|cota[çc][ãa]o|d[oó]lar|euro|bitcoin|a[çc][õo]es|bolsa de valores|previs[ãa]o|clima|temperatura|chover|chuva|lan[çc]amento|lan[çc]ou|estreia|estreou|morreu|faleceu|atual presidente|presidente atual|em cartaz|quanto custa|onde comprar|tr[aâ]nsito)(?=\s|$|[?.!,])/i;

// ------------------------------------------------------------------ entrada
export default {
  async fetch(request, env) {
    if (request.method !== 'POST') return new Response('Modo Conversa está no ar.', { status: 200 });
    let req;
    try { req = await request.json(); } catch (_) { return new Response('JSON inválido', { status: 400 }); }

    // Segurança: só aceita pedidos das SUAS skills, e recentes.
    const appId = (req.context && req.context.System && req.context.System.application && req.context.System.application.applicationId)
      || (req.session && req.session.application && req.session.application.applicationId);
    const permitidos = String(env.SKILL_ID || '').split(',').map((s) => s.trim()).filter(Boolean);
    if (!permitidos.includes(appId)) return new Response('Skill não autorizada', { status: 403 });
    const ts = Date.parse(req.request && req.request.timestamp);
    if (!ts || Math.abs(Date.now() - ts) > 150000) return new Response('Pedido expirado', { status: 400 });

    let resposta;
    try {
      resposta = await tratar(req, env);
    } catch (e) {
      console.log('Erro:', e && e.stack);
      resposta = montar('Desculpe, algo deu errado. Pode repetir?', { reprompt: 'Pode falar.' });
    }
    return new Response(JSON.stringify(resposta), { headers: { 'Content-Type': 'application/json;charset=UTF-8' } });
  },
};

// ------------------------------------------------------------------ roteamento
async function tratar(req, env) {
  const tipo = req.request.type;
  const sessao = (req.session && req.session.attributes) || {};
  const historico = Array.isArray(sessao.historico) ? sessao.historico : [];
  const emConversa = historico.length > 0;
  const cfg = lerConfig(env);

  if (tipo === 'LaunchRequest') return montar('Oi! Pode falar.', { reprompt: 'Pode falar, estou ouvindo.' });
  if (tipo === 'SessionEndedRequest') return { version: '1.0', response: {} };
  if (tipo !== 'IntentRequest') return montar('Pode falar.', { reprompt: 'Pode falar.' });

  const nome = req.request.intent.name;
  const slots = req.request.intent.slots || {};
  let fala = '';

  switch (nome) {
    case 'AMAZON.StopIntent': case 'AMAZON.CancelIntent': case 'AMAZON.NavigateHomeIntent': case 'EncerrarIntent':
      return montar('Até mais!', { fim: true });
    case 'AMAZON.HelpIntent':
      return montar('É só conversar comigo normalmente, como falaria com uma pessoa. Eu lembro do que já falamos e, quando precisar, pesquiso na internet. Para sair, diga obrigado ou tchau.', { reprompt: 'Pode falar.', sessao });
    case 'AMAZON.FallbackIntent':
      return montar('Não consegui entender. Pode repetir com outras palavras?', { reprompt: 'Pode falar.', sessao });
    case 'AMAZON.YesIntent':
      if (!emConversa) return montar('Pode falar.', { reprompt: 'Pode falar.' });
      fala = 'sim';
      break;
    case 'AMAZON.NoIntent': {
      // "não" responde à IA se ela tinha feito uma pergunta; senão encerra.
      const ultima = emConversa ? String(historico[historico.length - 1].r || '') : '';
      if (!/\?\s*$/.test(ultima)) return montar('Tudo bem. Até mais!', { fim: true });
      fala = 'não';
      break;
    }
    case 'ConversaIntent':
      fala = (slots.texto && slots.texto.value) || '';
      break;
    default:
      if (nome !== 'PesquisaIntent' && !PREFIXOS[nome]) return montar('Pode falar.', { reprompt: 'Pode falar.', sessao });
      fala = `${PREFIXOS[nome] || ''} ${(slots.pergunta && slots.pergunta.value) || ''}`;
  }
  fala = fala.trim();
  if (fala.length < 2) return montar('Pode falar.', { reprompt: 'Pode falar.', sessao });
  if (!env.GROQ_API_KEY && !env.GEMINI_API_KEY) return montar('Nenhuma chave de IA foi configurada no Cloudflare.', { fim: true });

  // ----- resposta
  const inicio = Date.now();
  const usarWeb = precisaPesquisar(fala, nome === 'PesquisaIntent', cfg, env);
  const [, resultados] = await Promise.all([
    usarWeb ? avisar(req, 'Deixa eu ver.') : Promise.resolve(),
    usarWeb ? pesquisarWeb(fala, env) : Promise.resolve(null),
  ]);

  let texto, fonte;
  try {
    ({ texto, fonte } = await perguntarIA(fala, historico, resultados, PRAZO_TOTAL_MS - (Date.now() - inicio), cfg, env));
  } catch (e) {
    console.log('Falha na IA:', e.message);
    if (resultados && resultados.length) {
      texto = 'Não consegui resumir agora, mas encontrei isto: ' + resultados[0].texto.split(/(?<=[.!?])\s/).slice(0, 2).join(' ');
      fonte = 'web';
    } else {
      return montar('Desculpe, demorei demais para pensar. Pode repetir?', { reprompt: 'Pode falar.', sessao });
    }
  }

  historico.push({ p: fala.slice(0, 400), r: String(texto).slice(0, 800) });
  sessao.historico = historico.slice(-MAX_HISTORICO);
  console.log(JSON.stringify({ fala, ms: Date.now() - inicio, web: !!(resultados && resultados.length), ia: fonte }));
  return cfg.continuar
    ? montar(paraFala(texto), { reprompt: 'Mais alguma coisa?', sessao })
    : montar(paraFala(texto), { fim: true, sessao });
}

function lista(v, padrao) {
  const l = String(v || '').split(',').map((s) => s.trim()).filter(Boolean);
  return l.length ? l : padrao;
}

function lerConfig(env) {
  return {
    busca: String(env.BUSCA_WEB || 'auto').toLowerCase(),
    tamanho: String(env.TAMANHO_RESPOSTA || 'media').toLowerCase(),
    continuar: !/^(nao|não|false|0)$/i.test(env.CONTINUAR_OUVINDO || 'sim'),
    groq: lista(env.GROQ_MODELOS, GROQ_PADRAO),
    gemini: lista(env.GEMINI_MODELOS, GEMINI_PADRAO),
  };
}

// ------------------------------------------------------------------ resposta no formato da Alexa
function montar(fala, { reprompt, fim, sessao } = {}) {
  const r = {
    version: '1.0',
    sessionAttributes: sessao || {},
    response: { outputSpeech: { type: 'SSML', ssml: `<speak>${fala}</speak>` }, shouldEndSession: !!fim || !reprompt },
  };
  if (reprompt && !fim) r.response.reprompt = { outputSpeech: { type: 'SSML', ssml: `<speak>${reprompt}</speak>` } };
  return r;
}

function paraFala(texto) {
  return String(texto)
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/https?:\/\/\S+/g, '')
    .replace(/[*_#`>|~]+/g, ' ')
    .replace(/\[(\d+)\]/g, '')
    .replace(/&/g, ' e ')
    .replace(/[<>]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 6000);
}

// Fala algo enquanto processa (resposta progressiva da Alexa)
async function avisar(req, frase) {
  try {
    const sys = req.context.System;
    await fetch(`${sys.apiEndpoint}/v1/directives`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${sys.apiAccessToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ header: { requestId: req.request.requestId }, directive: { type: 'VoicePlayer.Speak', speech: frase } }),
      signal: AbortSignal.timeout(1200),
    });
  } catch (_) { /* não é essencial */ }
}

// ------------------------------------------------------------------ pesquisa na web
function precisaPesquisar(fala, forcar, cfg, env) {
  if (!env.TAVILY_API_KEY || cfg.busca === 'nunca') return false;
  if (cfg.busca === 'sempre' || forcar) return true;
  return ATUAL.test(fala);
}

async function pesquisarWeb(pergunta, env) {
  try {
    const r = await fetch('https://api.tavily.com/search', {
      method: 'POST',
      headers: { Authorization: `Bearer ${env.TAVILY_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: pergunta, search_depth: 'basic', max_results: 4, include_answer: false }),
      signal: AbortSignal.timeout(PRAZO_BUSCA_MS),
    });
    if (!r.ok) { console.log('Tavily HTTP', r.status, (await r.text()).slice(0, 200)); return null; }
    const j = await r.json();
    if (!Array.isArray(j.results)) return null;
    return j.results.slice(0, 4).map((x) => ({ titulo: x.title || '', texto: String(x.content || '').slice(0, 600) }));
  } catch (e) {
    console.log('Tavily erro:', e.message);
    return null;
  }
}

// ------------------------------------------------------------------ IA
function instrucoes(resultados, cfg) {
  const tamanho = {
    curta: 'Responda em 1 ou 2 frases.',
    media: 'Responda em até 4 frases curtas, a não ser que a pessoa peça algo mais longo, como uma história ou uma receita.',
    longa: 'Responda com o detalhe necessário, em até 10 frases.',
  }[cfg.tamanho] || 'Responda em até 4 frases curtas.';
  const agora = new Date().toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', dateStyle: 'full', timeStyle: 'short' });
  let s = 'Você é uma assistente de voz conversando com uma pessoa pela Alexa, em português do Brasil. ' +
    'Converse de forma natural, calorosa e inteligente, como uma boa amiga que sabe muito. ' +
    'Leve em conta tudo o que já foi dito na conversa: entenda referências como "isso", "e ele?" ou "a segunda opção". ' +
    'A fala da pessoa vem do reconhecimento de voz e pode ter erros; interprete a intenção mais provável. ' +
    `${tamanho} Tudo o que você escrever será falado em voz alta: nada de markdown, listas, emojis, links ou símbolos; ` +
    'escreva números e unidades como se fala. Vá direto ao ponto, sem repetir a pergunta e sem frases de enchimento. ' +
    'Se fizer sentido, termine com uma pergunta curta para continuar a conversa, mas não sempre. ' +
    'Se não souber ou não tiver certeza, diga isso em vez de inventar. ' +
    `Agora é ${agora}, horário de Brasília.`;
  if (resultados && resultados.length) {
    s += '\n\nResultados de uma pesquisa na internet feita agora para esta pergunta (use se forem relevantes, prefira os dados mais recentes, não cite sites):\n' +
      resultados.map((r, i) => `[${i + 1}] ${r.titulo}: ${r.texto}`).join('\n');
  }
  return s;
}

async function perguntarIA(fala, historico, resultados, prazoMs, cfg, env) {
  const inicio = Date.now();
  const resta = () => prazoMs - (Date.now() - inicio);
  const sistema = instrucoes(resultados, cfg);
  let ultimoErro = null;

  const tentativas = [];
  if (env.GROQ_API_KEY) cfg.groq.forEach((m) => tentativas.push(['groq', m]));
  if (env.GEMINI_API_KEY) cfg.gemini.forEach((m) => tentativas.push(['gemini', m]));

  for (const [provedor, modelo] of tentativas) {
    for (const comExtras of [true, false]) {
      const chave = `${provedor}:${modelo}`;
      if (comExtras && SEM_EXTRAS.has(chave)) continue;
      if (resta() < 900) throw ultimoErro || new Error('tempo esgotado');
      try {
        const r = provedor === 'groq'
          ? await chamarGroq(modelo, sistema, historico, fala, comExtras, resta(), env)
          : await chamarGemini(modelo, sistema, historico, fala, comExtras, resta(), env);
        if (r.texto) return { texto: r.texto, fonte: chave };
        ultimoErro = new Error(`${chave} HTTP ${r.status}: ${r.erro || 'resposta vazia'}`);
        console.log(ultimoErro.message);
        if (r.status === 400 && comExtras) { SEM_EXTRAS.add(chave); continue; } // tenta sem parâmetros extras
        break; // outro erro (limite, modelo fora do ar...): próximo modelo
      } catch (e) {
        ultimoErro = e;
        console.log('Erro', chave, e.message);
        break;
      }
    }
  }
  throw ultimoErro || new Error('falha na IA');
}

async function chamarGroq(modelo, sistema, historico, fala, comExtras, prazo, env) {
  const messages = [{ role: 'system', content: sistema }];
  historico.forEach((h) => { messages.push({ role: 'user', content: String(h.p) }); messages.push({ role: 'assistant', content: String(h.r) }); });
  messages.push({ role: 'user', content: fala });
  const body = { model: modelo, messages, temperature: 0.6, max_completion_tokens: 700 };
  if (comExtras) { body.reasoning_effort = 'low'; body.include_reasoning = false; }
  const r = await fetch('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${env.GROQ_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(prazo),
  });
  if (!r.ok) return { status: r.status, erro: (await r.text()).slice(0, 200) };
  const j = await r.json();
  const t = j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content;
  return { status: 200, texto: String(t || '').replace(/<think>[\s\S]*?<\/think>/gi, '').trim() };
}

async function chamarGemini(modelo, sistema, historico, fala, comExtras, prazo, env) {
  const contents = [];
  historico.forEach((h) => {
    contents.push({ role: 'user', parts: [{ text: String(h.p) }] });
    contents.push({ role: 'model', parts: [{ text: String(h.r) }] });
  });
  contents.push({ role: 'user', parts: [{ text: fala }] });
  const generationConfig = { maxOutputTokens: 500, temperature: 0.6 };
  if (comExtras) generationConfig.thinkingConfig = { thinkingLevel: 'minimal' };
  const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(modelo)}:generateContent`, {
    method: 'POST',
    headers: { 'x-goog-api-key': env.GEMINI_API_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({ systemInstruction: { parts: [{ text: sistema }] }, contents, generationConfig }),
    signal: AbortSignal.timeout(prazo),
  });
  if (!r.ok) return { status: r.status, erro: (await r.text()).slice(0, 200) };
  const j = await r.json();
  const c = j.candidates && j.candidates[0];
  const t = ((c && c.content && c.content.parts) || []).filter((p) => p.text && !p.thought).map((p) => p.text).join(' ').trim();
  return { status: 200, texto: t };
}
