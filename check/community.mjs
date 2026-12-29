// Nimmt Einträge und Wünsche aus Issues an und schreibt sie in Dateien, die Bastion RMM liest.
//
// Regeln, auf die sich alle verlassen:
//  - Fremder Inhalt ist nur Text. Nichts davon wird ausgeführt oder in eine Befehlszeile gesetzt.
//  - Der Ordner kommt immer aus der Konto-Id dessen, der das Issue angelegt hat, nie aus dem Eintrag. Niemand kommt an fremde Dateien.
//  - Etiketten setzen nur dieser Lauf und wem das Repository gehört. Danach richtet sich der Stand der Wünsche.
import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';

export const Kinds = { script: 'Skript', workflow: 'Workflow', assignment: 'Zuweisung', job: 'Job', checkpackage: 'Check-Paket', snmp: 'SNMP-Vorlage', command: 'KI-Befehl', opnsense: 'OPNsense-Vorlage', mikrotik: 'MikroTik-Vorlage', programs: 'Programm-Konfiguration', patch: 'Patch-Richtlinie', fields: 'Eigene Felder', language: 'Übersetzung', view: 'Filtervorlage', message: 'Nachrichtentext', network: 'Netzwerkerkennung', bundle: 'Paket' };
const Systems = ['windows', 'linux', 'macos', 'opnsense', 'mikrotik', 'snmp'];
const MaxBytes = 3_000_000, MaxParts = 40, MaxPieces = 60, MaxEntries = 200, MaxVersionsADay = 50, OwnerEntries = 5000, OwnerVersionsADay = 2000, KeepVersions = 30, MaxWishesADay = 5, HideAt = 3, Minute = 60_000, Hour = 60 * Minute, Day = 24 * Hour;
const Guid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/, Hash = /^[0-9a-f]{64}$/;
const Refused = 'abgelehnt', Locked = 'gesperrt', ClearsARun = 100, PartStart = /^<!-- bastion:part /;
/** Steht statt des Inhalts in einem zurückgezogenen Issue. */
export const Withdrawn = 'Zurückgezogen. Der Inhalt wurde entfernt.';

export const sha = text => createHash('sha256').update(text, 'utf8').digest('hex');
class Refusal extends Error { }
const refuse = text => { throw new Refusal(text); };
const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const line = (v, max) => typeof v === 'string' ? [...v.replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, ' ').trim()].slice(0, max).join('') : '';
const block = (v, max) => typeof v === 'string' ? [...v.replace(/\r\n?/g, '\n').replace(/[^\P{Cc}\n\t]/gu, '').trim()].slice(0, max).join('') : '';

/** Angaben in der ersten Zeile, zum Beispiel <!-- bastion:entry {...} -->. */
export function marker(body, name) {
    const m = new RegExp(`^<!-- bastion:${name} (\\{.{0,2000}?\\}) -->`).exec(body ?? '');
    if (!m) return null;
    try { const v = JSON.parse(m[1]); return isObject(v) ? v : null; } catch { return null; }
}

// ---------- Prüfung ----------

const compile = list => list.map(p => ({ text: p.text, pattern: new RegExp(p.pattern, p.ignoreCase ? 'i' : '') }));
const SecretKey = /(?:kennwort|passwor[dt]|passphrase|secret|token|api_?key|community)$/i;

function* texts(node, path = '') {
    if (Array.isArray(node)) for (const [i, x] of node.entries()) yield* texts(x, `${path} ${i + 1}`);
    else if (isObject(node)) for (const [k, v] of Object.entries(node)) yield* texts(v, path ? `${path} › ${k}` : k);
    else if (typeof node === 'string') yield [path, node];
}
function depth(node, level = 0) { if (level > 60) refuse('Der Inhalt ist zu tief verschachtelt.'); if (node && typeof node === 'object') for (const v of Object.values(node)) depth(v, level + 1); }

