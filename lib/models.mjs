// upstream — ID для запроса к провайдеру, если он отличается от ID в Kiony Code.
// cost — расчётная стоимость в долларах за миллион токенов.
export const MODELS = {
  'gemini-3-8-flash':            { name: 'Gemini 3.8 Flash',    provider: 'coarena', cost: 0,    caps: [15, 15, 20, 25] },
  'deepseek-v4-1-flash-1017':    { name: 'DeepSeek V4.1 Flash', provider: 'coarena', cost: 0,    caps: [15, 15, 20, 25] },
  'gpt-6-luna':                  { name: 'GPT-6 Luna',          provider: 'coarena', cost: 0,    caps: [15, 15, 20, 25] },
  'claude-haiku-5-5':            { name: 'Claude Haiku 5.5',    provider: 'comet',   cost: 0.1,  caps: [3, 25, 40, 55] },
  'doubao-seed-2-0-mini-260215': { name: 'Doubao-Seed-2.0',     provider: 'comet',   cost: 0.03, caps: [8, 12, 16, 24] },
  'gpt-6-2-sol':                 { name: 'GPT-6.2 Sol',         provider: 'comet',   cost: 6,    caps: [2, 5, 10, 20], upstream: 'gpt-6.2-sol' },
  'gpt-oss-20b-free':            { name: 'GPT-OSS 20B (Free)',  provider: 'comet',   cost: 0,    caps: [15, 15, 20, 25] },
};
