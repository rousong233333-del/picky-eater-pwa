// 本地 localStorage 配置管理与 JSON 导入/导出（零后端、隐私全留本机）

import { DEFAULT_BLACKLIST } from './data.js';

const STORAGE_KEY = 'picky_eater_pwa_config_v1';

export function getDefaultConfig() {
  return {
    version: 1,
    theme: 'auto', // 'auto' | 'dark' | 'light'
    strictMode: false, // false=温和模式, true=严苛模式
    whitelistOnly: false, // 是否只在安全白名单里抽
    blacklist: [...DEFAULT_BLACKLIST],
    whitelist: [],
    blockedShops: [], // [{ id, name, reason, blockedAt }]
    amap: {
      apiKey: '',
      city: '', // 可选手动城市，例如 "上海" / "杭州"
      manualAddress: '', // 可选手动商圈/地址，例如 "陆家嘴"
      lastCoords: null // { lng, lat, label, updatedAt }
    },
    deepseek: {
      enabled: false,
      apiKey: '',
      model: 'deepseek-chat',
      baseUrl: 'https://api.deepseek.com/chat/completions'
    },
    uiState: {
      mood: 'delivery',
      budget: 'daily',
      customBudgetMin: '',
      customBudgetMax: '60',
      radius: 1000
    },
    fortuneCount: 0,
    history: [] // 最近抽中记录 [{ name, cost, source, time }]
  };
}

export function loadConfig() {
  const defaults = getDefaultConfig();
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw);
    return mergeConfig(defaults, parsed);
  } catch {
    return defaults;
  }
}

export function saveConfig(cfg) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(cfg));
    return true;
  } catch {
    return false;
  }
}

function mergeConfig(base, incoming) {
  if (!incoming || typeof incoming !== 'object') return base;
  const uniqueStrings = (arr, fallback) => {
    if (!Array.isArray(arr)) return fallback;
    return [...new Set(arr.map((s) => String(s || '').trim()).filter(Boolean))];
  };

  const blockedShops = Array.isArray(incoming.blockedShops)
    ? incoming.blockedShops
        .filter((s) => s && typeof s.name === 'string' && s.name.trim())
        .map((s) => ({
          id: String(s.id || s.name),
          name: s.name.trim(),
          reason: String(s.reason || '手动拉黑'),
          blockedAt: Number(s.blockedAt) || Date.now()
        }))
    : base.blockedShops;

  return {
    ...base,
    theme: ['auto', 'dark', 'light'].includes(incoming.theme) ? incoming.theme : base.theme,
    strictMode: Boolean(incoming.strictMode),
    whitelistOnly: Boolean(incoming.whitelistOnly),
    blacklist: uniqueStrings(incoming.blacklist, base.blacklist),
    whitelist: uniqueStrings(incoming.whitelist, base.whitelist),
    blockedShops,
    amap: {
      ...base.amap,
      ...(incoming.amap && typeof incoming.amap === 'object' ? incoming.amap : {}),
      apiKey: String(incoming.amap?.apiKey || '').trim(),
      city: String(incoming.amap?.city || '').trim(),
      manualAddress: String(incoming.amap?.manualAddress || '').trim()
    },
    deepseek: {
      ...base.deepseek,
      ...(incoming.deepseek && typeof incoming.deepseek === 'object' ? incoming.deepseek : {}),
      enabled: Boolean(incoming.deepseek?.enabled),
      apiKey: String(incoming.deepseek?.apiKey || '').trim(),
      model: String(incoming.deepseek?.model || 'deepseek-chat').trim() || 'deepseek-chat',
      baseUrl: String(incoming.deepseek?.baseUrl || 'https://api.deepseek.com/chat/completions').trim()
    },
    uiState: {
      ...base.uiState,
      ...(incoming.uiState && typeof incoming.uiState === 'object' ? incoming.uiState : {})
    },
    fortuneCount: Number.isFinite(Number(incoming.fortuneCount)) ? Number(incoming.fortuneCount) : 0,
    history: Array.isArray(incoming.history) ? incoming.history.slice(0, 30) : []
  };
}

/**
 * 导出配置 JSON（默认可选择是否包含 API Key，避免误发给朋友泄露密钥）
 */
export function exportConfigJson(cfg, includeKeys = false) {
  const cloned = JSON.parse(JSON.stringify(cfg));
  if (!includeKeys) {
    cloned.amap.apiKey = '';
    cloned.deepseek.apiKey = '';
  }
  cloned.exportedAt = new Date().toISOString();
  return JSON.stringify(cloned, null, 2);
}

/**
 * 导入配置 JSON（若导入文件未带 Key，则自动保留本机已填的 Key）
 */
export function importConfigJson(jsonText, currentCfg) {
  const parsed = JSON.parse(jsonText);
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('JSON 格式不正确');
  }
  const merged = mergeConfig(getDefaultConfig(), parsed);
  if (!merged.amap.apiKey && currentCfg?.amap?.apiKey) {
    merged.amap.apiKey = currentCfg.amap.apiKey;
  }
  if (!merged.deepseek.apiKey && currentCfg?.deepseek?.apiKey) {
    merged.deepseek.apiKey = currentCfg.deepseek.apiKey;
  }
  saveConfig(merged);
  return merged;
}
