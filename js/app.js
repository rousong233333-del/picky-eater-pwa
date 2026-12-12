// 挑食星人·今天吃啥 —— 主交互控制器

import {
  BUDGET_OPTIONS,
  FORTUNE_QUOTES,
  HAZARD_DICTIONARY,
  MOOD_OPTIONS,
  OFFLINE_MENU_POOL,
  QUICK_ADD_HAZARDS,
  RADIUS_OPTIONS
} from './data.js';
import {
  exportConfigJson,
  importConfigJson,
  loadConfig,
  saveConfig
} from './storage.js';
import {
  buildLocalOrderTip,
  filterCandidates,
  pickLocalRoast,
  pickWeightedRandom
} from './filter-engine.js';
import {
  buildAmapNavUrl,
  buildPlatformLinks,
  geocodeManualAddress,
  getBrowserGpsLocation,
  reverseGeocode,
  searchNearbyRestaurants
} from './amap-service.js';
import { askDeepSeekAdvisor } from './deepseek-service.js';

// ===== 全局状态 =====
let config = loadConfig();
let liveNearbyShops = []; // 高德检索到的原始周边真店缓存
let liveNearbyMeta = { loaded: false, radius: 0, coordsKey: '', error: '' };
let seenThisRound = new Set();
let currentPick = null;
let isRolling = false;
let toastTimer = null;

const $ = (id) => document.getElementById(id);

// ===== 初始化 =====
function init() {
  applyTheme(config.theme);
  registerServiceWorker();
  renderHomeControls();
  renderSettingsView();
  bindEvents();
  refreshPoolPreview();

  // 如果已配置高德 Key 且有上次位置，静默预热一次周边缓存
  if (config.amap.apiKey && config.amap.lastCoords?.lng && config.amap.lastCoords?.lat) {
    loadNearbyData({ silent: true });
  }
}

function registerServiceWorker() {
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }
}

// ===== 主题切换 =====
function applyTheme(theme) {
  const root = document.documentElement;
  if (theme === 'dark' || theme === 'light') {
    root.setAttribute('data-theme', theme);
  } else {
    root.removeAttribute('data-theme');
  }
  const iconMap = { auto: '🌗', dark: '🌙', light: '☀️' };
  $('themeIcon').textContent = iconMap[theme] || '🌗';
}

function cycleTheme() {
  const order = ['auto', 'dark', 'light'];
  const next = order[(order.indexOf(config.theme) + 1) % order.length];
  config.theme = next;
  saveConfig(config);
  applyTheme(next);
  const labelMap = { auto: '跟随系统主题', dark: '已切深色模式', light: '已切浅色模式' };
  showToast(labelMap[next]);
}

// ===== Toast 提示 =====
function showToast(msg, duration = 2600) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.classList.add('hidden');
  }, duration);
}

// ===== 视图切换 =====
function switchView(viewName) {
  const isHome = viewName === 'home';
  $('viewHome').classList.toggle('active', isHome);
  $('viewSettings').classList.toggle('active', !isHome);
  $('navHomeBtn').classList.toggle('active', isHome);
  $('navSettingsBtn').classList.toggle('active', !isHome);
  if (isHome) {
    renderHomeControls();
    refreshPoolPreview();
  } else {
    renderSettingsView();
  }
}

