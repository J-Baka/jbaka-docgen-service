// Installs (or replaces) the portfolio demo template on a running API.
//   API_URL=https://jbaka-docgen-api.fly.dev API_KEY=... node scripts/setup-demo.js
// No mappings: the site sends token JSON that already matches the template.
import { buildPortfolioTemplate } from './portfolio-template.js';

const API = process.env.API_URL ?? 'http://localhost:8080';
const NAME = process.env.DEMO_TEMPLATE_NAME ?? 'portfolio-enrollment-summary';
const headers = process.env.API_KEY ? { 'x-api-key': process.env.API_KEY } : {};

const list = await fetch(`${API}/templates`, { headers });
if (!list.ok) throw new Error(`GET /templates -> ${list.status} ${await list.text()}`);
const existing = (await list.json()).find((t) => t.name === NAME);
if (existing) {
  const res = await fetch(`${API}/templates/${existing.id}`, { method: 'DELETE', headers });
  if (!res.ok) throw new Error(`DELETE -> ${res.status}`);
  console.log(`removed old ${NAME} (${existing.id})`);
}

const form = new FormData();
form.append('name', NAME);
form.append('file', new Blob([buildPortfolioTemplate()]), `${NAME}.docx`);
const res = await fetch(`${API}/templates`, { method: 'POST', headers, body: form });
if (!res.ok) throw new Error(`POST /templates -> ${res.status} ${await res.text()}`);
const t = await res.json();
console.log(`installed ${NAME} (${t.id}) with ${t.tokens.length} tokens: ${t.tokens.map((x) => x.name).join(', ')}`);
