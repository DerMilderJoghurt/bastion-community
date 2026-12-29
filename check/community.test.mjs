import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { gzipSync } from 'node:zlib';
import { Withdrawn, categoryOf, categoryText, run, sha, suggest } from './community.mjs';

const patterns = JSON.parse(readFileSync(new URL('./patterns.json', import.meta.url), 'utf8')), categories = JSON.parse(readFileSync(new URL('./categories.json', import.meta.url), 'utf8')).categories, systems = JSON.parse(readFileSync(new URL('./systems.json', import.meta.url), 'utf8')).systems;
const Anna = { id: 101, login: 'anna' }, Ben = { id: 202, login: 'ben' }, Start = Date.parse('2026-12-29T10:00:00Z');
const Id = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const content = (id, more = {}) => ({ format: 'bastion-community', schema: 1, id, kind: 'script', name: 'Speicher prüfen', description: 'Zeigt volle Laufwerke.', vendor: '', systems: ['windows'], tags: ['server'], news: '', bastion: '0.111.0', content: { definition: { script: 'Get-Volume' } }, parts: [], ...more });
const body = (entry, meta = {}) => `<!-- bastion:entry ${JSON.stringify({ id: entry.id, kind: entry.kind, hash: sha(JSON.stringify(entry)), parts: 0, mark: '', ...meta })} -->\nText\n\n<!-- bastion:content -->\n\`\`\`\`\`\`json\n${JSON.stringify(entry).replaceAll('`', '\\u0060')}\n\`\`\`\`\`\`\n`;

