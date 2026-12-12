// 高德地图官方 Web 服务 API 客户端（周边真店检索 + WGS84→GCJ02 精准纠偏 + 手动地址/IP兜底 + 一键导航）

const AMAP_BASE = 'https://restapi.amap.com/v3';

// ===== WGS-84 转 GCJ-02（解决手机浏览器 GPS 定位在高德地图上偏移数百米的问题）=====
const PI = Math.PI;
const A = 6378245.0;
const EE = 0.00669342162296594323;

function outOfChina(lng, lat) {
  return lng < 72.004 || lng > 137.8347 || lat < 0.8293 || lat > 55.8271;
}

function transformLat(x, y) {
  let ret =
    -100.0 + 2.0 * x + 3.0 * y + 0.2 * y * y + 0.1 * x * y + 0.2 * Math.sqrt(Math.abs(x));
  ret += ((20.0 * Math.sin(6.0 * x * PI) + 20.0 * Math.sin(2.0 * x * PI)) * 2.0) / 3.0;
  ret += ((20.0 * Math.sin(y * PI) + 40.0 * Math.sin((y / 3.0) * PI)) * 2.0) / 3.0;
  ret += ((160.0 * Math.sin((y / 12.0) * PI) + 320 * Math.sin((y * PI) / 30.0)) * 2.0) / 3.0;
  return ret;
}

function transformLng(x, y) {
  let ret =
    300.0 + x + 2.0 * y + 0.1 * x * x + 0.1 * x * y + 0.1 * Math.sqrt(Math.abs(x));
  ret += ((20.0 * Math.sin(6.0 * x * PI) + 20.0 * Math.sin(2.0 * x * PI)) * 2.0) / 3.0;
  ret += ((20.0 * Math.sin(x * PI) + 40.0 * Math.sin((x / 3.0) * PI)) * 2.0) / 3.0;
  ret += ((150.0 * Math.sin((x / 12.0) * PI) + 300.0 * Math.sin((x / 30.0) * PI)) * 2.0) / 3.0;
  return ret;
}

export function wgs84ToGcj02(lng, lat) {
  if (outOfChina(lng, lat)) return { lng, lat };
  let dLat = transformLat(lng - 105.0, lat - 35.0);
  let dLng = transformLng(lng - 105.0, lat - 35.0);
  const radLat = (lat / 180.0) * PI;
  let magic = Math.sin(radLat);
  magic = 1 - EE * magic * magic;
  const sqrtMagic = Math.sqrt(magic);
  dLat = (dLat * 180.0) / (((A * (1 - EE)) / (magic * sqrtMagic)) * PI);
  dLng = (dLng * 180.0) / ((A / sqrtMagic) * Math.cos(radLat) * PI);
  return {
    lng: Number((lng + dLng).toFixed(6)),
    lat: Number((lat + dLat).toFixed(6))
  };
}

function requestGeoOnce(options) {
  return new Promise((resolve, reject) => {
    navigator.geolocation.getCurrentPosition(resolve, reject, options);
  });
}

/**
 * 调用手机/浏览器原生定位（两段式：先高精度 GPS，室内搜不到星自动降级 Wi-Fi/基站混合定位）
 */
