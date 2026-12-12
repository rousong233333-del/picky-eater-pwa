// 可选插件：DeepSeek 挑食军师（默认关闭，仅直连官方 API，超时/报错自动静默回退本地）

import { BUDGET_OPTIONS, MOOD_OPTIONS } from './data.js';

/**
 * 请求 DeepSeek 从已硬过滤的 Top 候选中拍板 1 家，并给出隐形雷点单暗号与专属毒舌锐评
 * @returns {Promise<{ ok: boolean, picked?: object, orderTip?: string, roast?: string, error?: string }>}
 */
export async function askDeepSeekAdvisor({ candidates, config, mood, budget }) {
  const ds = config?.deepseek;
  if (!ds?.enabled || !ds?.apiKey) {
    return { ok: false, error: '未开启或未填写 DeepSeek Key' };
  }
  if (!Array.isArray(candidates) || candidates.length === 0) {
    return { ok: false, error: '候选列表为空' };
  }

  // 控制发送体积：按权重排序取前 12 家
  const topList = [...candidates]
    .sort((a, b) => (b._weight || 0) - (a._weight || 0))
    .slice(0, 12);

  const moodLabel = MOOD_OPTIONS.find((m) => m.id === mood)?.label || mood;
  let budgetLabel = BUDGET_OPTIONS.find((b) => b.id === budget)?.label || budget;
  if (budget === 'custom') {
    const cMin = String(config?.uiState?.customBudgetMin ?? '').trim() || '0';
    const cMax = String(config?.uiState?.customBudgetMax ?? '').trim() || '不限';
    budgetLabel = `自定义预算 ${cMin}~${cMax} 元`;
  }

  const compactCandidates = topList.map((c) => ({
    id: c.id,
    name: c.name,
    category: c.category,
    cost: c.cost ? `约¥${c.cost}` : '未知',
    distance: Number.isFinite(c.distance) ? `${c.distance}m` : '离线推荐',
    tags: (c.tags || []).slice(0, 6),
    inWhitelist: (c._hitWhitelist || []).length > 0
  }));

  const systemPrompt = [
    '你是“挑食军师”，一位幽默接地气、说话像认识多年的损友的餐饮决策助手。',
    '你会收到一份已经过初步过滤的候选餐厅/菜品列表，以及用户的严格忌口黑名单、白名单、当前状态和预算。',
    '请完成三件事并严格只返回合法 JSON 对象（不要 Markdown 代码块）：',
    '1. pickedId：必须从给定候选列表的 id 中精准挑选 1 个最稳妥、最贴合心情和预算的 id（严禁编造不在列表里的店）。',
    '2. orderTip：针对这家店/菜品，重点排查店名看不出来的“隐形雷”（例如黄焖鸡里的香菇/青椒、牛肉面里的带筋牛腩、盖饭里的溏心蛋/肥肉、粤菜粥里的内脏等），给出 1 句可直接照抄的「点单防踩雷暗号」（35~75字）。',
    '3. roast：结合用户当前状态和预算，写 1 句幽默不油腻的毒舌损友锐评（25~55字）。',
    '输出 JSON 结构固定为：{"pickedId":"...","orderTip":"...","roast":"..."}'
  ].join('\n');

  const userPayload = {
    当前状态: moodLabel,
    本顿预算: budgetLabel,
    绝对不吃黑名单: config.blacklist || [],
    安全白名单真爱池: config.whitelist || [],
    过滤模式: config.strictMode ? '严苛模式' : '温和模式',
    候选列表: compactCandidates
  };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);

  try {
    const endpoint = ds.baseUrl || 'https://api.deepseek.com/chat/completions';
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${ds.apiKey}`
      },
      body: JSON.stringify({
        model: ds.model || 'deepseek-chat',
        temperature: 0.7,
        max_tokens: 320,
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: JSON.stringify(userPayload) }
        ]
      }),
      signal: controller.signal
    });

    if (!res.ok) {
      let errMsg = `HTTP ${res.status}`;
      if (res.status === 401) errMsg = 'DeepSeek Key 无效';
      else if (res.status === 402) errMsg = 'DeepSeek 余额不足';
      else if (res.status === 429) errMsg = '请求过于频繁';
      return { ok: false, error: errMsg };
    }

    const data = await res.json();
    const rawContent = data?.choices?.[0]?.message?.content;
    if (!rawContent) {
      return { ok: false, error: 'AI 未返回内容' };
    }

    const cleaned = String(rawContent)
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/\s*```$/i, '')
      .trim();
    const parsed = JSON.parse(cleaned);

    const picked =
      topList.find((c) => c.id === parsed.pickedId) ||
      topList.find((c) => parsed.pickedName && c.name.includes(parsed.pickedName)) ||
      null;

    if (!picked) {
      return { ok: false, error: 'AI 返回的店铺 ID 不在候选中，已回退本地抽签' };
    }

    return {
      ok: true,
      picked,
      orderTip: typeof parsed.orderTip === 'string' && parsed.orderTip.trim() ? parsed.orderTip.trim() : '',
      roast: typeof parsed.roast === 'string' && parsed.roast.trim() ? parsed.roast.trim() : ''
    };
  } catch (err) {
    const msg = err?.name === 'AbortError' ? 'DeepSeek 响应超时（12s）' : err?.message || '网络异常';
    return { ok: false, error: msg };
  } finally {
    clearTimeout(timer);
  }
}
