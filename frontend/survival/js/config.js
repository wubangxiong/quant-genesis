// 全局配置：所有可调参数集中于此
export const CONFIG = {
  seed: 20080115,
  total: 100000,
  grid: { nx: 100, ny: 100, nz: 10, sx: 0.94, sy: 0.86, sz: 1.35 },

  colors: {
    bg: '#020409',
    cold: '#E8F3FF',
    ice: '#00D9FF',
    ghost: '#377BFF',
    red: '#FF173D',
    orange: '#FF7900',
    gold: '#FFD76A',
    gray: '#344353'
  },

  // 模拟演示模式（非真实回测）
  sim: {
    startYear: 2000,
    months: 312,
    liquidation: 0.24,
    streakLimit: 14,
    ddLimitMin: 0.16,
    ddLimitMax: 0.46,
    heroId: 42871,
    macroProbeStart: 16.4
  },

  // 电影演示参数
  duration: 60,
  loopHold: 3.5,
  logoStart: 55.6,
  logoEnd: 59.2,

  // 底部行情图
  chart: {
    height: 150,
    portraitHeight: 108,
    marketBase: 1000
  },

  software: {
    name: 'QUANT SURVIVAL',
    cnName: '开源量化引擎',
    github: 'github.com/your-org/strategy-survival',
    finalLines: ['100,000 STRATEGIES', 'ONE OPEN SOURCE ENGINE'],
    finalCn: '十万种策略 · 一个开源量化引擎'
  },

  audio: {
    master: 0.55,
    ambient: 0.16,
    boom: 0.85,
    crackle: 0.22,
    bell: 0.4
  },

  render: {
    maxPixelRatio: 1.75,
    bloomStrength: 0.95,
    bloomRadius: 0.62,
    bloomThreshold: 0.12,
    fragmentPool: 52000,
    deathBudgetPerFrame: 2600
  },

  // 策略族群：作为矩阵 X 方向的十个区块
  types: [
    { name: '趋势跟踪', en: 'TREND', beta: 0.80, growth: 0.20, trend: 0.70, liq: 0.30, rates: 0.30, vol: -0.10, alpha: 0.0046 },
    { name: '均值回归', en: 'MEAN REV', beta: 0.45, growth: 0.10, trend: -0.25, liq: 0.35, rates: 0.35, vol: 0.05, alpha: 0.0044 },
    { name: '动量策略', en: 'MOMENTUM', beta: 0.85, growth: 0.35, trend: 0.65, liq: 0.35, rates: 0.35, vol: -0.05, alpha: 0.0042 },
    { name: '多因子策略', en: 'MULTI-FACTOR', beta: 0.46, growth: 0.20, trend: 0.22, liq: 0.26, rates: 0.34, vol: 0.05, alpha: 0.0048 },
    { name: '网格策略', en: 'GRID', beta: 0.40, growth: 0.12, trend: -0.15, liq: 0.32, rates: 0.40, vol: -0.12, alpha: 0.0042 },
    { name: '套利策略', en: 'ARBITRAGE', beta: 0.26, growth: 0.05, trend: 0.05, liq: 0.56, rates: 0.48, vol: 0.05, alpha: 0.0040 },
    { name: '波动率策略', en: 'VOLATILITY', beta: 0.30, growth: 0.05, trend: 0.00, liq: 0.25, rates: 0.55, vol: 0.22, alpha: 0.0038 },
    { name: '机器学习策略', en: 'MACHINE LEARN', beta: 0.85, growth: 0.45, trend: 0.35, liq: 0.38, rates: 0.40, vol: 0.05, alpha: 0.0050 },
    { name: '指数增强', en: 'INDEX PLUS', beta: 0.95, growth: 0.32, trend: 0.20, liq: 0.30, rates: 0.38, vol: 0.00, alpha: 0.0038 },
    { name: '资产配置', en: 'ALLOCATION', beta: 0.44, growth: 0.24, trend: 0.12, liq: 0.18, rates: 0.48, vol: 0.05, alpha: 0.0036 }
  ],

  // 六次历史危机
  events: [
    { id: 'dotcom', monthStart: 2, monthEnd: 33, time: 3.0, peak: 3.55, end: 5.4, year: 2000, title: 'DOT-COM BUBBLE', zh: '互联网泡沫破裂', mode: 'implode', color: '#FF5A2A' },
    { id: 'gfc', monthStart: 97, monthEnd: 110, time: 7.4, peak: 8.65, end: 13.6, year: 2008, title: 'GLOBAL FINANCIAL CRISIS', zh: '全球金融危机', mode: 'wall', color: '#FF173D' },
    { id: 'crash2015', monthStart: 185, monthEnd: 193, time: 22.2, peak: 23.0, end: 25.1, year: 2015, title: 'A-SHARE VOLATILITY', zh: 'A股异常波动', mode: 'gravity', color: '#FF2040' },
    { id: 'bear2018', monthStart: 217, monthEnd: 228, time: 27.4, peak: 28.0, end: 31.5, year: 2018, title: 'GLOBAL DOWNTURN', zh: '全球市场下行', mode: 'erode', color: '#FF4B1F' },
    { id: 'crash2020', monthStart: 241, monthEnd: 245, time: 33.7, peak: 34.25, end: 39.4, year: 2020, title: 'GLOBAL MARKET CRASH', zh: '全球市场熔断', mode: 'pulse', color: '#FF173D' },
    { id: 'hike2022', monthStart: 264, monthEnd: 274, time: 45.2, peak: 46.0, end: 48.7, year: 2022, title: 'RATE HIKE CYCLE', zh: '全球加息周期', mode: 'squeeze', color: '#FF3B5C' }
  ],

  // 统一时间轴 → 模拟月份（0 = 2000-01）
  timeline: [
    { t: 0.0, m: 0 },
    { t: 3.0, m: 0 },
    { t: 5.4, m: 35 },
    { t: 7.4, m: 92 },
    { t: 7.7, m: 96 },
    { t: 13.6, m: 122 },
    { t: 15.4, m: 128 },
    { t: 20.0, m: 171 },
    { t: 22.2, m: 185 },
    { t: 25.1, m: 194 },
    { t: 26.6, m: 206 },
    { t: 27.5, m: 217 },
    { t: 31.5, m: 231 },
    { t: 32.2, m: 240 },
    { t: 33.7, m: 241 },
    { t: 34.25, m: 242 },
    { t: 39.4, m: 247 },
    { t: 42.0, m: 258 },
    { t: 44.6, m: 262 },
    { t: 45.2, m: 264 },
    { t: 48.7, m: 276 },
    { t: 50.0, m: 312 },
    { t: 66.0, m: 312 }
  ],

  // 字幕脚本（按时间轴）
  subtitles: [
    { t0: 0.7, t1: 2.5, zh: '如果让 10 万个交易策略', en: '100,000 STRATEGIES' },
    { t0: 2.5, t1: 4.3, zh: '经历过去 25 年的金融市场……', en: '25 YEARS OF MARKET HISTORY' },
    { t0: 4.5, t1: 6.6, zh: '最终能活下来几个？', en: 'HOW MANY WILL SURVIVE?' },
    { t0: 50.3, t1: 52.2, zh: '你看到的是收益。', en: 'YOU SEE RETURNS.' },
    { t0: 52.2, t1: 54.1, zh: '量化看到的是生存。', en: 'QUANTS SEE SURVIVAL.' },
    { t0: 55.6, t1: 58.6, zh: '而这一切，完全开源。', en: 'AND ALL OF THIS IS OPEN SOURCE.' }
  ],

  chartModes: ['MARKET', 'SURVIVAL']
};

export const MONTH_NAMES = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