export async function getBrowserGpsLocation(timeoutMs = 7000) {
  if (!navigator.geolocation) {
    throw new Error('当前浏览器不支持定位，请改用下方手动地址');
  }

  let pos = null;
  let lastErr = null;

  // 第一段：尝试高精度定位（室外/已有缓存时最准）
  try {
    pos = await requestGeoOnce({
      enableHighAccuracy: true,
      timeout: timeoutMs,
      maximumAge: 120000
    });
  } catch (err) {
    lastErr = err;
    // 明确被用户拒绝权限时不再重试；室内无信号(2)或超时(3)则自动降级基站/Wi-Fi定位
    if (err?.code !== 1) {
      try {
        pos = await requestGeoOnce({
          enableHighAccuracy: false,
          timeout: Math.max(timeoutMs, 8000),
          maximumAge: 300000
        });
      } catch (err2) {
        lastErr = err2;
      }
    }
  }

  if (pos && pos.coords) {
    const gcj = wgs84ToGcj02(pos.coords.longitude, pos.coords.latitude);
    return {
      ...gcj,
      accuracy: Math.round(pos.coords.accuracy || 0),
      label: '当前定位'
    };
  }

  const msgMap = {
    1: '定位权限未开启：请在手机「设置→应用管理→浏览器→权限」允许位置信息，或填下方手动地址',
    2: '室内暂未获取到定位信号：请确认手机定位已开启并允许浏览器定位，或直接填下方手动城市/商圈',
    3: '定位超时：室内信号较弱，可重试或直接填下方手动城市/商圈'
  };
  throw new Error(msgMap[lastErr?.code] || '定位失败，请改用下方手动城市/商圈');
}

