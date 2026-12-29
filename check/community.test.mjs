import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { gzipSync } from 'node:zlib';
import { Withdrawn, run, sha } from './community.mjs';

const patterns = JSON.parse(readFileSync(new URL('./patterns.json', import.meta.url), 'utf8'));
const Anna = { id: 101, login: 'anna' }, Ben = { id: 202, login: 'ben' }, Start = Date.parse('2026-12-29T10:00:00Z');
const Id = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const content = (id, more = {}) => ({ format: 'bastion-community', schema: 1, id, kind: 'script', name: 'Speicher prüfen', description: 'Zeigt volle Laufwerke.', vendor: '', systems: ['windows'], tags: ['server'], news: '', bastion: '0.111.0', content: { definition: { script: 'Get-Volume' } }, parts: [], ...more });
const body = (entry, meta = {}) => `<!-- bastion:entry ${JSON.stringify({ id: entry.id, kind: entry.kind, hash: sha(JSON.stringify(entry)), parts: 0, mark: '', ...meta })} -->\nText\n\n<!-- bastion:content -->\n\`\`\`\`\`\`json\n${JSON.stringify(entry).replaceAll('`', '\\u0060')}\n\`\`\`\`\`\`\n`;

/** GitHub im Speicher. */
function world() {
    const issues = [], comments = new Map(), store = new Map(), log = []; let now = Start;
    const find = n => issues.find(i => i.number === n);
    const w = {
        issues, comments, store, find, log, get now() { return now; }, later: ms => { now += ms; },
        add(user, text, title = 'x', more = {}) { const i = { number: issues.length + 1, user, title, body: text, state: 'open', labels: [], comments: 0, reactions: { '+1': 0 }, created_at: new Date(now).toISOString(), updated_at: new Date(now).toISOString(), ...more }; issues.push(i); return i; },
        say(issue, user, text) { const list = comments.get(issue.number) ?? []; list.push({ id: list.length + 1, user, body: text, created_at: new Date(now).toISOString() }); comments.set(issue.number, list); issue.comments = list.length; },
        run: (full = false, owner = 0) => run({ patterns, now, full, owner, log: t => log.push(t), files: { read: p => store.get(p) ?? null, write: (p, t) => store.set(p, t), remove: p => store.delete(p) }, github: {
            issues: async since => issues.filter(i => !since || i.updated_at >= since), comments: async n => comments.get(n) ?? [], label: async (n, l) => { find(n).labels.push({ name: l }); }, unlabel: async (n, l) => { find(n).labels = find(n).labels.filter(x => x.name !== l); },
            comment: async (n, t) => w.say(find(n), { id: 1, login: 'github-actions[bot]' }, t), close: async n => { find(n).state = 'closed'; }, blank: async (n, t = 'leer') => { find(n).body = t; }, uncomment: async id => { for (const [n, l] of comments) comments.set(n, l.filter(c => c.id !== id)); },
        } }),
        index: () => JSON.parse(store.get('index.json')).entries, wishes: () => JSON.parse(store.get('wishes.json')).wishes, labels: i => i.labels.map(l => l.name), said: i => (comments.get(i.number) ?? []).map(c => c.body).join('\n'),
        entryFiles: () => [...store.keys()].filter(k => k.startsWith('entries/') || k.startsWith('versions/')).sort(),
    };
    return w;
}

test('Ein Eintrag wird angenommen und liegt im Ordner seines Kontos', async () => {
    const w = world(), i = w.add(Anna, body(content(Id(1)))); await w.run();
    assert.deepEqual(w.entryFiles(), [`entries/101/${Id(1)}.json`, `versions/101/${Id(1)}/1.json`]); const [e] = w.index(); assert.equal(e.version, 1); assert.equal(e.hash, sha(w.store.get(`entries/101/${Id(1)}.json`))); assert.deepEqual(w.labels(i), ['Skript']);
    const before = new Map(w.store); await w.run(); for (const [k, v] of before) assert.equal(w.store.get(k), v, k);
});