/** Dieselbe Prüfung wie in Bastion: Kennwörter und Schlüssel verhindern die Annahme, der Rest ist nur ein Hinweis. */
export function inspect(entry, patterns) {
    const block_ = compile(patterns.block), warn = compile(patterns.warn), blocked = []; let risky = false;
    const pieces = [[entry.name, entry.kind, { name: entry.name, description: entry.description, news: entry.news, tags: entry.tags, content: entry.content }], ...entry.parts.map(p => [p.name, p.kind, { name: p.name, description: p.description, content: p.content }])];
    for (const [name, kind, node] of pieces) for (const [path, text] of texts(node)) {
        // In Übersetzungen steht „Kennwort“ überall, dort zählen nur echte Schlüssel.
        const words = kind === 'language', leaf = path.split(' › ').at(-1);
        if (!words && SecretKey.test(leaf) && text.length > 2 && !['true', 'false', 'null'].includes(text) && !text.includes('{') && !text.startsWith('$')) blocked.push(`${name}, ${path}: sieht nach Kennwort oder Schlüssel aus`);
        text.split('\n').forEach((l, i) => {
            const hit = (words ? block_.slice(0, 2) : block_).find(p => p.pattern.test(l)); if (hit) blocked.push(`${name}, ${path}, Zeile ${i + 1}: ${hit.text}`);
            if (!words && !risky && warn.some(p => p.pattern.test(l))) risky = true;
        });
        if (blocked.length > 20) return { blocked, risky };
    }
    return { blocked, risky };
}

/** Baut den Eintrag aus bekannten Angaben neu auf. Was hier nicht steht, kommt nicht in die Datei. */
export function clean(raw, id) {
    if (!isObject(raw) || raw.format !== 'bastion-community' || raw.schema !== 1) refuse('Das ist kein Eintrag aus Bastion.');
    if (typeof raw.id !== 'string' || !Guid.test(raw.id) || raw.id !== id) refuse('Die Kennung des Eintrags stimmt nicht.');
    if (!Object.hasOwn(Kinds, raw.kind)) refuse('Diese Art gibt es nicht.');
    const parts = Array.isArray(raw.parts) ? raw.parts : [];
    if (parts.length > MaxParts) refuse(`Ein Paket kann höchstens ${MaxParts} Teile haben.`);
    const entry = {
        format: raw.format, schema: 1, id, kind: raw.kind, name: line(raw.name, 120), description: block(raw.description, 2000), vendor: line(raw.vendor, 60), systems: Systems.filter(s => Array.isArray(raw.systems) && raw.systems.includes(s)),
        tags: [...new Set((Array.isArray(raw.tags) ? raw.tags : []).map(t => line(t, 30)).filter(Boolean))].slice(0, 8), news: block(raw.news, 500), bastion: /^\d{1,4}(\.\d{1,5}){1,3}$/.test(raw.bastion) ? raw.bastion : '', content: isObject(raw.content) ? raw.content : {},
        parts: parts.map(p => {
            if (!isObject(p) || !Guid.test(p.id ?? '') || !Object.hasOwn(Kinds, p.kind) || p.kind === 'bundle' || !isObject(p.content)) refuse('Ein Teil des Eintrags ist unvollständig.');
            return { id: p.id, kind: p.kind, name: line(p.name, 120), description: block(p.description, 2000), content: p.content };
        }),
    };
    if (!entry.name || entry.parts.some(p => !p.name)) refuse('Dem Eintrag fehlt der Name.');
    if (entry.kind === 'bundle' ? !entry.parts.length : !Object.keys(entry.content).length) refuse('Der Eintrag ist leer.');
    depth(entry);
    return entry;
}

/** Inhalt aus dem Issue oder, wenn er zu lang war, aus den Kommentaren seines Verfassers. null = es fehlt noch etwas. */
function unpack(issue, meta, comments) {
    const count = meta.parts ?? 0;
    if (!Number.isInteger(count) || count < 0 || count > MaxPieces) refuse('Der Eintrag ist zu groß.');
    let text;
    if (count === 0) {
        const m = /<!-- bastion:content -->\n``````json\n(.*)\n``````/.exec(issue.body.replace(/\r\n/g, '\n')); if (!m) refuse('Der Inhalt des Eintrags fehlt.'); text = m[1];
    } else {
        if (!/^[0-9a-f]{8}$/.test(meta.mark ?? '')) refuse('Der Inhalt des Eintrags fehlt.');
        const pieces = new Map();
        for (const c of comments) {
            const m = /^<!-- bastion:part ([0-9a-f]{8}) (\d{1,3})\/(\d{1,3}) -->\n```\n([A-Za-z0-9+/=]*)\n```/.exec((c.body ?? '').replace(/\r\n/g, '\n'));
            if (m && c.user?.id === issue.user.id && m[1] === meta.mark && Number(m[3]) === count) pieces.set(Number(m[2]), m[4]);
        }
        const all = Array.from({ length: count }, (_, i) => pieces.get(i + 1)); if (all.some(p => p === undefined)) return null;
        const packed = all.join(''); if (sha(packed).slice(0, 8) !== meta.mark) refuse('Der Inhalt des Eintrags ist beschädigt.');
        try { text = gunzipSync(Buffer.from(packed, 'base64'), { maxOutputLength: MaxBytes }).toString('utf8'); } catch { refuse('Der Inhalt des Eintrags ist beschädigt oder zu groß.'); }
    }
    if (Buffer.byteLength(text) > MaxBytes) refuse('Der Eintrag ist zu groß.');
    try { return JSON.parse(text); } catch { return refuse('Der Inhalt des Eintrags ist beschädigt.'); }
}