/** GitHub im Speicher. */
function world() {
    const issues = [], comments = new Map(), store = new Map(), log = []; let now = Start, said = 0;
    const find = n => issues.find(i => i.number === n);
    const w = {
        issues, comments, store, find, log, get now() { return now; }, later: ms => { now += ms; },
        add(user, text, title = 'x', more = {}) { const i = { number: issues.length + 1, user, title, body: text, state: 'open', labels: [], comments: 0, reactions: { '+1': 0 }, created_at: new Date(now).toISOString(), updated_at: new Date(now).toISOString(), ...more }; issues.push(i); return i; },
        say(issue, user, text) { const list = comments.get(issue.number) ?? []; list.push({ id: ++said, user, body: text, created_at: new Date(now).toISOString() }); comments.set(issue.number, list); issue.comments = list.length; },
        run: (full = false, owner = 0) => run({ patterns, categories, systems, now, full, owner, ownerName: owner ? 'chef' : '', log: t => log.push(t), files: { read: p => store.get(p) ?? null, write: (p, t) => store.set(p, t), remove: p => store.delete(p) }, github: {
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
        const w = world(), i = w.add(Ben, body(content(id))); await w.run(); assert.deepEqual([...w.store.keys()].sort(), ['categories.json', 'index.json', 'notice.json', 'state.json', 'systems.json', 'wishes.json'], id); assert.ok(w.labels(i).includes('abgelehnt'));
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

const Owner = { id: 900, login: 'chef' }, Report = '<!-- bastion:report {} -->\nGemeldet: kaputt';
test('Eine Meldung gibt Bescheid und blendet nichts aus', async () => {
    const w = world(), i = w.add(Anna, body(content(Id(1)))), go = () => w.run(false, 900), asked = () => (w.said(i).match(/@chef/g) ?? []).length; await go(); w.say(i, Ben, Report); w.say(i, Ben, Report); w.say(i, Anna, Report); await go();
    assert.equal(w.index()[0].reports, 1); assert.ok(w.labels(i).includes('gemeldet')); assert.equal(asked(), 1); for (const id of [303, 304, 305]) w.say(i, { id, login: 'x' + id }, Report); await go(); assert.equal(w.index()[0].reports, 4); assert.equal(asked(), 1); assert.equal(w.entryFiles().length, 2);
    i.labels = i.labels.filter(l => l.name !== 'gemeldet'); await go(); await go(); assert.equal(w.index()[0].reports, 0); assert.ok(!w.labels(i).includes('gemeldet')); assert.equal(asked(), 1);
    w.say(i, { id: 306, login: 'neu' }, Report); await go(); assert.equal(w.index()[0].reports, 1); assert.equal(asked(), 2); const list = w.comments.get(1); w.comments.set(1, list.filter(c => c.user.id !== 306)); await go(); assert.equal(w.index()[0].reports, 0); assert.ok(!w.labels(i).includes('gemeldet'));
});

test('Ausgeblendet ist weg und kommt mit derselben Fassung zurück', async () => {
    const w = world(), i = w.add(Anna, body(content(Id(1)))); await w.run(); i.body = body(content(Id(1), { news: 'zwei', content: { definition: { script: 'Get-Date' } } })); await w.run(); const [before] = w.index(), text = w.store.get(`entries/101/${Id(1)}.json`);
    i.labels.push({ name: 'gesperrt' }); w.later(60000); await w.run(); assert.equal(w.index().length, 0); assert.deepEqual(w.entryFiles(), []); assert.equal(JSON.parse(w.store.get('state.json')).hidden[1].name, 'Speicher prüfen');
    i.labels = i.labels.filter(l => l.name !== 'gesperrt'); await w.run(); const [after] = w.index(); assert.deepEqual([after.version, after.hash, after.changed, after.news], [before.version, before.hash, before.changed, 'zwei']); assert.equal(w.store.get(`entries/101/${Id(1)}.json`), text); assert.deepEqual(JSON.parse(w.store.get('state.json')).hidden, {});
});

test('Angaben ändert nur der Besitzer, Inhalt und Verfasser bleiben, auch bei der nächsten Fassung', async () => {
    const w = world(), i = w.add(Anna, body(content(Id(1)))), over = v => `<!-- bastion:adjust ${JSON.stringify(v)} -->\nAngepasst`, go = () => w.run(false, 900); await go(); w.say(i, Ben, over({ name: 'Böse' })); await go(); assert.equal(w.index()[0].name, 'Speicher prüfen');
    w.say(i, Owner, over({ name: 'Laufwerke prüfen', tags: ['platte'], category: 'Wartung', author: 'x', content: { definition: { script: 'böse' } } })); await go(); let [e] = w.index(), c = JSON.parse(w.store.get(`entries/101/${Id(1)}.json`)); assert.deepEqual([e.name, e.tags, e.version, e.authorId, e.news], ['Laufwerke prüfen', ['platte'], 2, 101, 'Angaben angepasst.']); assert.equal(c.content.definition.script, 'Get-Volume'); assert.ok(e.category); assert.equal(c.content.category, undefined); assert.equal(e.sent, sha(JSON.stringify(content(Id(1)))));
    i.body = body(content(Id(1), { news: 'neu', content: { definition: { script: 'Get-PSDrive' } } })); await go(); [e] = w.index(); assert.deepEqual([e.name, e.version, e.news], ['Laufwerke prüfen', 3, 'neu']); await go(); assert.equal(w.index()[0].version, 3);
    w.comments.set(1, w.comments.get(1).filter(x => x.user.id !== 900)); await go(); assert.equal(w.index()[0].name, 'Speicher prüfen');
});

test('Ein gesperrtes Konto verschwindet mit allem und kommt beim Entsperren zurück', async () => {
    const w = world(); w.add(Anna, body(content(Id(1)))); w.add(Ben, body(content(Id(2)))); w.add(Ben, wish('wish'), '[Wunsch] Ben'); await w.run(false, 900); w.later(3600000); const fake = w.add(Anna, '<!-- bastion:admin {"muted":[202]} -->'); await w.run(false, 900); assert.equal(w.index().length, 2);
    const a = w.add(Owner, '<!-- bastion:admin {"muted":[202,900]} -->', 'Verwaltung', { state: 'closed' }); await w.run(false, 900); assert.deepEqual(w.index().map(e => e.authorId), [101]); assert.equal(w.wishes().length, 0); assert.deepEqual(JSON.parse(w.store.get('state.json')).muted, [202]); assert.equal(w.labels(a).length + w.labels(fake).length, 0);
    w.add(Ben, body(content(Id(3)))); w.later(3600000); await w.run(false, 900); assert.equal(w.index().length, 1); a.body = '<!-- bastion:admin {"muted":[]} -->'; a.updated_at = new Date(w.now).toISOString(); await w.run(false, 900); assert.equal(w.index().length, 3); assert.equal(w.wishes().length, 1); assert.equal(w.index().find(e => e.id === Id(2)).version, 1);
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

test('Neue Wünsche und Fehler geben einmal Bescheid', async () => {
    const w = world(), go = () => w.run(false, 900), i = w.add(Ben, wish('wish'), '[Wunsch] Dunkel'), b = w.add(Anna, wish('bug'), '[Fehler] Hängt'), asked = x => (w.said(x).match(/@chef/g) ?? []).length; await go(); await go();
    assert.deepEqual([asked(i), asked(b)], [1, 1]); assert.match(w.said(i), /Neuer Wunsch/); assert.match(w.said(b), /Neuer Fehler/);
    i.labels.push({ name: 'gesperrt' }); await go(); assert.equal(w.wishes().length, 1); i.labels = i.labels.filter(l => l.name !== 'gesperrt'); await go(); assert.equal(w.wishes().length, 2); assert.equal(asked(i), 1);
});

test('Kategorien: Liste, Vorschlag und was im Verzeichnis steht', async () => {
    const names = categories.flatMap(c => [c.key, c.de, c.en, ...c.aliases].map(n => n.toLowerCase())), fixed = categories.map(c => ({ ...c, name: c.de })); for (const c of categories) { assert.match(c.key, /^[a-z0-9-]+$/); assert.equal(categoryText(c.de), c.de); for (const w of c.words) assert.equal(w, w.toLowerCase().trim()); }
    for (const n of names) assert.equal(categories.filter(c => [c.key, c.de, c.en, ...c.aliases].some(x => x.toLowerCase() === n)).length, 1, n); assert.equal(categories.at(-1).key, 'other');
    const backup = { name: 'Backup prüfen', description: 'Meldet, wenn die letzte Sicherung zu alt ist.', tags: ['veeam'], script: 'Get-WBSummary' };
    assert.equal(suggest(backup, fixed), 'backup'); assert.equal(suggest(backup, fixed, 'services'), 'backup'); assert.equal(suggest(backup, fixed, 'backup'), ''); assert.equal(suggest({ name: 'Shopping Mapping' }, fixed), ''); assert.equal(suggest({ name: 'Dienst neu starten', script: 'Restart-Service x' }, fixed), 'services'); assert.equal(categoryOf(' sicherung ', fixed), 'backup'); assert.equal(categoryOf('Meine Sachen', fixed), null);
    const w = world(), go = () => w.run(false, 900), at = n => { const e = w.index().find(e => e.issue === n); return [e.category, e.suggested]; }, of = (n, category, more = {}) => body(content(Id(n), { name: backup.name, description: backup.description, tags: backup.tags, content: { category, definition: { script: backup.script } }, ...more }));
    const i = w.add(Anna, of(1, 'Dienste')); w.add(Anna, of(2, 'Datensicherung')); w.add(Anna, of(3, '')); w.add(Anna, body(content(Id(4), { kind: 'view', content: { category: 'backup' } }))); await go(); assert.deepEqual([1, 2, 3, 4].map(at), [['services', 'backup'], ['backup', ''], ['', 'backup'], ['', '']]);
    w.say(i, Owner, '<!-- bastion:adjust {"category":"backup"} -->'); await go(); assert.deepEqual(at(1), ['backup', '']); assert.equal(w.index()[0].name, backup.name); i.body = of(1, 'services', { news: 'neu' }); await go(); assert.deepEqual(at(1), ['backup', '']);
    // Einträge aus der Zeit davor bekommen das Feld ohne neue Fassung.
    const old = JSON.parse(w.store.get('index.json')); for (const e of old.entries) { delete e.category; delete e.suggested; } w.store.set('index.json', JSON.stringify(old)); await w.run(true, 900); assert.deepEqual(at(2), ['backup', '']); assert.equal(w.index()[1].version, 1);
});

test('Wer teilt, kann eine Kategorie anlegen, und alle sehen sie', async () => {
    const w = world(), go = (full = false) => w.run(full, 900), of = (n, category) => body(content(Id(n), { content: { category, definition: { script: 'Get-Volume' } } })), all = () => JSON.parse(w.store.get('categories.json')).categories, mine = () => all().filter(c => !categories.some(x => x.key === c.key)).map(c => [c.key, c.name, c.count]), at = n => w.index().find(e => e.issue === n).category;
    await go(); assert.equal(all().length, categories.length); assert.deepEqual(all()[0], { key: 'backup', name: 'Backup', en: 'Backup', aliases: categories[0].aliases, words: categories[0].words, count: 0 });
    const a = w.add(Anna, of(1, 'Größe & Übersicht')); w.add(Ben, of(2, ' größe  &  übersicht ')); w.add(Ben, of(3, 'backup')); await go(); assert.deepEqual(mine(), [['groesse-uebersicht', 'Größe & Übersicht', 2]]); assert.equal(at(2), 'groesse-uebersicht'); assert.equal(all()[0].count, 1);
    // Was kein Name ist, bleibt ohne Kategorie, das Skript kommt trotzdem an.
    for (const bad of ['<b>x</b>', 'x', '12 34', 'a'.repeat(41), 'a\u202Eb', 7, { a: 1 }, 'eins\nzwei`']) { const i = w.add(Anna, of(w.issues.length + 1, bad)); await go(); assert.equal(at(i.number), '', String(bad)); i.state = 'closed'; } await go(); assert.equal(mine().length, 1);
    const c = w.add(Anna, of(20, 'Кофе')); await go(); assert.match(at(c.number), /^k-[0-9a-f]{8}$/); c.state = 'closed'; await go(); assert.equal(mine().length, 1);
    // Umbenennen, zusammenlegen, löschen und selbst anlegen darf nur, wem das Repository gehört.
    const admin = w.add(Owner, '<!-- bastion:admin {"muted":[]} -->'), order = v => { w.comments.set(admin.number, []); w.say(admin, Owner, `<!-- bastion:categories ${JSON.stringify(v)} -->`); };
    w.say(admin, Ben, '<!-- bastion:categories {"names":{"backup":"Quatsch"}} -->'); await go(); assert.equal(all()[0].name, 'Backup');
    order({ names: { 'groesse-uebersicht': 'Speicherplatz', backup: 'Datensicherung' }, add: ['Kaffee'] }); await go(); assert.deepEqual(mine(), [['kaffee', 'Kaffee', 0], ['groesse-uebersicht', 'Speicherplatz', 2]]); assert.equal(all()[0].name, 'Datensicherung'); assert.ok(all()[0].aliases.includes('Backup')); w.add(Ben, of(21, 'Größe & Übersicht')); w.add(Ben, of(22, 'SPEICHERPLATZ')); await go(); assert.equal(mine()[1][2], 4);
    order({ names: { 'groesse-uebersicht': 'Speicherplatz' }, into: { 'groesse-uebersicht': 'storage', services: '' } }); await go(); assert.equal(at(1), 'storage'); assert.deepEqual(mine(), []); assert.ok(!all().some(x => x.key === 'services')); assert.ok(all().find(x => x.key === 'storage').aliases.includes('Größe & Übersicht'));
    const d = w.add(Ben, of(23, 'größe & übersicht')), e = w.add(Ben, of(24, 'Dienste')); await go(); assert.equal(at(d.number), 'storage'); assert.equal(at(e.number), ''); await go(true); assert.equal(at(1), 'storage'); assert.equal(w.index()[0].version, 1);
    order({ names: { 'groesse-uebersicht': 'Speicherplatz' }, into: { a: 'b', b: 'a', backup: 'backup' } }); await go(true); assert.equal(at(1), 'groesse-uebersicht'); assert.equal(at(3), ''); assert.equal(at(e.number), 'services');
    a.labels.push({ name: 'gesperrt' }); await go(); assert.equal(mine()[0][2], 4);
});

test('Eigene Systeme stehen im Verzeichnis, die festen bleiben', async () => {
    const w = world(), go = () => w.run(false, 900), of = (n, on) => body(content(Id(n), { systems: on })), all = () => JSON.parse(w.store.get('systems.json')).systems, on = n => w.index().find(e => e.issue === n).systems;
    const a = w.add(Anna, of(1, ['windows', 'Synology DSM', 'synology  dsm', '<b>'])); w.add(Ben, of(2, ['Mac', 'Ubuntu'])); w.add(Ben, of(3, 'windows')); await go();
    assert.deepEqual([1, 2, 3].map(on), [['windows', 'Synology DSM'], ['macos', 'Ubuntu'], []]); assert.deepEqual(all().map(s => [s.key, s.count]), [['windows', 1], ['linux', 0], ['macos', 1], ['opnsense', 0], ['mikrotik', 0], ['snmp', 0], ['synology-dsm', 1], ['ubuntu', 1]]);
    // Ältere Versionen von Bastion lesen die Datei des Eintrags und kennen nur die festen.
    assert.deepEqual(JSON.parse(w.store.get(`entries/101/${Id(1)}.json`)).systems, ['windows']);
    const admin = w.add(Owner, '<!-- bastion:admin {"muted":[]} -->'); w.say(admin, Owner, '<!-- bastion:systems {"names":{"synology-dsm":"Synology","windows":"Fenster"},"into":{"ubuntu":"linux","windows":"linux","macos":""}} -->'); await go();
    assert.deepEqual([1, 2].map(on), [['windows', 'Synology'], ['macos', 'linux']]); assert.deepEqual(all().map(s => s.name), ['Windows', 'Linux', 'macOS', 'OPNsense', 'MikroTik', 'SNMP-Geräte', 'Synology']); assert.equal(w.index()[0].version, 1);
    a.body = of(1, ['windows', 'Proxmox']); await go(); assert.deepEqual(on(1), ['windows', 'Proxmox']); assert.equal(w.index()[0].version, 1);
});

test('Eine Kategorie gibt es bei jeder Art, oben im Eintrag gilt sie zuerst', async () => {
    const w = world(), go = () => w.run(false, 900), at = n => w.index().find(e => e.issue === n), part = { id: Id(9), kind: 'script', name: 'Teil', description: '', content: { definition: { script: 'Get-Volume' } } };
    const v = w.add(Anna, body(content(Id(1), { kind: 'view', category: 'Meine Ansichten', content: { category: 'backup' } }))); w.add(Anna, body(content(Id(2), { kind: 'bundle', category: 'backup', content: {}, parts: [part] }))); w.add(Anna, body(content(Id(3), { category: '', content: { category: 'backup', definition: { script: 'x' } } }))); await go();
    assert.deepEqual([1, 2, 3].map(n => at(n).category), ['meine-ansichten', 'backup', '']); assert.ok(!('category' in JSON.parse(w.store.get(`entries/101/${Id(1)}.json`))));
    v.body = body(content(Id(1), { kind: 'view', category: 'Netzwerk', content: { category: 'backup' } })); await go(); assert.deepEqual([at(1).category, at(1).version], ['network', 1]);
});

test('Zu viele neue Kategorien von einem Konto gehen nicht', async () => {
    const w = world(); for (let n = 1; n <= 22; n++) w.add(Anna, body(content(Id(n), { content: { category: `Sorte ${String.fromCharCode(64 + n)}`, definition: { script: 'Get-Volume' } } }))); w.add(Ben, body(content(Id(30), { content: { category: 'Bens Sorte', definition: { script: 'Get-Volume' } } }))); await w.run(false, 900);
    assert.deepEqual([w.index().filter(e => e.category).length, w.index().length, w.index().at(-1).category], [21, 23, 'bens-sorte']);
});

test('Empfohlen, geprüft und Ankündigung kommen nur vom Besitzer', async () => {
    const w = world(), i = w.add(Anna, body(content(Id(1), { content: { definition: { script: 'iex $x' } } }))), go = () => w.run(false, 900), at = () => { const [e] = w.index(); return [e.pinned, !!e.checked, e.version]; }, mark = (n, v) => `<!-- bastion:${n} ${JSON.stringify(v)} -->`;
    await go(); assert.deepEqual(at(), [false, false, 1]); assert.deepEqual(w.index()[0].risks, ['führt Text als Befehl aus']); assert.equal(JSON.parse(w.store.get('notice.json')).text, '');
    const { base } = w.index()[0]; w.say(i, Ben, mark('checked', { base })); await go(); assert.deepEqual(at(), [false, false, 1]); w.say(i, Owner, mark('checked', { base })); i.labels.push({ name: 'empfohlen' }); await go(); assert.deepEqual(at(), [true, true, 1]);
    // Eigene Angaben ändern am Inhalt nichts, eine neue Fassung des Verfassers schon.
    w.say(i, Owner, mark('adjust', { name: 'Anders' })); await go(); assert.deepEqual(at(), [true, true, 2]); i.body = body(content(Id(1), { content: { definition: { script: 'iex $y' } } })); await go(); assert.deepEqual(at(), [true, false, 3]); w.comments.set(1, w.comments.get(1).filter(c => !c.body.includes('checked'))); i.labels = []; await go(); assert.deepEqual(at(), [false, false, 3]);
    const a = w.add(Owner, mark('admin', { muted: [] }), 'Verwaltung', { state: 'closed' }), notice = () => { const { text, until } = JSON.parse(w.store.get('notice.json')); return [text, until]; }; w.say(a, Ben, mark('notice', { text: 'Böse' })); await go(); assert.deepEqual(notice(), ['', '']);
    w.say(a, Owner, mark('notice', { text: 'Neu: Kategorien', until: '2027-01-31' })); await go(); assert.deepEqual(notice(), ['Neu: Kategorien', '2027-01-31']); a.updated_at = '2026-01-01T00:00:00Z'; w.later(3600000 * 2); await go(); assert.deepEqual(notice(), ['Neu: Kategorien', '2027-01-31']); a.updated_at = new Date(w.now).toISOString(); w.say(a, Owner, mark('notice', { text: '' })); await go(); assert.deepEqual(notice(), ['', '']);
});
