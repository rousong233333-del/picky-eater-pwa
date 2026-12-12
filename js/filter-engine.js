// 挑食防踩雷过滤引擎：雷区联想词典硬过滤 + 温和/严苛模式 + 白名单加权 + 本地避雷暗号

import {
  BUDGET_OPTIONS,
  HAZARD_DICTIONARY,
  INVISIBLE_TRAP_RULES,
  ROAST_QUOTES
} from './data.js';

/**
 * 为当前用户的黑名单生成展开后的关键词映射
 */
export function buildExpandedHazards(blacklist, strictMode) {
  const rules = [];
  for (const rawItem of blacklist || []) {
    const label = String(rawItem || '').trim();
    if (!label) continue;
    const dict = HAZARD_DICTIONARY[label];
    const keywords = new Set([label]);
    if (dict) {
      for (const kw of dict.mild || []) keywords.add(kw);
      if (strictMode) {
        for (const kw of dict.strict || []) keywords.add(kw);
      }
    }
    rules.push({
      label,
      keywords: [...keywords].filter(Boolean)
    });
  }
  return rules;
}

function sanitizeNegations(text) {
  return String(text || '')
    .toLowerCase()
    .replace(
      /(?:不|免|无|零|非|去)(?:放|加|含)?(?:辣椒|辣|肥肉|肥|内脏|筋膜|筋|菌类|菌菇|香菇|蘑菇|茄子|生食|香菜)/g,
      ' '
    );
}

/**
 * 检查单个商户/菜品是否命中黑名单或永久拉黑列表
 * - 白名单优先豁免（用户亲口认证过的店绝不误杀）
 * - 温和模式：周边真店只对「店名」做硬过滤，招牌菜/菜系命中的转为「菜单部分带雷提醒」，避免误杀菜品丰富的综合馆子！
 * - 严苛模式：店名 + 菜系分类 + 招牌菜全量硬过滤。
 */
export function evaluateCandidateSafety(item, expandedHazards, blockedShops, options = {}) {
  const { strictMode = false, whitelist = [] } = options;
  const nameLower = String(item.name || '').toLowerCase();
  const idStr = String(item.id || '');

  // 1. 检查单店永久黑名单
  for (const blocked of blockedShops || []) {
    if (
      (blocked.id && blocked.id === idStr) ||
      (blocked.name && blocked.name.toLowerCase() === nameLower)
    ) {
      return {
        safe: false,
        reason: '已在永久单店黑名单中',
        matchedHazard: '单店拉黑',
        matchedKeyword: blocked.name,
        menuWarnings: []
      };
    }
  }

  // 2. 白名单免死金牌：用户主动加入安全白名单的店/品类，直接放行
  const hitWhitelist = matchWhitelist(item, whitelist);
  if (hitWhitelist.length > 0) {
    return { safe: true, reason: '', matchedHazard: '', matchedKeyword: '', menuWarnings: [] };
  }

  // 3. 区分核心文本与菜单扩展文本
  const isLiveShop = item.source === 'amap';
  const nameCorpus = sanitizeNegations(item.name || '');
  const fullCorpus = sanitizeNegations([
    item.name || '',
    item.category || '',
    Array.isArray(item.tags) ? item.tags.join(' ') : String(item.tags || ''),
    item.signature || ''
  ].join(' '));

  // 温和模式下：周边真店只按店名硬拦（单品类专卖店才拦）；离线单品库按全量文本硬拦；严苛模式全部按全量硬拦
  const hardCorpus = (isLiveShop && !strictMode) ? nameCorpus : fullCorpus;

  for (const rule of expandedHazards) {
    for (const kw of rule.keywords) {
      if (hardCorpus.includes(kw.toLowerCase())) {
        return {
          safe: false,
          reason: `触发忌口「${rule.label}」（命中：${kw}）`,
          matchedHazard: rule.label,
          matchedKeyword: kw,
          menuWarnings: []
        };
      }
    }
  }

  // 4. 温和模式下的综合馆子放行后，顺手扫出招牌菜/菜系里可能带雷的具体菜名，供点单暗号精准提示
  const menuWarnings = [];
  if (isLiveShop && !strictMode) {
    const extraCorpus = sanitizeNegations([
      item.category || '',
      Array.isArray(item.tags) ? item.tags.join(' ') : String(item.tags || ''),
      item.signature || ''
    ].join(' '));
    const seenWarn = new Set();
    for (const rule of expandedHazards) {
      const dict = HAZARD_DICTIONARY[rule.label];
      const checkWords = new Set([rule.label, ...(dict?.mild || []), ...(dict?.strict || [])]);
      for (const kw of checkWords) {
        if (extraCorpus.includes(kw.toLowerCase()) && !seenWarn.has(`${rule.label}:${kw}`)) {
          seenWarn.add(`${rule.label}:${kw}`);
          menuWarnings.push({ hazard: rule.label, keyword: kw });
          break;
        }
      }
    }
  }

  return { safe: true, reason: '', matchedHazard: '', matchedKeyword: '', menuWarnings };
}