async function fetchAmapJson(endpoint, params) {
  const qs = new URLSearchParams(params);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch(`${AMAP_BASE}/${endpoint}?${qs.toString()}`, {
      signal: controller.signal
    });
    if (!res.ok) throw new Error(`高德接口 HTTP ${res.status}`);
    const data = await res.json();
    if (data.status !== '1') {
      throw new Error(data.info || `高德接口错误(${data.infocode || 'unknown'})`);
    }
    return data;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 逆地理编码：把经纬度转成友好地名（例如：西湖区·文三路附近）
 */
export async function reverseGeocode(apiKey, lng, lat) {
  try {
    const data = await fetchAmapJson('geocode/regeo', {
      key: apiKey,
      location: `${lng},${lat}`,
      extensions: 'base'
    });
    const comp = data.regeocode?.addressComponent;
    const district = typeof comp?.district === 'string' ? comp.district : '';
    const township = typeof comp?.township === 'string' ? comp.township : '';
    const formatted = data.regeocode?.formatted_address || '';
    if (district || township) return `${district}${township ? '·' + township : ''}`;
    return formatted.slice(0, 18) || '当前位置';
  } catch {
    return '当前 GPS 位置';
  }
}

/**
 * 手动地址/城市转经纬度
 */
export async function geocodeManualAddress(apiKey, city, address) {
  const query = [city, address].filter(Boolean).join(' ').trim();
  if (!query) throw new Error('请输入城市或商圈地址');
  const params = { key: apiKey, address: query };
  if (city) params.city = city;
  const data = await fetchAmapJson('geocode/geo', params);
  const first = data.geocodes?.[0];
  if (!first || !first.location) {
    throw new Error(`高德未能解析地址「${query}」`);
  }
  const [lngStr, latStr] = first.location.split(',');
  return {
    lng: Number(lngStr),
    lat: Number(latStr),
    label: first.formatted_address || query
  };
}

/**
 * 检索周边真实餐饮商户（仅拉取正餐/外餐/快餐：050100中餐厅|050200外国餐厅|050300快餐厅，排除咖啡/奶茶/甜品/茶馆）
 */
export async function searchNearbyRestaurants({ apiKey, lng, lat, radius = 1000, keyword = '' }) {
  const allPois = [];
  const pagesToFetch = [1, 2]; // 最多拉取 50 家，保证黑名单过滤后仍有丰富候选

  for (const page of pagesToFetch) {
    const params = {
      key: apiKey,
      location: `${lng},${lat}`,
      types: '050100|050200|050300',
      radius: String(radius),
      sortrule: 'weight',
      offset: '25',
      page: String(page),
      extensions: 'all'
    };
    if (keyword) params.keywords = keyword;

    const data = await fetchAmapJson('place/around', params);
    const pois = Array.isArray(data.pois) ? data.pois : [];
    allPois.push(...pois);
    if (pois.length < 25) break;
  }

  return normalizeAmapPois(allPois);
}

// 二次兜底排除误挂在“快餐厅”里的纯咖啡、奶茶、饮品、蛋糕烘焙店
const NON_MEAL_RE = /咖啡|coffee|瑞幸|星巴克|库迪|manner|幸运咖|奶茶|茶饮|茶百道|蜜雪冰城|霸王茶姬|古茗|喜茶|奈雪|沪上阿姨|一点点|书亦|益禾堂|甜品|冷饮|冰淇淋|蛋糕|烘焙|面包房|茶楼|茶馆|茶艺|酒吧|酒馆|清吧|零食很忙|赵一鸣|好想来/i;

function normalizeAmapPois(pois) {
  const seen = new Set();
  const list = [];

  for (const poi of pois) {
    if (!poi || !poi.name) continue;
    const id = String(poi.id || poi.name);
    if (seen.has(id)) continue;
    seen.add(id);

    const rawType = String(poi.type || '');
    if (NON_MEAL_RE.test(poi.name) || /咖啡厅|冷饮店|甜品店|糕饼店|茶艺馆|酒吧/i.test(rawType)) {
      continue;
    }
    // 高德分类常见格式 "餐饮服务;中餐厅;粤菜" -> 提取后两段展示更清爽
    const typeParts = rawType.split(';').filter(Boolean);
    const cleanCategory =
      typeParts.length >= 2 ? typeParts.slice(1).join(' · ') : rawType || '周边餐饮';

    const rawCost = poi.biz_ext?.cost;
    const cost =
      typeof rawCost === 'string' || typeof rawCost === 'number'
        ? Math.round(Number(rawCost) || 0)
        : 0;

    const rawRating = poi.biz_ext?.rating;
    const rating =
      typeof rawRating === 'string' || typeof rawRating === 'number'
        ? String(rawRating).trim()
        : '';

    const rawTag = typeof poi.tag === 'string' ? poi.tag : '';
    const tags = rawTag
      .split(/[,，;；\s]+/)
      .map((t) => t.trim())
      .filter(Boolean)
      .slice(0, 8);

    let lng = null;
    let lat = null;
    if (typeof poi.location === 'string' && poi.location.includes(',')) {
      const [lo, la] = poi.location.split(',');
      lng = Number(lo);
      lat = Number(la);
    }

    const distance = Number(poi.distance);

    list.push({
      id: `amap-${id}`,
      name: String(poi.name).trim(),
      category: cleanCategory,
      cost,
      rating,
      distance: Number.isFinite(distance) && distance >= 0 ? Math.round(distance) : null,
      address: typeof poi.address === 'string' ? poi.address : '',
      tel: typeof poi.tel === 'string' ? poi.tel : '',
      tags,
      signature: rawTag,
      lng,
      lat,
      source: 'amap'
    });
  }

  return list;
}

/**
 * 构建高德地图一键导航链接（手机端优先唤起高德 App，桌面/无 App 自动开高德网页版）
 */
export function buildAmapNavUrl(shop) {
  const name = encodeURIComponent(shop.name || '目的地');
  if (Number.isFinite(shop.lng) && Number.isFinite(shop.lat)) {
    return `https://uri.amap.com/marker?position=${shop.lng},${shop.lat}&name=${name}&src=picky-eater-pwa&coordinate=gaode&callnative=1`;
  }
  return `https://uri.amap.com/search?keyword=${name}&src=picky-eater-pwa&callnative=1`;
}

/**
 * 构建主流平台（美团 / 大众点评 / 抖音）App Scheme 与可靠网页降级链接
 */
export function buildPlatformLinks(shopName) {
  const q = encodeURIComponent(shopName || '');
  return {
    meituan: {
      name: '美团',
      scheme: `imeituan://www.meituan.com/search?q=${q}`,
      webUrl: `https://i.meituan.com/s/?w=${q}`
    },
    dianping: {
      name: '大众点评',
      scheme: `dianping://searchshoplist?keyword=${q}`,
      webUrl: `https://m.dianping.com/search/keyword/0/0_${q}`
    },
    douyin: {
      name: '抖音团购',
      scheme: `snssdk1128://search?keyword=${q}`,
      webUrl: `https://www.douyin.com/search/${q}`
    }
  };
}