/** „Läuft bei mir“ und Meldungen, je Konto höchstens eine. */
function voices(issue, comments) {
    const works = new Map(), reports = new Set();
    for (const c of comments) {
        if (!c.user || c.user.id === issue.user.id) continue;
        const w = marker(c.body, 'works'); if (w) works.set(c.user.id, [line(w.system, 60), /^\d[\d.]{0,19}$/.test(w.bastion) ? w.bastion : '']);
        if (marker(c.body, 'report')) reports.add(c.user.id);
    }
    const sums = new Map(); for (const [system, bastion] of works.values()) { const key = JSON.stringify([system, bastion]); sums.set(key, (sums.get(key) ?? 0) + 1); }
    return { works: [...sums].map(([key, count]) => { const [system, bastion] = JSON.parse(key); return { system, bastion, count }; }).sort((a, b) => b.count - a.count).slice(0, 50), reports: reports.size };
}

// ---------- Ablauf ----------

/**
 * Gleicht die Dateien mit den Issues ab. Mehrfach ausführen ändert nichts.
 * github = { issues(since), comments(nummer), label(nummer, name), unlabel(nummer, name), comment(nummer, text), close(nummer), blank(nummer, text), uncomment(kommentar) }
 * files = { read(pfad), write(pfad, text), remove(pfad) }
 * owner = Konto-Id, der das Repository gehört. Für sie gelten höhere Grenzen, damit auch ganze Sammlungen hineinpassen.
 */
