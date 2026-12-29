// Start im Workflow. Zugriff auf GitHub nur über die Schnittstelle, Dateien nur in diesem Repository.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, resolve, sep } from 'node:path';
import { run } from './community.mjs';

const { GITHUB_TOKEN: token, GITHUB_REPOSITORY: repo, GITHUB_REPOSITORY_OWNER_ID: owner, GITHUB_REPOSITORY_OWNER: ownerName, GITHUB_API_URL: api = 'https://api.github.com', FULL } = process.env, root = resolve(import.meta.dirname, '..');
async function call(method, path, body) {
    for (let attempt = 1; ; attempt++) {
        const r = await fetch(`${api}/repos/${repo}${path}`, { method, headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' }, body: body && JSON.stringify(body) });
        if (r.ok) return r.status === 204 ? null : r.json();
        if (method === 'DELETE' && r.status === 404) return null;
        // Bei vielen Einträgen auf einmal bremst GitHub und nennt die Wartezeit.
        const pause = Number(r.headers.get('retry-after')) || 0, slow = r.status === 429 || r.status === 403 && pause > 0;
        if (attempt >= 4 || r.status < 500 && !slow || pause > 120) throw new Error(`${method} ${path}: ${r.status}`);
        await new Promise(go => setTimeout(go, Math.max(pause * 1000, attempt * 3000)));
    }
}
async function pages(path) { const list = []; for (let page = 1; ; page++) { const part = await call('GET', `${path}${path.includes('?') ? '&' : '?'}per_page=100&page=${page}`); list.push(...part); if (part.length < 100) return list; } }
const github = {
    issues: since => pages(`/issues?state=all&sort=created&direction=asc${since ? `&since=${encodeURIComponent(since)}` : ''}`), comments: n => pages(`/issues/${n}/comments`),
    label: (n, name) => call('POST', `/issues/${n}/labels`, { labels: [name] }), unlabel: (n, name) => call('DELETE', `/issues/${n}/labels/${encodeURIComponent(name)}`),
    comment: (n, body) => call('POST', `/issues/${n}/comments`, { body }), close: n => call('PATCH', `/issues/${n}`, { state: 'closed', state_reason: 'not_planned' }), uncomment: id => call('DELETE', `/issues/comments/${id}`),
    blank: (n, body = 'Der Inhalt wurde entfernt, weil etwas darin nach einem Kennwort oder Schlüssel aussah.') => call('PATCH', `/issues/${n}`, { body }),
};
// Diese Etiketten setzt, wem das Repository gehört. Es muss sie geben, bevor er das zum ersten Mal tut.
if (FULL === 'true') {
    const there = new Set((await pages('/labels')).map(l => l.name));
    for (const [name, color, description] of [['gemeldet', 'd97706', 'Jemand hat diesen Eintrag gemeldet. Ohne das Etikett gilt es als erledigt.'], ['gesperrt', 'b91c1c', 'Ausgeblendet, steht nicht in der Community'], ['empfohlen', '0d9488', 'Steht in Bastion ganz oben'], ['geplant', '2563eb', 'Wunsch oder Fehler: ist vorgesehen'], ['fertig', '15803d', 'Wunsch oder Fehler: ist erledigt']]) if (!there.has(name)) await call('POST', '/labels', { name, color, description });
}
/** Nur Ergebnisse des Laufs, nie der Lauf selbst. */
function place(path) {
    if (!/^(?:(?:index|wishes|state|notice|categories|systems)\.json|entries\/\d+\/[0-9a-f-]{36}\.json|versions\/\d+\/[0-9a-f-]{36}\/\d+\.json)$/.test(path)) throw new Error(`Unerlaubter Pfad: ${path}`);
    const full = resolve(root, path); if (!full.startsWith(root + sep)) throw new Error(`Unerlaubter Pfad: ${path}`); return full;
}
const files = {
    read: path => existsSync(place(path)) ? readFileSync(place(path), 'utf8') : null, remove: path => rmSync(place(path), { force: true }),
    write(path, text) { mkdirSync(dirname(place(path)), { recursive: true }); writeFileSync(place(path), text); },
};
console.log(await run({ github, files, patterns: JSON.parse(readFileSync(resolve(import.meta.dirname, 'patterns.json'), 'utf8')), categories: JSON.parse(readFileSync(resolve(import.meta.dirname, 'categories.json'), 'utf8')).categories, systems: JSON.parse(readFileSync(resolve(import.meta.dirname, 'systems.json'), 'utf8')).systems, full: FULL === 'true', owner: Number(owner) || 0, ownerName }));
