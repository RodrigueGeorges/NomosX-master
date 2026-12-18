import fs from 'fs';
const keys = JSON.parse(fs.readFileSync('/tmp/keys.json', 'utf8'));
const out = {};

try {
  const r = await fetch('https://api.deepseek.com/user/balance', { headers: { Authorization: 'Bearer ' + keys.DEEPSEEK_API_KEY } });
  const j = await r.json();
  out.deepseek = j.balance_infos?.[0] ? `${j.balance_infos[0].total_balance} ${j.balance_infos[0].currency} (available: ${j.is_available})` : JSON.stringify(j).slice(0, 100);
} catch (e) { out.deepseek = 'ERR ' + e.message.slice(0, 60); }

try {
  const r = await fetch('https://api.moonshot.ai/v1/users/me/balance', { headers: { Authorization: 'Bearer ' + keys.MOONSHOT_API_KEY } });
  const j = await r.json();
  out.moonshot = r.status + ' ' + JSON.stringify(j.data ?? j).slice(0, 120);
} catch (e) { out.moonshot = 'ERR ' + e.message.slice(0, 60); }

try {
  const r = await fetch('https://openrouter.ai/api/v1/credits', { headers: { Authorization: 'Bearer ' + keys.OPENROUTER_API_KEY } });
  const j = await r.json();
  out.openrouter = JSON.stringify(j.data ?? j).slice(0, 120);
} catch (e) { out.openrouter = 'ERR ' + e.message.slice(0, 60); }

// z.ai: no public balance endpoint documented — probe with a 1-token call cost instead
try {
  const r = await fetch('https://api.z.ai/api/paas/v4/chat/completions', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + keys.GLM_API_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: 'glm-5.3-flash', messages: [{ role: 'user', content: 'hi' }], max_tokens: 1 }),
  });
  out.zai_probe = r.status === 200 ? 'OK (serving, balance unknown)' : r.status + ' ' + (await r.text()).slice(0, 100);
} catch (e) { out.zai_probe = 'ERR ' + e.message.slice(0, 60); }

for (const [k, v] of Object.entries(out)) console.log(k + ':', v);