export async function run({ github, files, patterns, now = Date.now(), full = false, owner = 0, log = console.log }) {
    const load = (path, empty) => { const t = files.read(path); return t ? JSON.parse(t) : empty; };
    const state = load('state.json', { since: null, numbers: {}, refused: {} }), index = new Map(load('index.json', { entries: [] }).entries.map(e => [e.issue, e])), wishes = new Map(load('wishes.json', { wishes: [] }).wishes.map(w => [w.issue, w]));
    // Die Zeit wird ein Stück zurückgestellt, damit nichts zwischen zwei Läufe fällt. Was länger fehlt, holt der volle Lauf jede Stunde nach.
    const since = full || !state.since ? null : new Date(Date.parse(state.since) - 10 * Minute).toISOString(), all = (await github.issues(since)).filter(i => !i.pull_request && i.user).sort((a, b) => a.number - b.number);
    let cleared = 0;
    for (const issue of all) {
        const entry = marker(issue.body, 'entry'), wish = marker(issue.body, 'wish');
        try {
            if (entry || index.has(issue.number)) await handleEntry(issue, entry);
            else if (wish || wishes.has(issue.number)) await handleWish(issue, wish);
        } catch (e) { if (!(e instanceof Refusal)) { log(`Issue ${issue.number}: ${e.stack}`); throw e; } await turnDown(issue, e.message); }
    }
    if (full) for (const map of [index, wishes]) for (const number of [...map.keys()]) if (!all.some(i => i.number === number)) { const gone = map.get(number); map.delete(number); if (gone.key) drop(gone); }

    state.since = new Date(now).toISOString();
    const write = (path, value) => { const text = JSON.stringify(value, null, 1) + '\n'; if (files.read(path) !== text) files.write(path, text); };
    write('index.json', { about: 'Schreibt nur der Workflow. Änderungen von Hand überschreibt der nächste Lauf.', entries: [...index.values()].sort((a, b) => a.issue - b.issue) });
    write('wishes.json', { about: 'Schreibt nur der Workflow. Änderungen von Hand überschreibt der nächste Lauf.', wishes: [...wishes.values()].sort((a, b) => a.issue - b.issue) });
    write('state.json', state);
    return { entries: index.size, wishes: wishes.size };

    function names(issue) { return new Set((issue.labels ?? []).map(l => typeof l === 'string' ? l : l.name)); }
    function drop(item) { files.remove(`entries/${item.key}.json`); for (const v of item.versions) files.remove(`versions/${item.key}/${v.number}.json`); }

    async function handleEntry(issue, meta) {
        const labels = names(issue), old = index.get(issue.number), comments = issue.comments > 0 ? await github.comments(issue.number) : [], { works, reports } = voices(issue, comments);
        if (issue.state === 'closed' || labels.has(Locked)) { if (old) { drop(old); index.delete(issue.number); log(`Issue ${issue.number}: entfernt`); } if (issue.state === 'closed' && meta && !labels.has(Locked)) await clear(issue, comments); return; }
        const up = issue.reactions?.['+1'] ?? 0;
        if (!meta) { if (old) Object.assign(old, { up, works, reports }); refuse('Die Angaben von Bastion am Anfang fehlen. Teile den Eintrag noch einmal aus Bastion.'); }
        if (old) { Object.assign(old, { up, works, reports }); if (reports >= HideAt) { drop(old); index.delete(issue.number); log(`Issue ${issue.number}: nach ${reports} Meldungen ausgeblendet`); return; } }
        else if (reports >= HideAt) return;
        const raw = unpack(issue, meta, comments);
        if (!raw) { if (now - Date.parse(issue.updated_at) > Hour) refuse('Ein Teil des Inhalts ist nicht angekommen. Teile den Eintrag noch einmal aus Bastion.'); return; }
        // Der Ordner richtet sich allein nach dem Konto, das das Issue angelegt hat.
        const author = issue.user.id; if (!Number.isSafeInteger(author) || author <= 0) refuse('Das Konto ist unbekannt.');
        const next = clean(raw, meta.id), key = `${author}/${next.id}`;
        const taken = [...index.values()].find(e => e.id === next.id && e.issue !== issue.number); if (taken) refuse(taken.authorId === author ? `Diesen Eintrag gibt es schon in #${taken.issue}.` : 'Diese Kennung gehört schon zum Eintrag von jemand anderem.');
        if (old && old.id !== next.id) refuse('Aus einem Eintrag lässt sich kein anderer machen. Teile ihn neu.');
        if (old && old.kind !== next.kind) refuse('Die Art eines Eintrags lässt sich nicht ändern. Teile ihn neu.');
        const { blocked, risky } = inspect(next, patterns);
        if (blocked.length) { await turnDown(issue, `Darin steht etwas, das nicht öffentlich sein darf:\n${blocked.slice(0, 10).map(b => '- ' + b.replace(/[`<>@#]/g, ' ')).join('\n')}\n\nAlte Fassungen eines Issues bleiben auf GitHub sichtbar. War es echt, ändere das Kennwort oder den Schlüssel.`); await github.blank(issue.number); return; }
        const same = sha(JSON.stringify({ ...next, news: '', bastion: '' })), sent = Hash.test(meta.hash ?? '') ? meta.hash : '';
        if (old && old.same === same) { old.sent = sent; delete state.refused[issue.number]; await settle(issue, labels, Kinds[next.kind]); return; }
        const mine = [...index.values()].filter(e => e.authorId === author), [most, daily] = author === owner ? [OwnerEntries, OwnerVersionsADay] : [MaxEntries, MaxVersionsADay]; if (!old && mine.length >= most) refuse(`Mehr als ${most} Einträge je Konto gehen nicht.`);
        if (mine.flatMap(e => e.versions).filter(v => now - Date.parse(v.at) < Day).length >= daily) refuse(`Mehr als ${daily} neue Fassungen am Tag gehen nicht. Teile ihn morgen noch einmal.`);
        // Die Nummer läuft auch nach einem Zurückziehen weiter.
        const number = Math.max(old?.version ?? 0, state.numbers[key] ?? 0) + 1, at = new Date(now).toISOString(), text = JSON.stringify({ ...next, version: number }), hash = sha(text);
        files.write(`entries/${key}.json`, text); files.write(`versions/${key}/${number}.json`, text); state.numbers[key] = number; delete state.refused[issue.number];
        const versions = [{ number, at, news: next.news, hash, bastion: next.bastion }, ...(old?.versions ?? [])]; for (const v of versions.splice(KeepVersions)) files.remove(`versions/${key}/${v.number}.json`);
        index.set(issue.number, { key, id: next.id, kind: next.kind, name: next.name, description: next.description, vendor: next.vendor, systems: next.systems, tags: next.tags, author: line(issue.user.login, 60), authorId: author, version: number, hash, bastion: next.bastion, news: next.news, issue: issue.number, created: old?.created ?? at, changed: at, up, works, versions, parts: next.parts.map(p => p.kind), reports, sent, risky, same });
        log(`Issue ${issue.number}: ${next.kind} ${key}, Fassung ${number}`); await settle(issue, labels, Kinds[next.kind]);
    }

    /** Löschen darf ein Issue nur, wem das Repository gehört. Der Workflow nimmt wenigstens den Inhalt heraus. */
    async function clear(issue, comments) {
        if (cleared >= ClearsARun) return; cleared++;
        try {
            // Was nach dem Schließen kam, gehört schon zu einem neuen Teilen.
            for (const c of comments) if (c.user?.id === issue.user.id && PartStart.test(c.body ?? '') && Date.parse(c.created_at) <= Date.parse(issue.closed_at)) await github.uncomment(c.id);
            await github.blank(issue.number, Withdrawn); log(`Issue ${issue.number}: geleert`);
        } catch (e) { log(`Issue ${issue.number} ließ sich nicht leeren: ${e.message}`); }
    }

    async function handleWish(issue, meta) {
        const labels = names(issue), old = wishes.get(issue.number), done = labels.has('fertig');
        // Schließen darf auch der Verfasser. Als fertig gilt es nur mit dem Etikett.
        if (issue.state === 'closed' && !done || labels.has(Locked) || labels.has(Refused)) { wishes.delete(issue.number); return; }
        const kind = (meta?.kind ?? old?.kind) === 'bug' ? 'bug' : 'wish', title = line(issue.title.replace(/^\[(?:Wunsch|Fehler)\]\s*/, ''), 200), text = block(issue.body.replace(/^<!--.*?-->\n?/, '').replace(/\n+---\nBastion [^\n]*$/, ''), 4000);
        const block_ = compile(patterns.block); if (`${title}\n${text}`.split('\n').some(l => block_.some(p => p.pattern.test(l)))) { await turnDown(issue, 'Darin steht etwas, das nach einem Kennwort oder Schlüssel aussieht. Alte Fassungen eines Issues bleiben auf GitHub sichtbar. War es echt, ändere es.'); await github.blank(issue.number); await github.close(issue.number); wishes.delete(issue.number); return; }
        const created = Date.parse(issue.created_at);
        if (!old && [...wishes.values()].filter(w => w.authorId === issue.user.id && Math.abs(created - Date.parse(w.created)) < Day).length >= MaxWishesADay) { await turnDown(issue, `Mehr als ${MaxWishesADay} am Tag gehen nicht. Melde es morgen noch einmal.`); await github.close(issue.number); return; }
        wishes.set(issue.number, { issue: issue.number, kind, title, text, state: done ? 'done' : labels.has('geplant') ? 'planned' : 'open', up: issue.reactions?.['+1'] ?? 0, author: line(issue.user.login, 60), authorId: issue.user.id, created: issue.created_at, system: line(meta?.system ?? old?.system, 60), bastion: /^\d[\d.]{0,19}$/.test(meta?.bastion) ? meta.bastion : old?.bastion ?? '' });
        const label = kind === 'bug' ? 'Fehler' : 'Wunsch'; if (!labels.has(label)) await github.label(issue.number, label);
    }

    async function settle(issue, labels, label) { if (!labels.has(label)) await github.label(issue.number, label); if (labels.has(Refused)) await github.unlabel(issue.number, Refused); }
    /** Lehnt ab. Die zuletzt angenommene Fassung bleibt. Zu demselben Inhalt schreibt der Lauf nur einmal. */
    async function turnDown(issue, why) {
        const mark = sha(`${issue.body}\n${why}`).slice(0, 16); if (state.refused[issue.number] === mark) return; state.refused[issue.number] = mark; log(`Issue ${issue.number}: abgelehnt`);
        await github.comment(issue.number, `Nicht angenommen. ${why}`); if (!names(issue).has(Refused)) await github.label(issue.number, Refused);
    }
}
