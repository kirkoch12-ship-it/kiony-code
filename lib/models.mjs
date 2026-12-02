// upstream — ID для запроса к провайдеру, если он отличается от ID в Kiony Code.
// input/output — цена одного токена в миллиардных долях доллара, без скидки за кэш.
export const MODELS = {
  'gemini-3-8-flash':            { name: 'Gemini 3.8 Flash',    provider: 'coarena', input: 450,  output: 2250, caps: [15, 15, 20, 25] },
  'deepseek-v4-1-flash-1017':    { name: 'DeepSeek V4.1 Flash', provider: 'coarena', input: 180,  output: 720,  caps: [15, 15, 20, 25] },
  'gpt-6-luna':                  { name: 'GPT-6 Luna',          provider: 'coarena', input: 60,   output: 300,  caps: [15, 15, 20, 25] },
  'claude-haiku-5-5':            { name: 'Claude Haiku 5.5',    provider: 'comet',   input: 80,   output: 400,  caps: [3, 25, 40, 55] },
  'doubao-seed-2-0-mini-260215': { name: 'Doubao Seed 2.0 Mini', provider: 'comet',   input: 24,   output: 240,  caps: [8, 12, 16, 24] },
  'gpt-6-2-sol':                 { name: 'GPT-6.2 Sol',         provider: 'comet',   input: 1600, output: 8000, caps: [2, 5, 10, 20], upstream: 'gpt-6.2-sol' },
  'gpt-oss-20b-free':            { name: 'GPT-OSS 20B (Free)',  provider: 'comet',   input: 0,    output: 0,    caps: [15, 15, 20, 25] },
};