// ===== 首页控件渲染 =====
function renderHomeControls() {
  $('fortuneBadge').textContent = String(config.fortuneCount || 0);

  // 1. 心情/状态胶囊
  const moodWrap = $('moodPills');
  moodWrap.innerHTML = '';
  for (const m of MOOD_OPTIONS) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `pill-btn ${config.uiState.mood === m.id ? 'active' : ''}`;
    btn.textContent = `${m.emoji} ${m.label}`;
    btn.addEventListener('click', () => {
      config.uiState.mood = m.id;
      saveConfig(config);
      renderHomeControls();
      refreshPoolPreview();
    });
    moodWrap.appendChild(btn);
  }
  const activeMood = MOOD_OPTIONS.find((m) => m.id === config.uiState.mood) || MOOD_OPTIONS[0];
  $('moodHintText').textContent = activeMood.hint;

  // 2. 预算胶囊
  const budgetWrap = $('budgetPills');
  budgetWrap.innerHTML = '';
  for (const b of BUDGET_OPTIONS) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `pill-btn ${config.uiState.budget === b.id ? 'active' : ''}`;
    btn.textContent = b.short;
    btn.title = b.label;
    btn.addEventListener('click', () => {
      config.uiState.budget = b.id;
      seenThisRound.clear();
      saveConfig(config);
      renderHomeControls();
      refreshPoolPreview();
    });
    budgetWrap.appendChild(btn);
  }

  // 自定义预算输入框显隐与回填
  const isCustomBudget = config.uiState.budget === 'custom';
  $('customBudgetBox').classList.toggle('hidden', !isCustomBudget);
  if ($('customBudgetMinInput').value !== String(config.uiState.customBudgetMin ?? '')) {
    $('customBudgetMinInput').value = String(config.uiState.customBudgetMin ?? '');
  }
  if ($('customBudgetMaxInput').value !== String(config.uiState.customBudgetMax ?? '')) {
    $('customBudgetMaxInput').value = String(config.uiState.customBudgetMax ?? '');
  }

  // 3. 搜索半径
  const hasAmapKey = Boolean(config.amap.apiKey);
  const radiusWrap = $('radiusPills');
  radiusWrap.innerHTML = '';
  for (const r of RADIUS_OPTIONS) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `mini-pill ${config.uiState.radius === r.value ? 'active' : ''} ${hasAmapKey ? '' : 'disabled'}`;
    btn.textContent = r.label;
    btn.addEventListener('click', () => {
      config.uiState.radius = r.value;
      seenThisRound.clear();
      saveConfig(config);
      renderHomeControls();
      if (hasAmapKey && config.amap.lastCoords) {
        loadNearbyData({ forceRefresh: true });
      } else if (!hasAmapKey) {
        showToast('半径在配置高德 Key 后用于周边真店检索，当前为离线模式');
      }
    });
    radiusWrap.appendChild(btn);
  }

  // 4. 快捷开关：温和/严苛 & 仅白名单
  const strictBtn = $('quickStrictBtn');
  strictBtn.textContent = config.strictMode ? '🔥 严苛模式' : '🛡️ 温和模式';
  strictBtn.classList.toggle('on', config.strictMode);

  const wlBtn = $('quickWhitelistBtn');
  wlBtn.textContent = config.whitelistOnly ? '💚 仅白名单' : '白名单加权';
  wlBtn.classList.toggle('on-green', config.whitelistOnly);

  // 5. 顶部模式胶囊 & 定位条
  updateModeAndLocationUi();
}

function updateModeAndLocationUi() {
  const hasKey = Boolean(config.amap.apiKey);
  const dot = $('modeDot');
  const statusText = $('modeStatusText');
  const locText = $('locationText');
  const locBtn = $('locateNowBtn');

  if (hasKey && liveNearbyMeta.loaded && liveNearbyShops.length > 0) {
    dot.classList.add('live');
    const locLabel = config.amap.lastCoords?.label || '周边';
    statusText.textContent = `周边真店 · ${locLabel}`;
    locText.textContent = `📍 ${locLabel}（${config.uiState.radius >= 1000 ? config.uiState.radius / 1000 + 'km' : config.uiState.radius + 'm'} · 拉取 ${liveNearbyShops.length} 家真店）`;
    locBtn.textContent = '刷新定位';
  } else if (hasKey) {
    dot.classList.remove('live');
    statusText.textContent = '已填高德 Key · 待定位';
    locText.textContent = liveNearbyMeta.error
      ? `⚠️ ${liveNearbyMeta.error}（已自动降级离线安全库）`
      : '📍 点击右侧获取 GPS 定位，拉取周边真实餐厅';
    locBtn.textContent = '立即定位';
  } else {
    dot.classList.remove('live');
    statusText.textContent = '离线安全库 · 零 Key 可用';
    locText.textContent = '当前为零 Key 离线抽签模式（填高德 Key 解锁周边真店）';
    locBtn.textContent = '配高德Key';
  }
}

function getActiveRawPool() {
  if (config.amap.apiKey && liveNearbyMeta.loaded && liveNearbyShops.length > 0) {
    return { mode: 'amap', list: liveNearbyShops };
  }
  return { mode: 'offline', list: OFFLINE_MENU_POOL };
}