/**
 * 预算区间过滤（支持预设档位与自定义 min~max 区间）
 */
export function matchesBudget(item, budgetId, customBudget = {}) {
  if (!budgetId || budgetId === 'any') return true;
  const cost = Number(item.cost);

  if (budgetId === 'custom') {
    const rawMin = String(customBudget?.min ?? '').trim();
    const rawMax = String(customBudget?.max ?? '').trim();
    const minVal = rawMin !== '' && Number.isFinite(Number(rawMin)) ? Number(rawMin) : 0;
    const maxVal = rawMax !== '' && Number.isFinite(Number(rawMax)) ? Number(rawMax) : Infinity;
    const low = Math.min(minVal, maxVal);
    const high = Math.max(minVal, maxVal);
    if (!Number.isFinite(cost) || cost <= 0) {
      // 商户无人均数据时，仅当用户没设最低价或最低价不高时温和放行
      return low <= 30;
    }
    return cost >= low && cost <= high;
  }

  const opt = BUDGET_OPTIONS.find((b) => b.id === budgetId);
  if (!opt) return true;
  // 真实商户偶发缺少人均数据时，在非极端档位放行避免误杀过多
  if (!Number.isFinite(cost) || cost <= 0) {
    return budgetId === 'daily' || budgetId === 'nice' || budgetId === 'any';
  }
  return cost >= opt.min && cost <= opt.max;
}

/**
 * 检查是否命中用户的安全白名单/真爱池
 */
export function matchWhitelist(item, whitelist) {
  if (!Array.isArray(whitelist) || whitelist.length === 0) return [];
  const corpus = [
    item.name || '',
    item.category || '',
    Array.isArray(item.tags) ? item.tags.join(' ') : ''
  ]
    .join(' ')
    .toLowerCase();

  return whitelist.filter((w) => {
    const trimmed = String(w || '').trim().toLowerCase();
    return trimmed && corpus.includes(trimmed);
  });
}

/**
 * 综合过滤并打分，返回 { candidates, stats }
 */
export function filterCandidates(rawList, config, options = {}) {
  const { mood = 'delivery', budget = 'daily', customBudget = null, excludeIds = new Set() } = options;
  const effectiveCustom = customBudget || {
    min: config?.uiState?.customBudgetMin,
    max: config?.uiState?.customBudgetMax
  };
  const expandedHazards = buildExpandedHazards(config.blacklist, config.strictMode);

  const stats = {
    total: rawList.length,
    blockedByHazard: 0,
    blockedByShopBan: 0,
    blockedByBudget: 0,
    blockedByWhitelistOnly: 0,
    blockedBySeen: 0,
    remaining: 0,
    hazardSamples: []
  };

  let safePool = [];

  for (const item of rawList) {
    const check = evaluateCandidateSafety(item, expandedHazards, config.blockedShops, {
      strictMode: config.strictMode,
      whitelist: config.whitelist
    });
    if (!check.safe) {
      if (check.matchedHazard === '单店拉黑') {
        stats.blockedByShopBan += 1;
      } else {
        stats.blockedByHazard += 1;
        if (stats.hazardSamples.length < 8) {
          stats.hazardSamples.push({
            name: item.name,
            hazard: check.matchedHazard,
            keyword: check.matchedKeyword
          });
        }
      }
      continue;
    }

    if (!matchesBudget(item, budget, effectiveCustom)) {
      stats.blockedByBudget += 1;
      continue;
    }

    const hitWhitelist = matchWhitelist(item, config.whitelist);
    if (config.whitelistOnly && hitWhitelist.length === 0) {
      stats.blockedByWhitelistOnly += 1;
      continue;
    }

    if (excludeIds.has(item.id)) {
      stats.blockedBySeen += 1;
      continue;
    }

    // 计算推荐权重：白名单命中 + 心情匹配 + 距离更近（真实店）
    let weight = 10;
    if (hitWhitelist.length > 0) weight += 22;
    if (Array.isArray(item.moods) && item.moods.includes(mood)) weight += 10;
    if (mood === 'carbs' && /面|粉|饭|饺|包|披萨|意面|汉堡|粥|粿条/.test(item.name + item.category)) {
      weight += 8;
    }
    if (mood === 'treat' && Number(item.cost) >= 50) {
      weight += 6;
    }
    if (Number.isFinite(item.distance) && item.distance > 0) {
      if (item.distance <= 600) weight += 6;
      else if (item.distance <= 1200) weight += 3;
    }

    safePool.push({
      ...item,
      _weight: weight,
      _hitWhitelist: hitWhitelist,
      _menuWarnings: check.menuWarnings || []
    });
  }

  // 如果仅白名单模式开启但当前列表里没命中，直接把用户自定义白名单本身转为虚拟安全候选，确保绝不空手而归
  if (config.whitelistOnly && safePool.length === 0 && (config.whitelist || []).length > 0) {
    for (let i = 0; i < config.whitelist.length; i++) {
      const wName = config.whitelist[i];
      const virtualId = `wl-custom-${i}-${wName}`;
      if (excludeIds.has(virtualId)) continue;
      const virtualItem = {
        id: virtualId,
        name: wName,
        category: '我的安全白名单 · 真爱池',
        cost: 0,
        distance: null,
        source: 'whitelist',
        tags: ['白名单真爱', '100%安全'],
        _weight: 20,
        _hitWhitelist: [wName]
      };
      const check = evaluateCandidateSafety(virtualItem, [], config.blockedShops);
      if (check.safe) {
        safePool.push(virtualItem);
      }
    }
  }

  stats.remaining = safePool.length;
  return { candidates: safePool, stats };
}