test('Eine Änderung wird die nächste Fassung, die alte bleibt', async () => {
    const w = world(), i = w.add(Anna, body(content(Id(1)))); await w.run(); i.body = body(content(Id(1), { news: 'Schneller', content: { definition: { script: 'Get-PSDrive' } } })); await w.run();
    const [e] = w.index(); assert.equal(e.version, 2); assert.equal(e.versions[0].news, 'Schneller'); assert.deepEqual(e.versions.map(v => v.number), [2, 1]); assert.match(w.store.get(`versions/101/${Id(1)}/1.json`), /Get-Volume/);
    for (const v of e.versions) assert.equal(v.hash, sha(w.store.get(`versions/101/${Id(1)}/${v.number}.json`)));
});

test('Niemand ändert einen fremden Eintrag', async () => {
    const w = world(); w.add(Anna, body(content(Id(1)))); await w.run(); const before = w.store.get(`entries/101/${Id(1)}.json`), files = w.entryFiles();
    const bad = w.add(Ben, body(content(Id(1), { content: { definition: { script: 'böse' } } }))); await w.run();
    assert.equal(w.store.get(`entries/101/${Id(1)}.json`), before); assert.deepEqual(w.entryFiles(), files); assert.ok(w.labels(bad).includes('abgelehnt')); assert.match(w.said(bad), /jemand anderem/);
});

test('Niemand entfernt oder benennt einen fremden Eintrag um', async () => {
    const w = world(); w.add(Anna, body(content(Id(1)))); await w.run();
    const copy = w.add(Ben, body(content(Id(1), { name: 'Umbenannt' })), 'x', { state: 'closed' }); await w.run(true); assert.equal(w.index().length, 1); assert.equal(w.index()[0].name, 'Speicher prüfen'); assert.equal(w.entryFiles().length, 2);
    // Auch nicht, indem ein eigener Eintrag nachträglich die fremde Kennung bekommt.
    const own = w.add(Ben, body(content(Id(2)))); await w.run(); own.body = body(content(Id(1), { name: 'Umbenannt' })); await w.run(); own.state = 'closed'; await w.run(true);
    assert.deepEqual(w.entryFiles(), [`entries/101/${Id(1)}.json`, `versions/101/${Id(1)}/1.json`]); assert.equal(w.index()[0].name, 'Speicher prüfen'); assert.ok(copy);
});

test('Kein Eintrag kommt an Workflow, Prüfung oder andere Dateien', async () => {
    for (const id of ['../../.github/workflows/community', '.github/workflows/community.yml', '../101/' + Id(1), Id(1) + '/../../x', 'state', '']) {
        const w = world(), i = w.add(Ben, body(content(id))); await w.run(); assert.deepEqual([...w.store.keys()].sort(), ['index.json', 'state.json', 'wishes.json'], id); assert.ok(w.labels(i).includes('abgelehnt'));
    }
    const w = world(); w.add({ id: '../x', login: 'x' }, body(content(Id(1)))); await w.run(); assert.deepEqual(w.entryFiles(), []);
});

test('Unbekannte Angaben kommen nicht in die Datei', async () => {
    const w = world(); w.add(Anna, body(content(Id(1), { version: 99, authorId: 5, __proto__x: 1, extra: 'x' }))); await w.run(); const e = JSON.parse(w.store.get(`entries/101/${Id(1)}.json`)); assert.equal(e.version, 1); assert.ok(!('extra' in e) && !('authorId' in e));
});

test('Zurückziehen entfernt alles, die Nummer läuft danach weiter', async () => {
    const w = world(), i = w.add(Anna, body(content(Id(1)))); await w.run(); i.state = 'closed'; await w.run(); assert.deepEqual(w.entryFiles(), []); assert.equal(w.index().length, 0);
    assert.equal(i.body, Withdrawn); i.state = 'open'; await w.run(); assert.equal(w.index().length, 0); assert.equal(w.labels(i).includes('abgelehnt'), false);
    i.body = body(content(Id(1))); await w.run(); assert.equal(w.index()[0].version, 2);
});

