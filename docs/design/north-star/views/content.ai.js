/* views/content.ai.js — local sample data for the Apprentice prototype. No network; no field is a validated API schema.
   Provider templates are labels only (no logos). Model names are a "sample" list; "Load models" does not fetch a real list.
   Answer texts are generated in views/ai.js from the book's own text (fake but tied to the text). */
(function () {
  'use strict';
  var BS = window.BS;
  BS.aiData = {
    /* Provider templates: default address/label only. "local" is computed from the address kind (AI.locality), not from the template. */
    providers: [
      { id: 'openai', base: 'https://api.openai.com/v1', models: ['sample-model-a', 'sample-model-b', 'sample-model-c'] },
      { id: 'anthropic', base: 'https://api.anthropic.com', models: ['sample-model-a', 'sample-model-b'] },
      { id: 'gemini', base: 'https://generativelanguage.googleapis.com', models: ['sample-model-a', 'sample-model-b'] },
      { id: 'openrouter', base: 'https://openrouter.ai/api/v1', models: ['sample-model-a', 'sample-model-b'] },
      { id: 'deepseek', base: 'https://api.deepseek.com/v1', models: ['sample-model-a', 'sample-model-b'] },
      { id: 'opencode-go', base: 'https://opencode.ai/inference/go/v1', models: ['deepseek-v4-pro', 'kimi-k3', 'glm-5.2'] },
      { id: 'ollama', base: 'http://localhost:11434', models: ['deepseek-v4.1-flash:1017', 'sample-local-small'] },
      { id: 'lmstudio', base: 'http://localhost:1234/v1', models: ['sample-local-small'] },
      { id: 'custom', base: '', models: ['sample-model-a'] }
    ],
    /* Preset EXAMPLE (not required): the Ollama model here is only an example */
    preset: { provider: 'ollama', base: 'http://localhost:11434', model: 'deepseek-v4.1-flash:1017' },
    timeouts: [15, 30, 60],
    /* Display limit: above this character count the preview warns and may be truncated */
    limit: 4000,
    /* Term extraction: from words starting with a capital letter; these words are EXCLUDED (compared in folded form) */
    stop: ['the', 'this', 'that', 'these', 'those', 'and', 'but', 'when', 'then', 'there', 'here', 'what', 'which', 'who', 'where',
      'with', 'from', 'into', 'for', 'you', 'she', 'his', 'her', 'they', 'their', 'its', 'our', 'not', 'yes', 'chapter', 'page',
      'one', 'two', 'all', 'some', 'now', 'only', 'also', 'it', 'he', 'we', 'i', 'in', 'on', 'at', 'as', 'if', 'so', 'do', 'is', 'was',
      'bu', 'bir', 'ama', 've', 'için', 'gibi', 'çok', 'daha', 'ne', 'ya', 'ben', 'sen', 'biz', 'siz', 'onlar', 'hem', 'ise', 'ki']
  };
  /* Store the stop list folded: comparison is done with BS.fold (no dotted/dotless I trap) */
  BS.aiData.stop = BS.aiData.stop.map(function (w) { return BS.fold(w); });
})();
