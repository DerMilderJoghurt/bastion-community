// Nimmt Einträge und Wünsche aus Issues an und schreibt sie in Dateien, die Bastion RMM liest.
//
// Regeln, auf die sich alle verlassen:
//  - Fremder Inhalt ist nur Text. Nichts davon wird ausgeführt oder in eine Befehlszeile gesetzt.
//  - Der Ordner kommt immer aus der Konto-Id dessen, der das Issue angelegt hat, nie aus dem Eintrag. Niemand kommt an fremde Dateien.
//  - Etiketten setzen nur dieser Lauf und wem das Repository gehört. Danach richtet sich der Stand der Wünsche, und was ausgeblendet ist.
//  - Von selbst blendet dieser Lauf nichts aus. Eine Meldung bekommt ein Etikett, entscheiden muss, wem das Repository gehört.
//  - Angaben fremder Einträge ändert nur ein Kommentar dessen, dem das Repository gehört. Inhalt, Verfasser und Lizenz bleiben.
import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';

export const Kinds = { script: 'Skript', workflow: 'Workflow', assignment: 'Zuweisung', job: 'Job', checkpackage: 'Check-Paket', snmp: 'SNMP-Vorlage', command: 'KI-Befehl', opnsense: 'OPNsense-Vorlage', mikrotik: 'MikroTik-Vorlage', programs: 'Programm-Konfiguration', patch: 'Patch-Richtlinie', fields: 'Eigene Felder', language: 'Übersetzung', view: 'Filtervorlage', message: 'Nachrichtentext', network: 'Netzwerkerkennung', bundle: 'Paket' };
const Systems = ['windows', 'linux', 'macos', 'opnsense', 'mikrotik', 'snmp'];
const MaxBytes = 3_000_000, MaxParts = 40, MaxPieces = 60, MaxEntries = 200, MaxVersionsADay = 50, OwnerEntries = 5000, OwnerVersionsADay = 2000, KeepVersions = 30, MaxWishesADay = 5, Minute = 60_000, Hour = 60 * Minute, Day = 24 * Hour;
const Guid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/, Hash = /^[0-9a-f]{64}$/;
const Refused = 'abgelehnt', Locked = 'gesperrt', Reported = 'gemeldet', Pinned = 'empfohlen', ClearsARun = 100, PartStart = /^<!-- bastion:part /;
/** Steht statt des Inhalts in einem zurückgezogenen Issue. */
export const Withdrawn = 'Zurückgezogen. Der Inhalt wurde entfernt.';

export const sha = text => createHash('sha256').update(text, 'utf8').digest('hex');
class Refusal extends Error { }
const refuse = text => { throw new Refusal(text); };
const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const line = (v, max) => typeof v === 'string' ? [...v.replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, ' ').trim()].slice(0, max).join('') : '';
const block = (v, max) => typeof v === 'string' ? [...v.replace(/\r\n?/g, '\n').replace(/[^\P{Cc}\n\t]/gu, '').trim()].slice(0, max).join('') : '';

