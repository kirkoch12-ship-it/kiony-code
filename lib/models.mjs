// upstream — ID для запроса к провайдеру, если он отличается от ID в Kiony Code.
// input/output — цена одного токена в миллиардных долях доллара, без скидки за кэш.
// capability — ориентир по сложности задач для меню, от 1 до 3.
export const MODELS = {
  'glm-5.2': {
    capability: 3, name: 'GLM 5.2',
    reasoningLevels: ['high', 'max'], reasoningParam: 'reasoning_effort',
    description: 'Разбор сложных задач, проектирование, написание и отладка кода. Запросы и токены входят в квоту Plus.',
    provider: 'modelscope', upstream: 'zai-org/GLM-5.2',
    input: 0, output: 0, plus: true, caps: [5, 5, 5, 5],
  },
  'gemini-4-hydrogen': {
    capability: 3, plus: true, vision: true,
    reasoningLevels: ['low', 'medium', 'high', 'xhigh'], reasoningEffort: 'low', reasoningParam: 'reasoning_effort',
    name: 'Gemini 4 Hydrogen',
    description: 'Написание и отладка кода, длинный контекст и анализ картинок. На бесплатной квоте запросы и ответы могут использоваться для улучшения моделей.',
    provider: 'gemini', input: 0, output: 0, caps: [20, 25, 35, 50],
  },
  // Coarena's model catalog lists inline Base64 image input for Gemini and Luna.
  'gemini-3-8-flash': {
    capability: 2, plus: true, vision: true,
    reasoningLevels: ['low', 'medium', 'high', 'max'], reasoningEffort: 'low',
    name: 'Gemini 3.8 Flash', description: 'Разбор длинных текстов, документов и кода.',
    provider: 'coarena', input: 450, output: 2250, caps: [20, 25, 35, 50],
  },
  'gpt-6-luna': {
    capability: 2, plus: true, vision: true,
    reasoningLevels: ['none', 'low', 'medium', 'high', 'xhigh'],
    name: 'GPT-6 Luna', description: 'Повседневные вопросы, объяснения и небольшие задачи по коду.',
    provider: 'coarena', input: 60, output: 300, caps: [20, 25, 35, 50],
  },
  'ergo-1-0': {
    capability: 3, plus: true,
    name: 'Ergo 1.0', description: 'Агентный кодинг, длинные задачи по коду и сложная отладка.',
    provider: 'coarena', input: 600, output: 1800, caps: [12, 18, 28, 40],
  },
  'claude-haiku-5-5': {
    vision: true,
    reasoningLevels: ['off', 'low', 'medium', 'high', 'xhigh', 'max'], reasoningParam: 'anthropic',
    capability: 2,
    name: 'Claude Haiku 5.5', description: 'Редактирование текста, выжимки и разбор коротких фрагментов кода.',
    provider: 'comet', input: 80, output: 400, caps: [3, 25, 40, 55],
  },
  'mimo-v2.6-flash': {
    vision: true,
    capability: 2,
    name: 'MiMo V2.6 Flash', description: 'Написание функций, поиск ошибок и правки кода.',
    provider: 'comet', input: 112, output: 224, caps: [8, 12, 16, 24], outputLimitParam: 'max_completion_tokens',
  },
  'gpt-6-2-sol': {
    vision: true,
    reasoningLevels: ['low', 'medium', 'high', 'xhigh', 'max'], reasoningParam: 'reasoning_effort',
    capability: 3,
    name: 'GPT-6.2 Sol', description: 'Сложная отладка, проектирование и задачи в несколько шагов.',
    provider: 'comet', input: 1600, output: 8000, caps: [2, 5, 10, 20], upstream: 'gpt-6.2-sol',
    outputLimitParam: 'max_completion_tokens',
  },
  'tinsel-alpha': {
    capability: 2, vision: true,
    reasoningLevels: ['max'],
    name: 'Tinsel Alpha', description: 'Небольшие правки кода, проверка изменений и анализ изображений.',
    provider: 'gateway', upstream: 'stealth/tinsel-alpha', input: 0, output: 0, free: true,
  },
  'flint-v1.1': {
    reasoningLevels: ['low', 'medium', 'high'],
    capability: 2,
    name: 'Flint v1.1', description: 'Написание и отладка кода, разбор проекта и тесты.',
    provider: 'gateway', upstream: 'recursive/flint-v1.1', input: 0, output: 0, free: true,
  },
  'nemotron-3.5-lightning-free': {
    reasoningLevels: ['none', 'low', 'medium', 'high'],
    capability: 1,
    name: 'Nemotron 3.5 Lightning', description: 'Обычный чат, объяснение кода и длинный контекст. NVIDIA может сохранять запросы для улучшения модели.',
    provider: 'gateway', upstream: 'nvidia/nemotron-3.5-lightning-free', input: 0, output: 0, free: true,
  },
  'beam-contributor': {
    reasoningLevels: ['low', 'medium', 'high', 'xhigh', 'max'],
    capability: 3,
    name: 'Beam 1.0 Contributor', description: 'Программирование и задачи в несколько шагов. Reflection может использовать запросы и ответы для улучшения моделей.',
    provider: 'gateway', upstream: 'reflection/beam-contributor', input: 0, output: 0, free: true,
    historyAsTranscript: true, reasoningEffort: 'low',
  },
  'kado-overflow': {
    capability: 1, free: true, browserReview: false,
    reasoningLevels: ['none', 'low', 'high', 'max'], reasoningParam: 'reasoning_effort',
    name: 'DeepSeek V4 Flash',
    description: 'Резерв для чата и небольших правок кода. Провайдер может хранить запросы и ответы и добавлять партнёрские предложения.',
    provider: 'kado', input: 0, output: 0, providerOutputCap: 16384,
  },
  kado: {
    capability: 2, free: true, browserReview: false,
    reasoningLevels: ['none', 'low', 'high', 'max'], reasoningParam: 'reasoning_effort',
    name: 'DeepSeek V4.1 Flash 1017',
    description: 'Обычный чат, объяснение кода и небольшие скрипты. Провайдер может хранить запросы и ответы и добавлять партнёрские предложения.',
    provider: 'kado', input: 0, output: 0, providerOutputCap: 16384,
  },
  'ernie-5.5-flash-preview': {
    capability: 2, pro: true,
    name: 'ERNIE 5.5 Flash Preview', description: 'Быстрые ответы по тексту и коду. Провайдер может использовать запросы для обучения.',
    provider: 'kilo', upstream: 'baidu/ernie-5.5-flash-preview:free', input: 0, output: 0,
    reasoningLevels: ['none', 'low', 'medium', 'high'],
  },
  'gemma-4-31b-it': {
    capability: 2, pro: true, vision: true,
    name: 'Gemma 4 31B IT', description: 'Текст, код и разбор картинок. Провайдер может хранить запросы и ответы до 30 дней.',
    provider: 'requesty', upstream: 'google/gemma-4-31b-it', input: 0, output: 0,
    reasoningLevels: ['high'],
  },
  'particle-1': {
    capability: 3, pro: true, vision: true,
    name: 'Particle‑1', description: 'Задачи по коду и анализ картинок. Провайдер может использовать запросы для обучения.',
    provider: 'kilo', upstream: 'particle-ai/particle-1:free', input: 0, output: 0,
    reasoningLevels: ['none', 'minimal', 'low', 'medium', 'high', 'xhigh'],
  },
  'mistral-nemo': {
    capability: 1,
    name: 'Mistral Nemo 12B', description: 'Простые вопросы, короткие переводы и небольшие правки текста.',
    provider: 'gateway', upstream: 'mistral/mistral-nemo', input: 29, output: 30, caps: [15, 15, 20, 25],
  },
  'ling-3.0-flash': {
    reasoningLevels: ['off', 'on'],
    capability: 1,
    name: 'Ling 3.0 Flash', description: 'Логические задачи, объяснение кода и написание небольших функций.',
    provider: 'gateway', upstream: 'inclusionai/ling-3.0-flash', input: 21, output: 63, caps: [15, 15, 20, 25],
  },
  'qwen3.7-flash': {
    vision: true,
    reasoningLevels: ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
    capability: 2,
    name: 'Qwen 3.7 Flash', description: 'Написание и отладка кода, разбор больших фрагментов.',
    provider: 'gateway', upstream: 'alibaba/qwen3.7-flash', input: 30, output: 130, caps: [15, 15, 20, 25],
    priceTiers: [
      { minInput: 256000, input: 200, output: 800 },
      { minInput: 32000, input: 100, output: 400 },
    ],
  },
  'qwen4-35b-a3b': {
    vision: true,
    reasoningLevels: ['none', 'low', 'high', 'xhigh'],
    capability: 3,
    name: 'Qwen 4 35B A3B', description: 'Написание и отладка кода, рефакторинг и разбор длинных документов.',
    provider: 'gateway', upstream: 'alibaba/qwen4-35b-a3b', input: 60, output: 360, caps: [6, 12, 16, 20],
  },
};
