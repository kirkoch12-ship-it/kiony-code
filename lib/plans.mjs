export const PLANS = [
  { name: 'Free', savedChats: 3, pinnedChats: 1, browserChecks: 5, pr: { m: 0, w: 0 }, bud: 0.008, req: 20, tok: 20000, inTok: 500, maxTok: 4096 },
  { name: 'Starter', savedChats: 15, pinnedChats: 3, browserChecks: 10, pr: { m: 2, w: 0.8 }, bud: 0.02, req: 60, tok: 100000, inTok: 1500, maxTok: 6144 },
  { name: 'Pro', savedChats: 40, pinnedChats: 8, browserChecks: 20, pr: { m: 4, w: 1.7 }, bud: 0.04, req: 120, tok: 200000, inTok: 3000, maxTok: 9216 },
  { name: 'Ultra', savedChats: 100, pinnedChats: 20, browserChecks: 30, pr: { m: 10, w: 3.5 }, bud: 0.1, req: 230, tok: 500000, inTok: 8000, maxTok: 10240 },
];

export const FREE_MODEL_LIMITS = [
  { req: 40,  tok: 80000,  inTok: 2000,  maxTok: 11264, reasoningAllowance: 13312 },
  { req: 80,  tok: 200000, inTok: 4000,  maxTok: 17408, reasoningAllowance: 17408 },
  { req: 150, tok: 400000, inTok: 8000,  maxTok: 22528, reasoningAllowance: 20480 },
  { req: 280, tok: 750000, inTok: 12000, maxTok: 30720, reasoningAllowance: 22528 },
];

// Отдельный дневной пул для части платных моделей (не смешивается с основным).
export const PLUS_MODEL_LIMITS = [
  { req: 40,  tok: 55000,  inTok: 1000,  maxTok: 6144, bud: 0.016, requestBudgetPercent: 70 },
  { req: 55,  tok: 125000, inTok: 2500,  maxTok: 8192, bud: 0.04 },
  { req: 90,  tok: 250000, inTok: 5000,  maxTok: 9728, bud: 0.09 },
  { req: 120, tok: 380000, inTok: 10000, maxTok: 10240, bud: 0.2 },
];

export const PRO_MODEL_LIMITS = [
  { req: 17,  tok: 45000,  inTok: 2000,  maxTok: 8192 },
  { req: 34,  tok: 100000, inTok: 4000,  maxTok: 12288 },
  { req: 66,  tok: 200000, inTok: 8000,  maxTok: 16384 },
  { req: 100, tok: 390000, inTok: 12000, maxTok: 20480 },
];

export const REASONING_ALLOWANCES = [12288, 16384, 18432, 20480];

export function effective(user) {
  return user && user.plan > 0 && Date.now() < user.until
    ? { plan: user.plan, per: user.per, until: user.until }
    : { plan: 0, per: 'm', until: 0 };
}