function refreshPoolPreview() {
  const { mode, list } = getActiveRawPool();
  const { candidates, stats } = filterCandidates(list, config, {
    mood: config.uiState.mood,
    budget: config.uiState.budget,
    excludeIds: seenThisRound
  });

  const totalBlocked = stats.blockedByHazard + stats.blockedByShopBan;
  $('poolStatsText').textContent = `🛡️ 拦雷 ${totalBlocked} · 剩 ${candidates.length} 候选`;

  const modeLabel = mode === 'amap' ? '周边真店池' : '离线安全库';
  $('shieldSummary').textContent =
    `🛡️ ${modeLabel}共 ${stats.total} 项：忌口拦下 ${stats.blockedByHazard} 项` +
    (stats.blockedByShopBan ? `，永久拉黑 ${stats.blockedByShopBan} 项` : '') +
    (stats.blockedByBudget ? `，预算外 ${stats.blockedByBudget} 项` : '') +
    `，当前可抽 ${candidates.length} 项`;

  const samplesEl = $('shieldSamples');
  samplesEl.innerHTML = '';
  if (stats.hazardSamples.length > 0) {
    const title = document.createElement('div');
    title.className = 'shield-samples-title';
    title.textContent = `已自动为你挡刀（吃过觉得没雷可点 + 捞回白名单）：`;
    samplesEl.appendChild(title);

    const listWrap = document.createElement('div');
    listWrap.className = 'shield-chip-list';
    for (const s of stats.hazardSamples) {
      const chip = document.createElement('span');
      chip.className = 'shield-sample-chip';
      const label = document.createElement('span');
      label.textContent = `${s.name}（${s.hazard}）`;
      const rescueBtn = document.createElement('button');
      rescueBtn.type = 'button';
      rescueBtn.className = 'shield-rescue-btn';
      rescueBtn.textContent = '+ 放行';
      rescueBtn.title = `把「${s.name}」加入白名单，以后不再拦截`;
      rescueBtn.addEventListener('click', () => {
        // 去掉括号分店后缀方便整品牌放行，若无括号则用原店名
        const shortName = s.name.replace(/[(（].*?[)）]/g, '').trim() || s.name;
        if (!config.whitelist.includes(shortName)) {
          config.whitelist.push(shortName);
          saveConfig(config);
          seenThisRound.clear();
          refreshPoolPreview();
          showToast(`已将「${shortName}」捞回安全白名单，不再拦截！`);
        }
      });
      chip.appendChild(label);
      chip.appendChild(rescueBtn);
      listWrap.appendChild(chip);
    }
    samplesEl.appendChild(listWrap);
  } else {
    samplesEl.textContent = '当前池中无触发忌口黑名单的项，放心抽！';
  }

  $('resetSeenBtn').classList.toggle('hidden', seenThisRound.size === 0);
}

// ===== 高德定位与周边数据拉取 =====
async function loadNearbyData({ forceRefresh = false, silent = false, preferManual = false } = {}) {
  const apiKey = config.amap.apiKey;
  if (!apiKey) return false;

  try {
    let coords = config.amap.lastCoords;

    if (preferManual || (!coords && (config.amap.city || config.amap.manualAddress))) {
      if (!silent) showToast('正在解析手动城市/商圈位置...');
      coords = await geocodeManualAddress(apiKey, config.amap.city, config.amap.manualAddress);
      coords.updatedAt = Date.now();
      config.amap.lastCoords = coords;
      saveConfig(config);
    } else if (forceRefresh || !coords) {
      if (!silent) showToast('正在获取 GPS 定位...');
      const gps = await getBrowserGpsLocation();
      const label = await reverseGeocode(apiKey, gps.lng, gps.lat);
      coords = { lng: gps.lng, lat: gps.lat, label, updatedAt: Date.now() };
      config.amap.lastCoords = coords;
      saveConfig(config);
    }

    const coordsKey = `${coords.lng},${coords.lat}`;
    if (
      !forceRefresh &&
      liveNearbyMeta.loaded &&
      liveNearbyMeta.coordsKey === coordsKey &&
      liveNearbyMeta.radius === config.uiState.radius
    ) {
      return true;
    }

    if (!silent) showToast('正在检索周边真实餐厅...');
    const shops = await searchNearbyRestaurants({
      apiKey,
      lng: coords.lng,
      lat: coords.lat,
      radius: config.uiState.radius
    });

    liveNearbyShops = shops;
    liveNearbyMeta = {
      loaded: true,
      radius: config.uiState.radius,
      coordsKey,
      error: shops.length === 0 ? '该半径内未搜到餐饮商户，可适当放大半径' : ''
    };
    seenThisRound.clear();
    updateModeAndLocationUi();
    refreshPoolPreview();
    if (!silent) {
      showToast(shops.length > 0 ? `成功拉取周边 ${shops.length} 家真店！` : '该半径周边商户较少，已降级离线库');
    }
    return shops.length > 0;
  } catch (err) {
    liveNearbyMeta = {
      loaded: false,
      radius: config.uiState.radius,
      coordsKey: '',
      error: err?.message || '高德定位或拉取失败'
    };
    updateModeAndLocationUi();
    refreshPoolPreview();
    if (!silent) {
      showToast(`周边拉取失败（${liveNearbyMeta.error}），已平滑降级离线模式`, 3400);
    }
    return false;
  }
}