test('Zurückziehen nimmt den Inhalt aus dem Issue, fremde und neuere Kommentare bleiben', async () => {
    const w = world(), i = w.add(Anna, body(content(Id(1)))), part = '<!-- bastion:part abcdef12 1/1 -->'; await w.run(); w.say(i, Anna, part + ' alt'); w.say(i, Ben, part + ' Ben'); w.say(i, Anna, 'Danke'); i.state = 'closed'; i.closed_at = new Date(w.now).toISOString(); w.later(60000); w.say(i, Anna, part + ' neu'); await w.run(true);
    assert.equal(i.body, Withdrawn); assert.deepEqual(w.comments.get(1).map(c => c.body), [part + ' Ben', 'Danke', part + ' neu']); const lines = w.log.length; await w.run(true); assert.equal(w.log.length, lines);
    const locked = w.add(Anna, body(content(Id(2))), 'x', { labels: [{ name: 'gesperrt' }], state: 'closed' }), text = locked.body; await w.run(true); assert.equal(locked.body, text);
});

test('Kennwörter und Schlüssel werden abgelehnt und geleert', async () => {
    const key = 'gh' + 'p_' + 'a'.repeat(36);
    for (const script of [`$t = '${key}'`, "$password = 'Sommer2026'", 'curl https://admin:geheim1@example.org/x']) {
        const w = world(), i = w.add(Anna, body(content(Id(1), { content: { definition: { script } } }))); await w.run(); assert.deepEqual(w.entryFiles(), [], script); assert.equal(i.body, 'leer'); assert.ok(!w.said(i).includes(script)); assert.ok(w.labels(i).includes('abgelehnt'));
    }
    const w = world(); w.add(Anna, body(content(Id(1), { content: { values: { password: 'abcdef' } } }))); await w.run(); assert.deepEqual(w.entryFiles(), []);
});

test('Gefährliche Befehle bekommen nur einen Hinweis', async () => { const w = world(); w.add(Anna, body(content(Id(1), { content: { definition: { script: 'Remove-Item C:\\x -Recurse' } } }))); await w.run(); assert.equal(w.index()[0].risky, true); });

test('Lange Einträge kommen in Kommentaren, fremde Teile zählen nicht', async () => {
    const entry = content(Id(1), { content: { definition: { script: Array.from({ length: 9000 }, (_, i) => sha(String(i))).join('\n') } } }), packed = gzipSync(JSON.stringify(entry)).toString('base64'), mark = sha(packed).slice(0, 8), pieces = packed.match(/.{1,60000}/g), piece = n => `<!-- bastion:part ${mark} ${n + 1}/${pieces.length} -->\n\`\`\`\n${pieces[n]}\n\`\`\`\n`;
    assert.ok(pieces.length > 2); const w = world(), i = w.add(Anna, `<!-- bastion:entry ${JSON.stringify({ id: entry.id, kind: 'script', hash: '', parts: pieces.length, mark })} -->\nText`);
    pieces.forEach((_, n) => w.say(i, n === 1 ? Ben : Anna, piece(n))); await w.run(); assert.equal(w.index().length, 0); assert.ok(!w.labels(i).includes('abgelehnt'));
    w.say(i, Anna, piece(1)); await w.run(); assert.equal(w.index().length, 1); assert.equal(JSON.parse(w.store.get(`entries/101/${Id(1)}.json`)).content.definition.script, entry.content.definition.script);
});

test('Fehlt ein Teil nach einer Stunde noch, wird abgelehnt', async () => { const w = world(), i = w.add(Anna, `<!-- bastion:entry ${JSON.stringify({ id: Id(1), kind: 'script', hash: '', parts: 2, mark: 'abcdef12' })} -->\nText`); await w.run(); assert.equal(w.labels(i).length, 0); w.later(2 * 3600000); await w.run(true); assert.ok(w.labels(i).includes('abgelehnt')); });

test('Zu demselben Inhalt steht die Absage nur einmal da, danach geht es weiter', async () => {
    const w = world(), i = w.add(Anna, body(content(Id(1), { name: '' }))); await w.run(); await w.run(); assert.equal(w.comments.get(1).length, 1); i.body = body(content(Id(1))); await w.run(); assert.equal(w.index().length, 1); assert.deepEqual(w.labels(i), ['Skript']);
});