/**
 * 加权随机抽取 1 个候选
 */
export function pickWeightedRandom(candidates) {
  if (!candidates || candidates.length === 0) return null;
  const totalWeight = candidates.reduce((sum, c) => sum + (c._weight || 10), 0);
  let r = Math.random() * totalWeight;
  for (const c of candidates) {
    r -= c._weight || 10;
    if (r <= 0) return c;
  }
  return candidates[candidates.length - 1];
}

/**
 * 本地生成防踩雷点单暗号（即使未开启 DeepSeek 也能精准护航）
 */
export function buildLocalOrderTip(item, blacklist) {
  if (item.safeTip) return item.safeTip;

  const text = `${item.name || ''} ${item.category || ''} ${(item.tags || []).join(' ')}`;
  const activeSet = new Set(blacklist || []);

  // 优先匹配特定隐形雷 / 自选模式攻略（如麻辣烫、黄焖鸡、牛肉面等）
  for (const rule of INVISIBLE_TRAP_RULES) {
    const matchedDish = rule.match.some((m) => text.includes(m));
    const matchedHazard = rule.hazards.some((h) => activeSet.has(h));
    if (matchedDish && matchedHazard) {
      return rule.tip;
    }
  }

  // 若是综合馆子在温和模式下放行，且招牌菜/菜系里扫出了个别带雷菜名，直接精准点名避雷！
  if (Array.isArray(item._menuWarnings) && item._menuWarnings.length > 0) {
    const parts = item._menuWarnings.slice(0, 3).map((w) => `「${w.keyword}」(${w.hazard})`);
    return `多菜品馆子已放行！店里部分招牌/分类涉及 ${parts.join('、')}，点单直接绕开这些菜、挑不辣/纯瘦的其他菜品就行~`;
  }

  // 其次组合当前黑名单对应的通用避雷暗号（最多挑 2 条精炼展示）
  const tips = [];
  for (const h of blacklist || []) {
    if (HAZARD_DICTIONARY[h]?.tip) {
      tips.push(HAZARD_DICTIONARY[h].tip);
    } else {
      tips.push(`备注不要「${h}」`);
    }
    if (tips.length >= 2) break;
  }

  if (tips.length === 0) {
    return '当前无特殊黑名单限制，放心大胆点招牌菜就行！';
  }
  return `点单防踩雷暗号：${tips.join('；')}。`;
}

const lastRoastIndexMap = {};
const lastBonusIndexMap = {};

/**
 * 本地生成毒舌损友锐评（带防连续重复记忆 + 动态融入店名）
 */
export function pickLocalRoast(mood, budget, shopName = '') {
  const pool = ROAST_QUOTES[mood] || ROAST_QUOTES.survive;
  let idx = Math.floor(Math.random() * pool.length);
  if (pool.length > 1 && idx === lastRoastIndexMap[mood]) {
    idx = (idx + 1 + Math.floor(Math.random() * (pool.length - 1))) % pool.length;
  }
  lastRoastIndexMap[mood] = idx;

  const shortShop = String(shopName || '这家店').replace(/[(（].*?[)）]/g, '').trim() || '这家店';
  const main = pool[idx].replace(/\{shop\}/g, shortShop);

  const bonusPool = ROAST_QUOTES.budgetBonus?.[budget];
  let bonus = '';
  if (Array.isArray(bonusPool) && bonusPool.length > 0) {
    let bIdx = Math.floor(Math.random() * bonusPool.length);
    if (bonusPool.length > 1 && bIdx === lastBonusIndexMap[budget]) {
      bIdx = (bIdx + 1) % bonusPool.length;
    }
    lastBonusIndexMap[budget] = bIdx;
    bonus = bonusPool[bIdx];
  } else if (typeof bonusPool === 'string') {
    bonus = bonusPool;
  }

  return bonus ? `${main} ${bonus}` : main;
}