// ===== 核心摇奖拍板流程 =====
async function handleRoll({ isReroll = false } = {}) {
  if (isRolling) return;
  isRolling = true;
  $('rollBtn').disabled = true;
  $('rerollBtn').disabled = true;
  $('fallbackJumpBar').classList.add('hidden');

  try {
    // 若填了高德 Key 但还没拉过周边，自动尝试拉一次（失败静默降级离线库）
    if (config.amap.apiKey && !liveNearbyMeta.loaded) {
      await loadNearbyData({ silent: true, preferManual: Boolean(config.amap.manualAddress && !config.amap.lastCoords) });
    }

    let { mode, list } = getActiveRawPool();
    let { candidates, stats } = filterCandidates(list, config, {
      mood: config.uiState.mood,
      budget: config.uiState.budget,
      excludeIds: seenThisRound
    });

    // 若本轮全部抽完，自动重置去重池再抽
    if (candidates.length === 0 && seenThisRound.size > 0) {
      seenThisRound.clear();
      const retry = filterCandidates(list, config, {
        mood: config.uiState.mood,
        budget: config.uiState.budget,
        excludeIds: seenThisRound
      });
      candidates = retry.candidates;
      stats = retry.stats;
      if (candidates.length > 0) {
        showToast('本轮候选已全转完，自动开启新一轮！');
      }
    }

    // 若当前预算太窄导致 0 候选，自动放宽预算兜底一次并明确提示
    let relaxedBudget = false;
    if (candidates.length === 0 && config.uiState.budget !== 'any') {
      const relaxed = filterCandidates(list, config, {
        mood: config.uiState.mood,
        budget: 'any',
        excludeIds: seenThisRound
      });
      if (relaxed.candidates.length > 0) {
        candidates = relaxed.candidates;
        stats = relaxed.stats;
        relaxedBudget = true;
      }
    }

    if (candidates.length === 0) {
      $('slotEyebrow').textContent = '排雷过度提醒';
      $('slotReel').textContent = '当前条件太苛刻，0 家幸存';
      $('slotSub').textContent = '试试切回「温和模式」、放大半径，或放宽预算后再摇！';
      showToast('全部被黑名单或预算拦下了，稍微放宽一点条件吧~', 3200);
      return;
    }

    // 启动老虎机滚轮动画 + 并发请求 DeepSeek（若开启）
    const useDeepSeek = Boolean(config.deepseek.enabled && config.deepseek.apiKey);
    const aiPromise = useDeepSeek
      ? askDeepSeekAdvisor({
          candidates,
          config,
          mood: config.uiState.mood,
          budget: config.uiState.budget
        })
      : Promise.resolve({ ok: false });

    await playSlotAnimation(candidates, useDeepSeek);

    const aiRes = await aiPromise;
    let picked = null;
    let orderTip = '';
    let roast = '';
    let usedAi = false;

    if (aiRes && aiRes.ok && aiRes.picked) {
      picked = aiRes.picked;
      orderTip = aiRes.orderTip || buildLocalOrderTip(picked, config.blacklist);
      roast = aiRes.roast || pickLocalRoast(config.uiState.mood, config.uiState.budget, picked.name);
      usedAi = true;
    } else {
      picked = pickWeightedRandom(candidates);
      orderTip = buildLocalOrderTip(picked, config.blacklist);
      roast = pickLocalRoast(config.uiState.mood, config.uiState.budget, picked.name);
      if (useDeepSeek && aiRes?.error) {
        showToast(`DeepSeek 军师开了小差（${aiRes.error}），已自动切回本地拍板`, 3200);
      }
    }

    if (relaxedBudget) {
      showToast('当前预算档暂无安全候选，已自动跨档位捞了一家安全店！', 3000);
    }

    currentPick = picked;
    seenThisRound.add(picked.id);

    // 写入精简历史记录
    config.history = [
      { name: picked.name, cost: picked.cost || 0, source: picked.source || mode, time: Date.now() },
      ...(config.history || [])
    ].slice(0, 30);
    saveConfig(config);

    // 渲染结果
    $('slotEyebrow').textContent = usedAi
      ? '🐟 DeepSeek 挑食军师已拍板'
      : mode === 'amap'
        ? '📍 周边真店 · 雷区已清空'
        : '🎲 离线安全库 · 零雷拍板';
    $('slotReel').textContent = picked.name;
    $('slotSub').textContent = isReroll ? '已换一家不重样的，看看合不合胃口！' : '就决定是它了，赶紧干饭！';

    renderResultCard(picked, { roast, orderTip, usedAi });
    refreshPoolPreview();

    if (navigator.vibrate) {
      try {
        navigator.vibrate([18, 30, 24]);
      } catch {}
    }
  } finally {
    isRolling = false;
    $('rollBtn').disabled = false;
    $('rerollBtn').disabled = false;
  }
}

function playSlotAnimation(candidates, waitingAi) {
  return new Promise((resolve) => {
    const win = $('slotWindow');
    const reel = $('slotReel');
    const eyebrow = $('slotEyebrow');
    const sub = $('slotSub');

    win.classList.add('rolling');
    eyebrow.textContent = waitingAi ? '🐟 挑食军师排雷中...' : '🎰 正在摇奖排雷...';
    sub.textContent = `正在从 ${candidates.length} 家安全候选中做艰难决定`;

    const totalSteps = 14;
    let step = 0;

    function tick() {
      const sample = candidates[Math.floor(Math.random() * candidates.length)];
      reel.textContent = sample.name;
      step += 1;
      if (step >= totalSteps) {
        win.classList.remove('rolling');
        resolve();
        return;
      }
      // 模拟老虎机由快到慢的阻尼减速
      const delay = 48 + Math.floor(Math.pow(step / totalSteps, 2.2) * 140);
      setTimeout(tick, delay);
    }
    tick();
  });
}

