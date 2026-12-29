// Nachgebautes GitHub für die Tests. Die Einträge prüft die echte Prüfung aus check/.
import { createServer } from 'node:http';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { run } from '../../check/community.mjs';

const patterns = readFileSync(new URL('../../check/patterns.json', import.meta.url), 'utf8');
const assertDelete = q => { if (!/^mutation\(\$id:ID!\)\{deleteIssue\(/.test(q)) throw new Error('Unerwartete Abfrage: ' + q); };
/** source = Ordner, der als fremdes Repo „fremd/Skripte“ erscheint. */
export async function fakeGitHub({ source, license = 'CC0-1.0', user = { id: 101, login: 'anna' }, owner = 101 } = {}) {
    const issues = [], comments = new Map(), store = new Map(), writes = []; let polls = 0, next = 1, last = 0; const w = { issues, comments, store, writes, slow: 0, refuse: 0, admin: true, user };
    const now = () => new Date().toISOString(), issue = n => issues.find(i => i.number === n);
    const say = (n, who, body) => { const c = { id: next++, user: who, body, created_at: now() }; comments.set(n, [...comments.get(n) ?? [], c]); issue(n).comments = comments.get(n).length; return c; };
    w.check = (full = false) => run({ patterns: JSON.parse(patterns), full, owner, log: () => { }, files: { read: p => store.get(p) ?? null, write: (p, t) => store.set(p, t), remove: p => store.delete(p) }, github: {
        issues: async () => structuredClone(issues), comments: async n => comments.get(n) ?? [], label: async (n, l) => { issue(n).labels.push({ name: l }); }, unlabel: async (n, l) => { issue(n).labels = issue(n).labels.filter(x => x.name !== l); }, comment: async (n, t) => say(n, { id: 1, login: 'github-actions[bot]' }, t), close: async n => { issue(n).state = 'closed'; }, blank: async (n, t = 'leer') => { issue(n).body = t; }, uncomment: async id => { for (const [n, l] of comments) comments.set(n, l.filter(c => c.id !== id)); } } });
    await w.check(); w.index = () => JSON.parse(store.get('index.json')).entries; w.entry = e => JSON.parse(store.get(`entries/${e.key}.json`));
    const files = () => readdirSync(source, { recursive: true, withFileTypes: true }).filter(f => f.isFile()).map(f => `${f.parentPath}/${f.name}`.slice(source.length + 1).replaceAll('\\', '/'));
    const server = createServer(async (q, a) => {
        const url = new URL(q.url, 'http://x'), path = decodeURIComponent(url.pathname); let text = ''; for await (const c of q) text += c; const token = q.headers.authorization === 'Bearer gut';
        const json = (v, code = 200, more = {}) => { a.writeHead(code, { 'Content-Type': 'application/json', ...more }); a.end(JSON.stringify(v)); }, raw = v => { a.writeHead(200, { 'Content-Type': 'text/plain' }); a.end(v); }, none = () => json({ message: 'Not Found' }, 404);
        if (path === '/login/device/code') return json({ device_code: 'd', user_code: 'ABCD-1234', verification_uri: 'https://github.com/login/device', interval: 5, expires_in: 900 });
        if (path === '/login/oauth/access_token') return json(polls++ < 1 ? { error: 'authorization_pending' } : { access_token: 'gut', refresh_token: 'r', expires_in: 28800 });
        if (path === '/user') return token ? json(user) : json({ message: 'Bad credentials' }, 401);
        if (path === '/repos/fremd/Skripte') return json({ full_name: 'fremd/Skripte', private: false, default_branch: 'main', owner: { id: 7, login: 'fremd' }, license: license && { spdx_id: license, name: license } });
        let m = /^\/repos\/fremd\/Skripte\/git\/trees\/(.+)$/.exec(path); if (m) return m[1] !== 'main' ? none() : json({ sha: '1'.repeat(40), truncated: false, tree: files().map(f => ({ type: 'blob', path: f, sha: '2'.repeat(40), size: 100 })) });
        m = /^\/repos\/fremd\/Skripte\/contents\/(.+)$/.exec(path) ?? /^\/raw\/fremd\/Skripte\/main\/(.+)$/.exec(path); if (m) return existsSync(`${source}/${m[1]}`) && (url.searchParams.get('ref') ?? 'main') === 'main' ? raw(readFileSync(`${source}/${m[1]}`)) : none();
        if (path === '/graphql') {
            const { query, variables } = JSON.parse(text), at = issues.findIndex(i => i.node_id === variables.id); assertDelete(query); if (!token) return json({ message: 'Bad credentials' }, 401);
            if (!w.admin) return json({ data: { deleteIssue: null }, errors: [{ type: 'FORBIDDEN', message: 'Viewer not authorized to delete' }] }); issues.splice(at, 1); return json({ data: { deleteIssue: { repository: { id: 'r' } } } });
        }
        const base = '/repos/DerMilderJoghurt/bastion-community'; if (!path.startsWith(base)) return none(); const rest = path.slice(base.length);
        if (rest === '') return json({ permissions: { admin: token && w.admin } });
        if (rest.startsWith('/contents/')) { const f = rest.slice(10); return f === 'check/patterns.json' ? raw(patterns) : store.has(f) ? raw(store.get(f)) : none(); }
        if (q.method !== 'GET') { if (!token) return json({ message: 'Bad credentials' }, 401); if (w.slow-- > 0) return json({ message: 'You have exceeded a secondary rate limit.' }, 403, { 'Retry-After': '1' }); if (w.refuse-- > 0) return json({ message: 'Validation Failed' }, 422); writes.push([q.method, rest, Date.now()]); if (text.length > 65536 * 4 || (JSON.parse(text || '{}').body ?? '').length > 65536) return json({ message: 'body is too long' }, 422); }
        const body = text ? JSON.parse(text) : {};
        if (rest === '/issues' && q.method === 'POST') { const i = { number: ++last, node_id: `I_${last}`, user, title: body.title, body: body.body, state: 'open', labels: (body.labels ?? []).map(name => ({ name })), comments: 0, reactions: { '+1': 0 }, created_at: now(), updated_at: now() }; issues.push(i); return json(i, 201); }
        if (rest === '/issues') { const l = url.searchParams.get('labels'); const state = url.searchParams.get('state') ?? 'open'; return json(issues.filter(i => (state === 'all' || i.state === state) && (!l || i.labels.some(x => x.name === l)) && i.user.login === url.searchParams.get('creator'))); }
        m = /^\/issues\/(\d+)$/.exec(rest); if (m) { const i = issue(Number(m[1])); if (!i) return json({ message: 'This issue was deleted' }, 410); if (q.method === 'PATCH') Object.assign(i, body, { updated_at: now() }, body.state === 'closed' && { closed_at: now() }); return json(i); }
        m = /^\/issues\/(\d+)\/comments$/.exec(rest); if (m) return q.method === 'POST' ? json(say(Number(m[1]), user, body.body), 201) : json(comments.get(Number(m[1])) ?? []);
        m = /^\/issues\/comments\/(\d+)$/.exec(rest); if (m && q.method === 'DELETE') { for (const [n, l] of comments) comments.set(n, l.filter(c => c.id !== Number(m[1]))); a.writeHead(204); return a.end(); }
        none();
    });
    await new Promise(go => server.listen(0, '127.0.0.1', go)); w.url = `http://127.0.0.1:${server.address().port}`; w.stop = () => { server.closeAllConnections(); server.close(); }; return w;
}
