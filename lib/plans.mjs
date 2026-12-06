export const PLANS = [
  { name: 'Free', savedChats: 3,   pinnedChats: 1,  pr: { m: 0,  w: 0 },   bud: { m: 0.008, w: 0.008 }, req: 20,  tok: 20000,  inTok: 500,  maxTok: 3072 },
  { name: 'Starter', savedChats: 15, pinnedChats: 3, pr: { m: 2,  w: 0.8 }, bud: { m: 0.02,  w: 0.035 }, req: 60,  tok: 100000, inTok: 1500, maxTok: 5120 },
  { name: 'Pro', savedChats: 40,  pinnedChats: 8,  pr: { m: 4,  w: 1.7 }, bud: { m: 0.04,  w: 0.07 },  req: 120, tok: 200000, inTok: 3000, maxTok: 8192 },
  { name: 'Ultra', savedChats: 100, pinnedChats: 20, pr: { m: 10, w: 3.5 }, bud: { m: 0.1,   w: 0.15 },  req: 230, tok: 500000, inTok: 8000, maxTok: 10240 },
];

export const FREE_MODEL_LIMITS = [
  { req: 40,  tok: 80000,  inTok: 2000,  maxTok: 10240 },
  { req: 80,  tok: 200000, inTok: 4000,  maxTok: 15360 },
  { req: 150, tok: 400000, inTok: 8000,  maxTok: 20480 },
  { req: 280, tok: 750000, inTok: 12000, maxTok: 28672 },
];

// Отдельный дневной пул для части платных моделей (не смешивается с основным).
export const PLUS_MODEL_LIMITS = [
  { req: 35,  tok: 45000,  inTok: 800,   maxTok: 5120, bud: { m: 0.014, w: 0.014 }, requestBudgetPercent: 70 },
  { req: 50,  tok: 110000, inTok: 2000,  maxTok: 7168, bud: { m: 0.035, w: 0.055 } },
  { req: 80,  tok: 220000, inTok: 4000,  maxTok: 9216, bud: { m: 0.08,  w: 0.135 } },
  { req: 120, tok: 380000, inTok: 10000, maxTok: 10240, bud: { m: 0.20,  w: 0.28  } },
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