function renderResultCard(item, { roast, orderTip, usedAi }) {
  const card = $('resultCard');
  card.classList.remove('hidden');

  const badges = $('resultBadges');
  badges.innerHTML = '';

  const addBadge = (text, cls = '') => {
    const span = document.createElement('span');
    span.className = `badge ${cls}`;
    span.textContent = text;
    badges.appendChild(span);
  };

  if (item.source === 'amap') addBadge('📍 周边真店', 'green');
  else if (item.source === 'whitelist') addBadge('💚 真爱白名单', 'green');
  else addBadge('🎲 离线安全库');

  if ((item._hitWhitelist || []).length > 0 && item.source !== 'whitelist') {
    addBadge('💚 命中真爱池', 'green');
  }
  if (usedAi) {
    addBadge('🐟 军师严选', 'gold');
  }

  $('resultCost').textContent = item.cost > 0 ? `人均约 ¥${item.cost}` : '人均以店面为准';
  $('resultName').textContent = item.name;

  const metaParts = [];
  if (item.category) metaParts.push(`🍽️ ${item.category}`);
  if (Number.isFinite(item.distance)) {
    const distStr = item.distance >= 1000 ? `${(item.distance / 1000).toFixed(2)}km` : `${item.distance}m`;
    metaParts.push(`📏 距你 ${distStr}`);
  }
  if (item.rating) metaParts.push(`⭐ ${item.rating}`);
  if (item.address) metaParts.push(`📌 ${item.address}`);
  $('resultMeta').innerHTML = metaParts.map((m) => `<span>${escapeHtml(m)}</span>`).join('');

  $('roastTitle').textContent = usedAi ? '🐟 DeepSeek 军师锐评' : '💬 损友锐评';
  $('resultRoast').textContent = roast;
  $('resultOrderTip').textContent = orderTip;

  card.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

// ===== 拉黑当前店铺 =====
function handleBanCurrentShop() {
  if (!currentPick) return;
  const exists = config.blockedShops.some(
    (b) => b.id === currentPick.id || b.name === currentPick.name
  );
  if (!exists) {
    config.blockedShops.unshift({
      id: currentPick.id,
      name: currentPick.name,
      reason: '手动拉黑',
      blockedAt: Date.now()
    });
    saveConfig(config);
  }
  showToast(`已永久拉黑「${currentPick.name}」，以后绝不再见！`, 2600);
  refreshPoolPreview();
  handleRoll({ isReroll: true });
}

// ===== 剪贴板与平台联动（拒绝易封爬虫与空白死链）=====
async function copyToClipboard(text) {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {}
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

async function handlePlatformJump(platformKey) {
  if (!currentPick) return;
  const shopName = currentPick.name;
  const links = buildPlatformLinks(shopName);
  const target = links[platformKey];
  if (!target) return;

  const copied = await copyToClipboard(shopName);
  showToast(
    copied
      ? `已复制「${shopName}」，正在尝试唤起${target.name}...`
      : `正在尝试唤起${target.name}...`,
    2800
  );

  // 显示网页版搜索兜底条，避免安卓浏览器拦截 URL Scheme 时用户干瞪眼
  const bar = $('fallbackJumpBar');
  $('fallbackJumpText').textContent = copied
    ? `店名已复制！若未自动打开${target.name} App：`
    : `若未自动打开${target.name} App：`;
  const linkEl = $('fallbackJumpLink');
  linkEl.href = target.webUrl;
  linkEl.textContent = `去${target.name}网页搜索 →`;
  bar.classList.remove('hidden');

  // 使用隐藏 iframe/location 尝试唤起本地 App，兼顾移动端与桌面端不报错
  const isMobile = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);
  if (isMobile) {
    try {
      window.location.href = target.scheme;
    } catch {}
  } else {
    window.open(target.webUrl, '_blank', 'noopener,noreferrer');
  }
}

// ===== 赛博拜财神 / 攒好运角落彩蛋 =====
function triggerFortuneEgg(event) {
  config.fortuneCount = (config.fortuneCount || 0) + 1;
  saveConfig(config);
  $('fortuneBadge').textContent = String(config.fortuneCount);

  const quote = FORTUNE_QUOTES[Math.floor(Math.random() * FORTUNE_QUOTES.length)];
  showToast(`${quote}（累计好运 ${config.fortuneCount}）`, 2800);

  const layer = $('particleLayer');
  const rect = event.currentTarget.getBoundingClientRect();
  const originX = rect.left + rect.width / 2;
  const originY = rect.top + rect.height / 2;
  const symbols = ['🧧', '✨', '💰', '🍀', '🌟', '🐱'];

  for (let i = 0; i < 10; i++) {
    const p = document.createElement('span');
    p.className = 'particle';
    p.textContent = symbols[i % symbols.length];
    const angle = (Math.PI * 2 * i) / 10 + (Math.random() - 0.5) * 0.4;
    const dist = 55 + Math.random() * 85;
    p.style.left = `${originX}px`;
    p.style.top = `${originY}px`;
    p.style.setProperty('--dx', `${Math.cos(angle) * dist}px`);
    p.style.setProperty('--dy', `${Math.sin(angle) * dist + 25}px`);
    p.style.setProperty('--rot', `${Math.round((Math.random() - 0.5) * 260)}deg`);
    layer.appendChild(p);
    setTimeout(() => p.remove(), 1000);
  }

  if (navigator.vibrate) {
    try {
      navigator.vibrate(15);
    } catch {}
  }
}

// ===== 设置页渲染 =====
function renderSettingsView() {
  $('strictModeSwitch').checked = config.strictMode;
  $('whitelistOnlySwitch').checked = config.whitelistOnly;

  // 黑名单标签
  const blWrap = $('blacklistChips');
  blWrap.innerHTML = '';
  if (config.blacklist.length === 0) {
    blWrap.innerHTML = '<div class="empty-hint">当前未设置忌口（点下方常见标签可快速添加，或在输入框自由录入）</div>';
  } else {
    for (const tag of config.blacklist) {
      const dict = HAZARD_DICTIONARY[tag];
      const kwCount = dict
        ? (dict.mild?.length || 0) + (config.strictMode ? dict.strict?.length || 0 : 0)
        : 1;
      const chip = document.createElement('span');
      chip.className = 'tag-chip';
      chip.innerHTML = `${escapeHtml(tag)} <small>×${kwCount}词</small>`;
      const rm = document.createElement('button');
      rm.type = 'button';
      rm.className = 'tag-remove';
      rm.textContent = '×';
      rm.title = `移除「${tag}」`;
      rm.addEventListener('click', () => {
        config.blacklist = config.blacklist.filter((x) => x !== tag);
        seenThisRound.clear();
        saveConfig(config);
        renderSettingsView();
        showToast(`已移除忌口「${tag}」`);
      });
      chip.appendChild(rm);
      blWrap.appendChild(chip);
    }
  }

  // 快捷点选常见忌口（仅显示尚未加入黑名单的项）
  const quickWrap = $('quickHazardChips');
  quickWrap.innerHTML = '';
  const remainingQuick = QUICK_ADD_HAZARDS.filter((h) => !config.blacklist.includes(h));
  if (remainingQuick.length === 0) {
    quickWrap.innerHTML = '<div class="empty-hint">常见忌口已全部加入~</div>';
  } else {
    for (const h of remainingQuick) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'quick-add-btn';
      btn.textContent = `+ ${h}`;
      btn.addEventListener('click', () => {
        config.blacklist.push(h);
        seenThisRound.clear();
        saveConfig(config);
        renderSettingsView();
        showToast(`已拉黑忌口「${h}」`);
      });
      quickWrap.appendChild(btn);
    }
  }

  // 白名单标签
  const wlWrap = $('whitelistChips');
  wlWrap.innerHTML = '';
  if (config.whitelist.length === 0) {
    wlWrap.innerHTML = '<div class="empty-hint">还没有录入真爱白名单，快把常去的保命店写上吧~</div>';
  } else {
    for (const tag of config.whitelist) {
      const chip = document.createElement('span');
      chip.className = 'tag-chip safe';
      chip.textContent = tag;
      const rm = document.createElement('button');
      rm.type = 'button';
      rm.className = 'tag-remove';
      rm.textContent = '×';
      rm.addEventListener('click', () => {
        config.whitelist = config.whitelist.filter((x) => x !== tag);
        saveConfig(config);
        renderSettingsView();
        showToast(`已从白名单移出「${tag}」`);
      });
      chip.appendChild(rm);
      wlWrap.appendChild(chip);
    }
  }

  // 永久拉黑店铺
  $('blockedCount').textContent = String(config.blockedShops.length);
  const bList = $('blockedShopsList');
  bList.innerHTML = '';
  if (config.blockedShops.length === 0) {
    bList.innerHTML = '<div class="empty-hint">暂无拉黑店铺。</div>';
  } else {
    for (const shop of config.blockedShops) {
      const row = document.createElement('div');
      row.className = 'blocked-item';
      const nameSpan = document.createElement('span');
      nameSpan.textContent = shop.name;
      const unbanBtn = document.createElement('button');
      unbanBtn.type = 'button';
      unbanBtn.className = 'text-btn';
      unbanBtn.textContent = '解封';
      unbanBtn.addEventListener('click', () => {
        config.blockedShops = config.blockedShops.filter((s) => s.id !== shop.id);
        saveConfig(config);
        renderSettingsView();
        showToast(`已解封「${shop.name}」`);
      });
      row.appendChild(nameSpan);
      row.appendChild(unbanBtn);
      bList.appendChild(row);
    }
  }

  // 高德 & DeepSeek 输入框回填
  $('amapKeyInput').value = config.amap.apiKey || '';
  $('amapCityInput').value = config.amap.city || '';
  $('amapAddressInput').value = config.amap.manualAddress || '';
  $('amapCoordStatus').textContent = config.amap.lastCoords
    ? `当前缓存位置：${config.amap.lastCoords.label} (${config.amap.lastCoords.lng}, ${config.amap.lastCoords.lat})`
    : '尚未获取定位坐标（填入高德 Key 后可点击 GPS 定位或手动解析地址）';

  $('deepseekEnabledSwitch').checked = Boolean(config.deepseek.enabled);
  $('deepseekKeyInput').value = config.deepseek.apiKey || '';
}