/** Angaben in der ersten Zeile, zum Beispiel <!-- bastion:entry {...} -->. */
export function marker(body, name, max = 2000) {
    const m = new RegExp(`^<!-- bastion:${name} (\\{.{0,${max}}?\\}) -->`).exec(body ?? '');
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
    const block_ = compile(patterns.block), warn = compile(patterns.warn), blocked = [], risks = new Set();
    const pieces = [[entry.name, entry.kind, { name: entry.name, description: entry.description, news: entry.news, tags: entry.tags, content: entry.content }], ...entry.parts.map(p => [p.name, p.kind, { name: p.name, description: p.description, content: p.content }])];
    for (const [name, kind, node] of pieces) for (const [path, text] of texts(node)) {
        // In Übersetzungen steht „Kennwort“ überall, dort zählen nur echte Schlüssel.
        const words = kind === 'language', leaf = path.split(' › ').at(-1);
        if (!words && SecretKey.test(leaf) && text.length > 2 && !['true', 'false', 'null'].includes(text) && !text.includes('{') && !text.startsWith('$')) blocked.push(`${name}, ${path}: sieht nach Kennwort oder Schlüssel aus`);
        text.split('\n').forEach((l, i) => {
            const hit = (words ? block_.slice(0, 2) : block_).find(p => p.pattern.test(l)); if (hit) blocked.push(`${name}, ${path}, Zeile ${i + 1}: ${hit.text}`);
            if (!words) for (const p of warn) if (!risks.has(p.text) && p.pattern.test(l)) risks.add(p.text);
        });
        if (blocked.length > 20) break;
    }
    return { blocked, risky: risks.size > 0, risks: [...risks] };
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

/** „Läuft bei mir“ und Meldungen, je Konto höchstens eine. reports: die Nummern der Kommentare. */
function voices(issue, comments, muted) {
    const works = new Map(), reports = new Map();
    for (const c of comments) {
        if (!c.user || c.user.id === issue.user.id || muted.has(c.user.id)) continue;
        const w = marker(c.body, 'works'); if (w) works.set(c.user.id, [line(w.system, 60), /^\d[\d.]{0,19}$/.test(w.bastion) ? w.bastion : '']);
        if (marker(c.body, 'report')) reports.set(c.user.id, Math.max(c.id, reports.get(c.user.id) ?? 0));
    }
    const sums = new Map(); for (const [system, bastion] of works.values()) { const key = JSON.stringify([system, bastion]); sums.set(key, (sums.get(key) ?? 0) + 1); }
    return { works: [...sums].map(([key, count]) => { const [system, bastion] = JSON.parse(key); return { system, bastion, count }; }).sort((a, b) => b.count - a.count).slice(0, 50), reports: [...reports.values()] };
}

/** Angaben, die der Besitzer des Repositorys über die des Verfassers legt. Es gilt sein letzter Kommentar dieser Art. */
const ownWord = (comments, owner, name) => owner > 0 ? comments.filter(c => c.user?.id === owner).map(c => { const v = marker(c.body, name, 20_000); return v && { ...v, at: c.created_at }; }).filter(Boolean).at(-1) : null;
const override = (comments, owner) => ownWord(comments, owner, 'adjust');
function adjust(raw, comments, owner) {
    const over = isObject(raw) ? override(comments, owner) : null; if (!over) return raw;
    const next = { ...raw }; for (const k of ['name', 'description', 'vendor']) if (typeof over[k] === 'string' && (k !== 'name' || line(over.name, 120))) next[k] = over[k];
    if (Array.isArray(over.tags)) next.tags = over.tags;
    return next;
}

// ---------- Kategorien und Systeme ----------
// Mitgeliefert sind check/categories.json und check/systems.json. Dazu kommen die, die jemand beim Teilen anlegt. Beides zusammen steht in categories.json und systems.json, danach richten sich Bastion und die Verwaltung.
const MaxNames = 300, NamesEach = 20, MaxSystems = 12;

/** Name einer Kategorie oder eines Systems, wie er gespeichert wird. Leer = geht nicht. */
export function categoryText(name, most = 40) { const n = typeof name === 'string' ? name.normalize('NFC').replace(/\s+/g, ' ').trim() : ''; return /^[\p{L}\p{N} \-_&+./()]{2,}$/u.test(n) && [...n].length <= most && /\p{L}/u.test(n) ? n : ''; }
/** Schlüssel zu einem Schlüssel oder Namen. null = kennt die Liste nicht. */
export function categoryOf(name, list) { const n = typeof name === 'string' ? name.normalize('NFC').replace(/\s+/g, ' ').trim().toLowerCase() : ''; return n ? list.find(c => [c.key, c.name, c.en, ...c.aliases ?? []].some(x => x?.toLowerCase() === n))?.key ?? null : null; }
/** Neuer Schlüssel. Er bleibt, auch wenn das Ding später anders heißt. */
function keyFor(name, taken) {
    const plain = name.toLowerCase().replace(/[äöüß]/g, c => ({ ä: 'ae', ö: 'oe', ü: 'ue', ß: 'ss' })[c]).normalize('NFD').replace(/[^a-z0-9]+/g, c => /^\p{M}+$/u.test(c) ? '' : '-').replace(/^-+|-+$/g, '').slice(0, 40) || `k-${sha(name.toLowerCase()).slice(0, 8)}`;
    let key = plain; for (let n = 2; taken.has(key); n++) key = `${plain}-${n}`; return key;
}
/**
 * Führt alles zusammen. own = angelegt beim Teilen, [{ key, name, by }]. word = was der Besitzer des Repositorys bestimmt:
 * names = { Schlüssel: neuer Name }, into = { Schlüssel: Schlüssel, in den er aufgeht, leer = gelöscht }, add = Namen, die er selbst angelegt hat. locked: Die mitgelieferten bleiben, wie sie sind.
 */
function nameBook(fixed, own, word, owner, { locked = false, most = 40 } = {}) {
    const textOf = v => categoryText(v, most);
    const dict = v => new Map(isObject(v) ? Object.entries(v).slice(0, 1000).filter(([k, x]) => typeof x === 'string' && !(locked && fixed.some(c => c.key === k))) : []), names = new Map([...dict(word?.names)].map(([k, v]) => [k, textOf(v)]).filter(x => x[1])), into = dict(word?.into), add = (Array.isArray(word?.add) ? word.add : []).map(textOf).filter(Boolean).slice(0, MaxNames);
    const all = new Map([...fixed.map(c => [c.key, { key: c.key, name: c.de, en: c.en, aliases: c.aliases, words: c.words ?? [] }]), ...own.map(c => [c.key, { key: c.key, name: c.name, en: '', aliases: [], words: [] }])]);
    const end = key => { for (let i = 0; i < 20 && into.has(key); i++) key = into.get(key); return all.has(key) && !into.has(key) ? key : ''; };
    const old = c => [c.key, c.name, c.en, ...c.aliases, names.get(c.key)].filter(Boolean);
    const live = () => [...all.values()].filter(c => end(c.key) === c.key).map(c => {
        const name = names.get(c.key) ?? c.name, parts = [...all.values()].filter(x => x !== c && end(x.key) === c.key), seen = new Set([name.toLowerCase()]);
        return { key: c.key, name, en: name === c.name ? c.en : '', aliases: [...names.has(c.key) ? old(c) : c.aliases, ...parts.flatMap(old)].filter(a => a !== c.key && !seen.has(a.toLowerCase()) && seen.add(a.toLowerCase())), words: [...new Set([c, ...parts].flatMap(x => x.words))] };
    });
    const book = {
        end, live,
        /** Im Verzeichnis steht bei mitgelieferten der Schlüssel, bei anderen der Name. */
        shown(text) { const key = end(categoryOf(text, live()) ?? ''); return !key || fixed.some(c => c.key === key) ? key : live().find(c => c.key === key).name; },
        /** Die Liste für alle, mitgelieferte zuerst. */
        listed(used) {
            const there = new Set([...fixed, ...book.kept(used)].map(c => c.key)), list = live().filter(c => there.has(c.key)).map(c => ({ ...c, count: used.get(c.key) ?? 0 })), first = c => fixed.some(f => f.key === c.key);
            return [...list.filter(first), ...list.filter(c => !first(c)).sort((a, b) => a.name.localeCompare(b.name, 'de'))];
        },
        /** Schlüssel zu dem, was jemand gewählt oder eingetippt hat. Legt an, was es noch nicht gibt. */
        find(text, by) {
            const known = categoryOf(text, live()); if (known !== null) return known;
            const name = textOf(text); if (!name || [...all.values()].some(c => old(c).some(n => n.toLowerCase() === name.toLowerCase()))) return '';
            if (live().length >= MaxNames || by !== owner && own.filter(c => c.by === by).length >= NamesEach) return '';
            const key = keyFor(name, new Set([...all.keys(), ...into.keys()])); own.push({ key, name, by }); all.set(key, { key, name, en: '', aliases: [], words: [] }); return key;
        },
        /** Was niemand mehr benutzt, fällt weg. Was der Besitzer umbenannt, zusammengelegt oder selbst angelegt hat, bleibt. */
        kept: used => own.filter(c => used.has(c.key) || names.has(c.key) || into.has(c.key) || [...into.values()].includes(c.key) || add.some(n => n.toLowerCase() === c.name.toLowerCase())),
    };
    for (const name of add) book.find(name, owner);
    return book;
}
/** Punkte je Kategorie: Jedes Wort zählt je Stelle einmal, im Namen 3, in Beschreibung oder Tags 2, im Skript 1. */
function scores({ name = '', tags = [], description = '', script = '' }, list) {
    const places = [[3, name], [2, [description, ...tags].join('\n')], [1, script]].map(([weight, text]) => [weight, String(text).toLowerCase()]);
    return list.map(c => { const words = c.words.map(w => new RegExp(`(?<![\\p{L}\\p{N}])${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'u')); return [c.key, places.reduce((sum, [weight, text]) => sum + weight * words.filter(w => w.test(text)).length, 0)]; });
}
/** Vorschlag ab 3 Punkten, bei Gleichstand keiner. chosen = was gewählt ist: Dann gibt es ihn nur, wenn er mindestens 3 Punkte davor liegt. */
export function suggest(entry, list, chosen) {
    const all = scores(entry, list), [first, second] = [...all].sort((a, b) => b[1] - a[1]); if (!first || first[1] < 3 || second?.[1] === first[1]) return '';
    return chosen === undefined || first[0] !== chosen && first[1] - (all.find(c => c[0] === chosen)?.[1] ?? 0) >= 3 ? first[0] : '';
}

// ---------- Ablauf ----------

/**
 * Gleicht die Dateien mit den Issues ab. Mehrfach ausführen ändert nichts.
 * github = { issues(since), comments(nummer), label(nummer, name), unlabel(nummer, name), comment(nummer, text), close(nummer), blank(nummer, text), uncomment(kommentar) }
 * files = { read(pfad), write(pfad, text), remove(pfad) }
 * owner = Konto-Id, der das Repository gehört. Für sie gelten höhere Grenzen, damit auch ganze Sammlungen hineinpassen. ownerName wird bei einer Meldung erwähnt.
 */
export async function run({ github, files, patterns, categories, systems, now = Date.now(), full = false, owner = 0, ownerName = '', log = console.log }) {
    const load = (path, empty) => { const t = files.read(path); return t ? JSON.parse(t) : empty; };
    const state = load('state.json', { since: null, numbers: {}, refused: {} }), index = new Map(load('index.json', { entries: [] }).entries.map(e => [e.issue, e])), wishes = new Map(load('wishes.json', { wishes: [] }).wishes.map(w => [w.issue, w]));
    // Die Zeit wird ein Stück zurückgestellt, damit nichts zwischen zwei Läufe fällt. Was länger fehlt, holt der volle Lauf jede Stunde nach.
    const list = async since => (await github.issues(since)).filter(i => !i.pull_request && i.user).sort((a, b) => a.number - b.number);
    state.reports ??= {}; state.hidden ??= {}; state.wished ??= {}; state.muted ??= [];
    let all = await list(full || !state.since ? null : new Date(Date.parse(state.since) - 10 * Minute).toISOString()); if (!state.since) full = true;
    // Gesperrte Konten stehen in einem Issue dessen, dem das Repository gehört. Ändert sich die Liste, sind alle Einträge noch einmal dran.
    const admin = all.find(i => owner > 0 && i.user.id === owner && marker(i.body, 'admin', 20_000)), ids = admin ? [...new Set((marker(admin.body, 'admin', 20_000).muted ?? []).filter(n => Number.isSafeInteger(n) && n > 0 && n !== owner))].sort((a, b) => a - b) : full ? [] : state.muted;
    if (JSON.stringify(ids) !== JSON.stringify(state.muted)) { state.muted = ids; if (!full) { full = true; all = await list(null); } }
    const muted = new Set(state.muted);
    // Eine Ankündigung steht als Kommentar im selben Issue.
    if (admin) { const n = ownWord(admin.comments > 0 ? await github.comments(admin.number) : [], owner, 'notice'); state.notice = n && block(n.text, 1000) ? { text: block(n.text, 1000), at: n.at, until: /^\d{4}-\d\d-\d\d$/.test(n.until) ? n.until : '' } : null; } else if (full) state.notice = null;
    // Auch Kategorien und Systeme ordnet er dort.
    state.categories ??= []; state.systems ??= []; state.order ??= {};
    if (admin || full) { const said = admin?.comments > 0 ? await github.comments(admin.number) : []; for (const k of ['categories', 'systems']) { const o = ownWord(said, owner, k); state.order[k] = o && { names: o.names, into: o.into, add: o.add }; } }
    const book = nameBook(categories, state.categories, state.order.categories, owner), systemBook = nameBook(systems, state.systems, state.order.systems, owner, { locked: true, most: 30 });
    let cleared = 0;
    for (const issue of all) {
        const entry = marker(issue.body, 'entry'), wish = marker(issue.body, 'wish');
        try {
            if (entry || index.has(issue.number)) await handleEntry(issue, entry);
            else if (wish || wishes.has(issue.number)) await handleWish(issue, wish);
        } catch (e) { if (!(e instanceof Refusal)) { log(`Issue ${issue.number}: ${e.stack}`); throw e; } await turnDown(issue, e.message); }
    }
    if (full) for (const map of [index, wishes]) for (const number of [...map.keys()]) if (!all.some(i => i.number === number)) { const gone = map.get(number); map.delete(number); if (gone.key) drop(gone); }
    if (full) for (const map of [state.reports, state.hidden, state.refused, state.wished]) for (const number of Object.keys(map)) if (!all.some(i => i.number === Number(number))) delete map[number];

    state.since = new Date(now).toISOString();
    const write = (path, value) => { const text = JSON.stringify(value, null, 1) + '\n'; if (files.read(path) !== text) files.write(path, text); };
    // Beides steht nur im Verzeichnis, nicht in der Datei des Eintrags. So bleibt die Fassung gleich.
    // Umbenannt, zusammengelegt und gelöscht wird auch bei Einträgen, die dieser Lauf nicht angefasst hat.
    const used = new Map(), usedOn = new Map(), count = (map, key) => { if (key) map.set(key, (map.get(key) ?? 0) + 1); };
    for (const e of index.values()) { e.category = book.end(e.category); e.suggested = book.end(e.suggested); if (e.suggested === e.category) e.suggested = ''; e.systems = [...new Set(e.systems.map(systemBook.shown).filter(Boolean))]; count(used, e.category); for (const s of e.systems) count(usedOn, systemBook.find(s, owner)); }
    state.categories = book.kept(used); state.systems = systemBook.kept(usedOn);
    write('categories.json', { about: 'Alle Kategorien, auch die beim Teilen angelegten. key bleibt gleich. Schreibt nur der Workflow.', categories: book.listed(used) });
    write('systems.json', { about: 'Alle Systeme, auch die beim Teilen angelegten. key bleibt gleich. Schreibt nur der Workflow.', systems: systemBook.listed(usedOn).map(({ words, ...s }) => s) });
    write('index.json', { about: 'Schreibt nur der Workflow. Änderungen von Hand überschreibt der nächste Lauf.', entries: [...index.values()].sort((a, b) => a.issue - b.issue) });
    write('wishes.json', { about: 'Schreibt nur der Workflow. Änderungen von Hand überschreibt der nächste Lauf.', wishes: [...wishes.values()].sort((a, b) => a.issue - b.issue) });
    write('notice.json', { about: 'Ankündigung für die Seite Community in Bastion. until = letzter Tag, leer = ohne Ende. Schreibt nur der Workflow.', ...(state.notice ?? { text: '', at: '', until: '' }) });
    write('state.json', state);
    return { entries: index.size, wishes: wishes.size };

    function names(issue) { return new Set((issue.labels ?? []).map(l => typeof l === 'string' ? l : l.name)); }
    function drop(item) { files.remove(`entries/${item.key}.json`); for (const v of item.versions) files.remove(`versions/${item.key}/${v.number}.json`); }

    async function handleEntry(issue, meta) {
        const labels = names(issue), old = index.get(issue.number), comments = issue.comments > 0 ? await github.comments(issue.number) : [], { works, reports: told } = voices(issue, comments, muted);
        if (issue.state === 'closed') { if (old) { drop(old); index.delete(issue.number); log(`Issue ${issue.number}: entfernt`); } delete state.hidden[issue.number]; delete state.reports[issue.number]; if (meta && !labels.has(Locked)) await clear(issue, comments); return; }
        // Ausgeblendetes ist für niemanden zu bekommen, die Verwaltung sieht es noch. Beim Einblenden behält es seine Nummer.
        if (labels.has(Locked) || muted.has(issue.user.id)) { if (old) { drop(old); index.delete(issue.number); state.hidden[issue.number] = { ...old, versions: old.versions.slice(0, 1) }; log(`Issue ${issue.number}: ausgeblendet`); } return; }
        const up = issue.reactions?.['+1'] ?? 0, reports = await reported(issue, labels, told);
        if (!meta) { if (old) Object.assign(old, { up, works, reports }); refuse('Die Angaben von Bastion am Anfang fehlen. Teile den Eintrag noch einmal aus Bastion.'); }
        if (old) Object.assign(old, { up, works, reports });
        const sentIn = unpack(issue, meta, comments);
        if (!sentIn) { if (now - Date.parse(issue.updated_at) > Hour) refuse('Ein Teil des Inhalts ist nicht angekommen. Teile den Eintrag noch einmal aus Bastion.'); return; }
        // Der Ordner richtet sich allein nach dem Konto, das das Issue angelegt hat.
        const author = issue.user.id; if (!Number.isSafeInteger(author) || author <= 0) refuse('Das Konto ist unbekannt.');
        const plain = clean(sentIn, meta.id), next = clean(adjust(sentIn, comments, owner), meta.id), key = `${author}/${next.id}`;
        const taken = [...index.values()].find(e => e.id === next.id && e.issue !== issue.number); if (taken) refuse(taken.authorId === author ? `Diesen Eintrag gibt es schon in #${taken.issue}.` : 'Diese Kennung gehört schon zum Eintrag von jemand anderem.');
        if (old && old.id !== next.id) refuse('Aus einem Eintrag lässt sich kein anderer machen. Teile ihn neu.');
        if (old && old.kind !== next.kind) refuse('Die Art eines Eintrags lässt sich nicht ändern. Teile ihn neu.');
        // Die Kategorie steht oben im Eintrag, bei Skripten aus der 0.112.0 noch im Inhalt. Leer = keine, auch wenn der Name nicht geht oder die Grenze erreicht ist. Hat der Besitzer des Repositorys die Kategorie bestimmt, gibt es keinen Hinweis mehr.
        // Selbst angelegte Systeme stehen nur im Verzeichnis. In der Datei des Eintrags bleiben die festen, sonst kämen ältere Versionen von Bastion damit nicht zurecht.
        const on = [...new Set((Array.isArray(sentIn.systems) ? sentIn.systems : []).slice(0, 50).map(s => systemBook.find(s, author)).filter(Boolean))].slice(0, MaxSystems);
        const about = { ...next, script: next.kind === 'script' && isObject(next.content.definition) ? block(next.content.definition.script, 200_000) : '' }, over = override(comments, owner)?.category, chosen = typeof over === 'string', category = book.find(chosen ? over : 'category' in sentIn ? sentIn.category : next.kind === 'script' ? next.content.category : '', chosen ? owner : author), suggested = !chosen ? suggest(about, book.live(), category) : '';
        // Empfohlen und geprüft bestimmt nur, wem das Repository gehört. Geprüft gilt dem Inhalt: Schickt der Verfasser einen anderen, fällt es weg.
        const pinned = labels.has(Pinned), approval = ownWord(comments, owner, 'checked');
        const { blocked, risky, risks } = inspect(next, patterns);
        if (blocked.length) { await turnDown(issue, `Darin steht etwas, das nicht öffentlich sein darf:\n${blocked.slice(0, 10).map(b => '- ' + b.replace(/[`<>@#]/g, ' ')).join('\n')}\n\nAlte Fassungen eines Issues bleiben auf GitHub sichtbar. War es echt, ändere das Kennwort oder den Schlüssel.`); await github.blank(issue.number); return; }
        const print = e => sha(JSON.stringify({ ...e, news: '', bastion: '' })), same = print(next), base = print(plain), sent = Hash.test(meta.hash ?? '') ? meta.hash : '';
        if (old && old.same === same) { old.base ??= base; old.sent = sent; Object.assign(old, { systems: on, category, suggested, risky, risks, pinned, checked: old.base === approval?.base ? approval.at : '' }); delete state.refused[issue.number]; await settle(issue, labels, Kinds[next.kind]); return; }
        const hidden = state.hidden[issue.number], back = !old && hidden?.same === same && hidden.key === key ? hidden : null, adjusted = old?.base === base;
        const mine = [...index.values()].filter(e => e.authorId === author), [most, daily] = author === owner ? [OwnerEntries, OwnerVersionsADay] : [MaxEntries, MaxVersionsADay]; if (!old && mine.length >= most) refuse(`Mehr als ${most} Einträge je Konto gehen nicht.`);
        if (!back && !adjusted && mine.flatMap(e => e.versions).filter(v => now - Date.parse(v.at) < Day).length >= daily) refuse(`Mehr als ${daily} neue Fassungen am Tag gehen nicht. Teile ihn morgen noch einmal.`);
        if (adjusted) next.news = 'Angaben angepasst.'; if (back) Object.assign(next, { news: back.news, bastion: back.bastion });
        // Die Nummer läuft auch nach einem Zurückziehen weiter.
        const number = back?.version ?? Math.max(old?.version ?? 0, state.numbers[key] ?? 0) + 1, at = back?.changed ?? new Date(now).toISOString(), text = JSON.stringify({ ...next, version: number }), hash = sha(text);
        files.write(`entries/${key}.json`, text); files.write(`versions/${key}/${number}.json`, text); state.numbers[key] = number; delete state.refused[issue.number]; delete state.hidden[issue.number];
        const versions = [{ number, at, news: next.news, hash, bastion: next.bastion }, ...(old?.versions ?? [])]; for (const v of versions.splice(KeepVersions)) files.remove(`versions/${key}/${v.number}.json`);
        index.set(issue.number, { key, id: next.id, kind: next.kind, name: next.name, description: next.description, vendor: next.vendor, systems: on, tags: next.tags, category, suggested, author: line(issue.user.login, 60), authorId: author, version: number, hash, bastion: next.bastion, news: next.news, issue: issue.number, created: (old ?? back)?.created ?? at, changed: at, up, works, versions, parts: next.parts.map(p => p.kind), reports, sent, risky, risks, pinned, checked: base === approval?.base ? approval.at : '', same, base });
        log(`Issue ${issue.number}: ${next.kind} ${key}, Fassung ${number}`); await settle(issue, labels, Kinds[next.kind]);
    }

    /**
     * Meldet dem Besitzer des Repositorys, was gemeldet wurde, und zählt die offenen Meldungen.
     * Nimmt er das Etikett weg, sind alle bisherigen erledigt. Erwähnt wird er einmal, danach schickt ihm GitHub jeden weiteren Kommentar.
     */
    async function reported(issue, labels, ids) {
        const mark = state.reports[issue.number] ?? { told: 0, done: 0 }; if (mark.told > mark.done && !labels.has(Reported)) mark.done = mark.told;
        const open = ids.filter(id => id > mark.done), last = Math.max(0, ...open);
        if (open.length && last > mark.told) {
            if (mark.told <= mark.done) {
                log(`Issue ${issue.number}: gemeldet`); await github.label(issue.number, Reported); labels.add(Reported);
                await github.comment(issue.number, `${ownerName ? `@${ownerName} ` : ''}Dieser Eintrag wurde gemeldet. Er bleibt sichtbar, bis du entscheidest: im Upload-Tool unter „Verwaltung“ oder hier. Das Etikett „${Locked}“ blendet ihn aus, ohne „${Reported}“ gilt die Meldung als erledigt.`);
            }
            mark.told = last;
        } else if (!open.length && labels.has(Reported)) { await github.unlabel(issue.number, Reported); mark.done = mark.told; }
        if (mark.told) state.reports[issue.number] = mark; return open.length;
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
        if (issue.state === 'closed' && !done || labels.has(Locked) || labels.has(Refused) || muted.has(issue.user.id)) { wishes.delete(issue.number); return; }
        const kind = (meta?.kind ?? old?.kind) === 'bug' ? 'bug' : 'wish', title = line(issue.title.replace(/^\[(?:Wunsch|Fehler)\]\s*/, ''), 200), text = block(issue.body.replace(/^<!--.*?-->\n?/, '').replace(/\n+---\nBastion [^\n]*$/, ''), 4000);
        const block_ = compile(patterns.block); if (`${title}\n${text}`.split('\n').some(l => block_.some(p => p.pattern.test(l)))) { await turnDown(issue, 'Darin steht etwas, das nach einem Kennwort oder Schlüssel aussieht. Alte Fassungen eines Issues bleiben auf GitHub sichtbar. War es echt, ändere es.'); await github.blank(issue.number); await github.close(issue.number); wishes.delete(issue.number); return; }
        const created = Date.parse(issue.created_at);
        if (!old && [...wishes.values()].filter(w => w.authorId === issue.user.id && Math.abs(created - Date.parse(w.created)) < Day).length >= MaxWishesADay) { await turnDown(issue, `Mehr als ${MaxWishesADay} am Tag gehen nicht. Melde es morgen noch einmal.`); await github.close(issue.number); return; }
        wishes.set(issue.number, { issue: issue.number, kind, title, text, state: done ? 'done' : labels.has('geplant') ? 'planned' : 'open', up: issue.reactions?.['+1'] ?? 0, author: line(issue.user.login, 60), authorId: issue.user.id, created: issue.created_at, system: line(meta?.system ?? old?.system, 60), bastion: /^\d[\d.]{0,19}$/.test(meta?.bastion) ? meta.bastion : old?.bastion ?? '' });
        const label = kind === 'bug' ? 'Fehler' : 'Wunsch'; if (!labels.has(label)) await github.label(issue.number, label);
        // Durch die Erwähnung schickt GitHub dem Besitzer eine E-Mail. Nur einmal je Issue, auch wenn es zwischendurch ausgeblendet war.
        if (ownerName && !old && !state.wished[issue.number]) await github.comment(issue.number, `@${ownerName} ${kind === 'bug' ? 'Neuer Fehler gemeldet' : 'Neuer Wunsch'}. Den Stand setzt du in der Verwaltung oder hier mit den Etiketten „geplant“ und „fertig“.`);
        state.wished[issue.number] = 1;
    }

    async function settle(issue, labels, label) { if (!labels.has(label)) await github.label(issue.number, label); if (labels.has(Refused)) await github.unlabel(issue.number, Refused); }
    /** Lehnt ab. Die zuletzt angenommene Fassung bleibt. Zu demselben Inhalt schreibt der Lauf nur einmal. */
    async function turnDown(issue, why) {
        const mark = sha(`${issue.body}\n${why}`).slice(0, 16); if (state.refused[issue.number] === mark) return; state.refused[issue.number] = mark; log(`Issue ${issue.number}: abgelehnt`);
        await github.comment(issue.number, `Nicht angenommen. ${why}`); if (!names(issue).has(Refused)) await github.label(issue.number, Refused);
    }
}
