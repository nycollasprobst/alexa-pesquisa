// =====================================================================
//  CONFIGURAÇÃO — cole suas chaves aqui (no editor de código do site
//  da Amazon, aba "Code") e clique em "Deploy".
//  NÃO coloque as chaves no GitHub: este repositório é público.
// =====================================================================

module.exports = {
  // Obrigatória. Grátis em https://aistudio.google.com/apikey
  GEMINI_API_KEY: "",

  // Opcional, mas recomendada (pesquisa na internet em tempo real).
  // Grátis (1.000 pesquisas/mês) em https://app.tavily.com
  TAVILY_API_KEY: "",

  // Quando pesquisar na internet (cada pesquisa gasta 1 das 1.000 grátis do mês):
  //   "auto"   = só quando a pergunta parece depender de algo atual (hoje, preço, jogo, notícias...)
  //              ou quando você começa com "pesquisar ..."  ← recomendado
  //   "sempre" = toda pergunta      "nunca" = só a IA
  BUSCA_WEB: "auto",

  // Modelos tentados em ordem. Se um sair do ar ou estourar o limite, usa o próximo.
  GEMINI_MODELOS: ["gemini-flash-lite-latest", "gemini-3.1-flash-lite", "gemini-flash-latest"],

  // true = depois de responder, ela continua ouvindo para a próxima pergunta
  //        (você pergunta de novo sem dizer "Alexa").
  CONTINUAR_OUVINDO: true,

  // Tamanho das respostas: "curta" (1-2 frases), "media" (até 4 frases) ou "longa"
  TAMANHO_RESPOSTA: "media",
};