// ===== 事件绑定 =====
function bindEvents() {
  // 顶部与导航
  $('navHomeBtn').addEventListener('click', () => switchView('home'));
  $('navSettingsBtn').addEventListener('click', () => switchView('settings'));
  $('themeToggleBtn').addEventListener('click', cycleTheme);
  $('fortuneBtn').addEventListener('click', triggerFortuneEgg);

  $('modeStatusBtn').addEventListener('click', () => {
    if (config.amap.apiKey) {
      loadNearbyData({ forceRefresh: true });
    } else {
      switchView('settings');
      setTimeout(() => $('amapKeyInput').focus(), 100);
    }
  });

  $('locateNowBtn').addEventListener('click', () => {
    if (config.amap.apiKey) {
      loadNearbyData({ forceRefresh: true });
    } else {
      switchView('settings');
      setTimeout(() => $('amapKeyInput').focus(), 100);
    }
  });

  // 快捷开关
  $('quickStrictBtn').addEventListener('click', () => {
    config.strictMode = !config.strictMode;
    seenThisRound.clear();
    saveConfig(config);
    renderHomeControls();
    refreshPoolPreview();
    showToast(config.strictMode ? '已切严苛排雷模式：擦边店一刀切！' : '已切温和排雷模式');
  });

  $('quickWhitelistBtn').addEventListener('click', () => {
    config.whitelistOnly = !config.whitelistOnly;
    seenThisRound.clear();
    saveConfig(config);
    renderHomeControls();
    refreshPoolPreview();
    showToast(config.whitelistOnly ? '已锁定：只从安全白名单中抽取！' : '已切回全池抽签（白名单保持高权重）');
  });

  $('resetSeenBtn').addEventListener('click', () => {
    seenThisRound.clear();
    refreshPoolPreview();
    showToast('已重置本轮抽签记录');
  });

  // 自定义预算实时联动
  const onCustomBudgetInput = () => {
    config.uiState.customBudgetMin = $('customBudgetMinInput').value.trim();
    config.uiState.customBudgetMax = $('customBudgetMaxInput').value.trim();
    seenThisRound.clear();
    saveConfig(config);
    refreshPoolPreview();
  };
  $('customBudgetMinInput').addEventListener('input', onCustomBudgetInput);
  $('customBudgetMaxInput').addEventListener('input', onCustomBudgetInput);

  // 抽签与结果操作
  $('rollBtn').addEventListener('click', () => handleRoll({ isReroll: false }));
  $('rerollBtn').addEventListener('click', () => handleRoll({ isReroll: true }));
  $('banShopBtn').addEventListener('click', handleBanCurrentShop);

  $('copyNameBtn').addEventListener('click', async () => {
    if (!currentPick) return;
    const ok = await copyToClipboard(currentPick.name);
    showToast(ok ? `已复制店名：${currentPick.name}` : '复制失败，请手动长按店名复制');
  });

  $('navAmapBtn').addEventListener('click', () => {
    if (!currentPick) return;
    const url = buildAmapNavUrl(currentPick);
    window.open(url, '_blank', 'noopener,noreferrer');
  });

  $('openMeituanBtn').addEventListener('click', () => handlePlatformJump('meituan'));
  $('openDianpingBtn').addEventListener('click', () => handlePlatformJump('dianping'));
  $('openDouyinBtn').addEventListener('click', () => handlePlatformJump('douyin'));

  // 设置页：黑名单与白名单
  $('strictModeSwitch').addEventListener('change', (e) => {
    config.strictMode = e.target.checked;
    seenThisRound.clear();
    saveConfig(config);
    renderSettingsView();
    showToast(config.strictMode ? '已开启严苛排雷模式' : '已切换为温和排雷模式');
  });

  $('whitelistOnlySwitch').addEventListener('change', (e) => {
    config.whitelistOnly = e.target.checked;
    seenThisRound.clear();
    saveConfig(config);
    showToast(config.whitelistOnly ? '已开启仅抽安全白名单' : '已关闭仅抽白名单');
  });

  const addBlacklist = () => {
    const val = $('newBlacklistInput').value.trim();
    if (!val) return;
    if (!config.blacklist.includes(val)) {
      config.blacklist.push(val);
      seenThisRound.clear();
      saveConfig(config);
      renderSettingsView();
      showToast(`已拉黑忌口「${val}」`);
    } else {
      showToast(`「${val}」已经在黑名单里啦`);
    }
    $('newBlacklistInput').value = '';
  };
  $('addBlacklistBtn').addEventListener('click', addBlacklist);
  $('newBlacklistInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') addBlacklist();
  });

  $('resetBlacklistBtn').addEventListener('click', () => {
    if (config.blacklist.length === 0) return;
    config.blacklist = [];
    seenThisRound.clear();
    saveConfig(config);
    renderSettingsView();
    showToast('已清空所有忌口黑名单');
  });

  const addWhitelist = () => {
    const val = $('newWhitelistInput').value.trim();
    if (!val) return;
    if (!config.whitelist.includes(val)) {
      config.whitelist.push(val);
      saveConfig(config);
      renderSettingsView();
      showToast(`已加入真爱白名单「${val}」`);
    } else {
      showToast(`「${val}」已在白名单里`);
    }
    $('newWhitelistInput').value = '';
  };
  $('addWhitelistBtn').addEventListener('click', addWhitelist);
  $('newWhitelistInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') addWhitelist();
  });

  $('clearBlockedBtn').addEventListener('click', () => {
    if (config.blockedShops.length === 0) return;
    config.blockedShops = [];
    saveConfig(config);
    renderSettingsView();
    showToast('已清空永久拉黑店铺');
  });

  // 设置页：高德配置
  $('saveAmapBtn').addEventListener('click', () => {
    config.amap.apiKey = $('amapKeyInput').value.trim();
    config.amap.city = $('amapCityInput').value.trim();
    config.amap.manualAddress = $('amapAddressInput').value.trim();
    liveNearbyMeta.loaded = false;
    saveConfig(config);
    updateModeAndLocationUi();
    showToast(config.amap.apiKey ? '高德配置已保存，可点定位拉取周边真店' : '已清空高德 Key，切回离线安全库');
  });

  $('testGpsBtn').addEventListener('click', async () => {
    config.amap.apiKey = $('amapKeyInput').value.trim();
    saveConfig(config);
    if (!config.amap.apiKey) {
      showToast('请先填入高德 Web 服务 API Key 再测试定位');
      return;
    }
    await loadNearbyData({ forceRefresh: true, preferManual: false });
    renderSettingsView();
  });

  $('testManualLocBtn').addEventListener('click', async () => {
    config.amap.apiKey = $('amapKeyInput').value.trim();
    config.amap.city = $('amapCityInput').value.trim();
    config.amap.manualAddress = $('amapAddressInput').value.trim();
    saveConfig(config);
    if (!config.amap.apiKey) {
      showToast('请先填入高德 Web 服务 API Key');
      return;
    }
    await loadNearbyData({ forceRefresh: true, preferManual: true });
    renderSettingsView();
  });

  // 设置页：DeepSeek 军师
  $('deepseekEnabledSwitch').addEventListener('change', (e) => {
    config.deepseek.enabled = e.target.checked;
    config.deepseek.apiKey = $('deepseekKeyInput').value.trim();
    saveConfig(config);
    if (config.deepseek.enabled && !config.deepseek.apiKey) {
      showToast('已开启开关，别忘了填入 DeepSeek API Key 才会生效~');
    } else {
      showToast(config.deepseek.enabled ? '🐟 DeepSeek 挑食军师已上线！' : '已关闭 DeepSeek 挑食军师');
    }
  });

  $('saveDeepseekBtn').addEventListener('click', () => {
    config.deepseek.enabled = $('deepseekEnabledSwitch').checked;
    config.deepseek.apiKey = $('deepseekKeyInput').value.trim();
    saveConfig(config);
    showToast('DeepSeek 军师配置已保存至本机浏览器');
  });

  // 密码框显隐切换
  document.querySelectorAll('.toggle-vis-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = $(btn.dataset.target);
      if (!target) return;
      target.type = target.type === 'password' ? 'text' : 'password';
    });
  });

  // 导入/导出 JSON
  $('exportJsonBtn').addEventListener('click', () => {
    const includeKeys = $('exportIncludeKeys').checked;
    const json = exportConfigJson(config, includeKeys);
    const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `picky-eater-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast(includeKeys ? '已导出完整备份 JSON（含密钥）' : '已导出脱敏备份 JSON（不含密钥）');
  });

  $('importJsonBtn').addEventListener('click', () => {
    $('importFileInput').value = '';
    $('importFileInput').click();
  });

  $('importFileInput').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      config = importConfigJson(text, config);
      seenThisRound.clear();
      applyTheme(config.theme);
      renderSettingsView();
      renderHomeControls();
      refreshPoolPreview();
      showToast('配置导入成功！黑名单、白名单与拉黑记录已同步');
    } catch (err) {
      showToast(`导入失败：${err?.message || '文件格式无效'}`, 3200);
    }
  });
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

document.addEventListener('DOMContentLoaded', init);