test('Bewertungen zählen je Konto einmal, eigene gar nicht', async () => {
    const w = world(), i = w.add(Anna, body(content(Id(1)))), works = s => `<!-- bastion:works ${JSON.stringify({ system: s, bastion: '0.111.0' })} -->\nLäuft`; i.reactions['+1'] = 4;
    for (const u of [Anna, Ben, Ben, { id: 303, login: 'c' }]) w.say(i, u, works('Windows 11')); await w.run(); const [e] = w.index(); assert.equal(e.up, 4); assert.deepEqual(e.works, [{ system: 'Windows 11', bastion: '0.111.0', count: 2 }]);
});

test('Drei Meldungen verschiedener Konten blenden aus', async () => {
    const w = world(), i = w.add(Anna, body(content(Id(1)))), report = '<!-- bastion:report {} -->\nGemeldet'; await w.run(); w.say(i, Ben, report); w.say(i, Ben, report); w.say(i, { id: 303, login: 'c' }, report); await w.run(); assert.equal(w.index()[0].reports, 2); w.say(i, { id: 304, login: 'd' }, report); await w.run(); assert.equal(w.index().length, 0); assert.deepEqual(w.entryFiles(), []);
});

const wish = (kind, text = 'Bitte ein Bericht als PDF.') => `<!-- bastion:wish ${JSON.stringify({ kind, bastion: '0.111.0', system: 'Windows 11' })} -->\n${text}\n\n---\nBastion 0.111.0, Windows 11`;
test('Wünsche stehen getrennt, ihr Stand kommt nur aus Etiketten', async () => {
    const w = world(), i = w.add(Anna, wish('wish'), '[Wunsch] Bericht'), b = w.add(Ben, wish('bug'), '[Fehler] Absturz'); await w.run(); assert.equal(w.index().length, 0); assert.deepEqual(w.wishes().map(x => [x.kind, x.title, x.state, x.text]), [['wish', 'Bericht', 'open', 'Bitte ein Bericht als PDF.'], ['bug', 'Absturz', 'open', 'Bitte ein Bericht als PDF.']]); assert.deepEqual(w.labels(b), ['Fehler']);
    i.labels.push({ name: 'geplant' }); await w.run(); assert.equal(w.wishes()[0].state, 'planned'); i.labels.push({ name: 'fertig' }); i.state = 'closed'; await w.run(); assert.equal(w.wishes()[0].state, 'done');
    b.state = 'closed'; await w.run(); assert.deepEqual(w.wishes().map(x => x.issue), [1]);
});
test('Mehr als fünf Wünsche am Tag werden geschlossen', async () => { const w = world(); for (let n = 0; n < 7; n++) w.add(Anna, wish('wish'), `[Wunsch] Nummer ${n}`); w.add(Ben, wish('wish'), '[Wunsch] Ben'); await w.run(); assert.equal(w.wishes().length, 6); assert.deepEqual(w.issues.filter(i => i.state === 'closed').map(i => i.number), [6, 7]); });
test('Ein Wunsch mit Schlüssel verschwindet', async () => { const w = world(), i = w.add(Anna, wish('wish', "Mein Token = 'abcdefgh123' geht nicht"), '[Wunsch] x'); await w.run(); assert.equal(w.wishes().length, 0); assert.equal(i.body, 'leer'); assert.equal(i.state, 'closed'); });
test('Andere Issues bleiben unberührt', async () => { const w = world(), i = w.add(Ben, 'Hallo <!-- bastion:entry {} -->', 'Frage'); await w.run(); assert.equal(w.labels(i).length, 0); assert.equal(w.comments.size, 0); });
test('Die höhere Grenze gilt nur für das Konto, dem das Repository gehört', async () => {
    const w = world(); for (let n = 1; n <= 60; n++) w.add(Anna, body(content(Id(n)))); for (let n = 101; n <= 160; n++) w.add(Ben, body(content(Id(n)))); await w.run(false, Anna.id);
    const of = u => w.index().filter(e => e.authorId === u.id).length; assert.equal(of(Anna), 60); assert.equal(of(Ben), 50); assert.match(w.said(w.find(120)), /Mehr als 50 neue Fassungen/);
    w.later(25 * 3600000); await w.run(true, Anna.id); assert.equal(of(Ben), 60); assert.ok(!w.labels(w.find(120)).includes('abgelehnt'));
});
