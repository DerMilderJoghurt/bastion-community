// Liest Skripte und baut daraus Einträge für die Community. Läuft im Fenster des Programms und in den Tests unter Node.
// Spracherkennung, Kopf und Eingaben lesen wie Library/ScriptReader.cs in bastion-rmm, das Format wie Community/ShareFormat.cs.

export const FormatVersion = '0.111.0'; // ab dieser Version gibt es die Community in Bastion
export const MaxScript = 100_000, MaxFile = 1_000_000, MaxName = 100, MaxDescription = 1000, MaxNews = 500, MaxTags = 8;
const MaxItems = 40, MaxValue = 2000, MaxBody = 60_000, MaxPieces = 60;
export const Extensions = { '.ps1': 'powershell', '.sh': 'bash', '.bash': 'bash', '.cmd': 'cmd', '.bat': 'cmd' };
export const Systems = { windows: 'Windows', linux: 'Linux', macos: 'macOS' };

const utf8 = new TextEncoder();
export async function sha(text) { return [...new Uint8Array(await crypto.subtle.digest('SHA-256', utf8.encode(text)))].map(b => b.toString(16).padStart(2, '0')).join(''); }
/** Immer dieselbe Kennung für dieselbe Quelle. So wird aus einem zweiten Hochladen eine neue Fassung. */
export async function idOf(author, source) { const h = await sha(`bastion-upload|${author}|${source}`); return `${h.slice(0, 8)}-${h.slice(8, 12)}-8${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`; }

const cleanText = t => String(t ?? '').replace(/\0/g, '').replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '\uFFFD');
const newlines = t => t.replace(/\r\n|[\r\n\f\u0085\u2028\u2029]/g, '\n');
export const line = (t, max) => [...cleanText(t).replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, ' ').trim()].slice(0, max).join('');
export const block = (t, max) => [...newlines(cleanText(t)).replace(/[^\P{Cc}\n\t]/gu, '').trim()].slice(0, max).join('').trim();
const clip = (t, max) => t.length > max ? t.slice(0, max - 1) + '…' : t;

/** Text einer Datei, auch in UTF-16 oder der alten Windows-Kodierung. null = das ist keine Textdatei. */
export function decode(bytes) {
    let text;
    if (bytes[0] === 0xFF && bytes[1] === 0xFE) text = new TextDecoder('utf-16le').decode(bytes);
    else if (bytes[0] === 0xFE && bytes[1] === 0xFF) text = new TextDecoder('utf-16be').decode(bytes);
    else try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { text = new TextDecoder('windows-1252').decode(bytes); }
    text = text.replace(/^\uFEFF+/, '');
    return text.includes('\0') ? null : newlines(text);
}

export const extensionOf = path => /\.[^./\\]*$/.exec(path)?.[0].toLowerCase() ?? '';
const count = (text, pattern) => (text.match(pattern) ?? []).length;
const PowerShellHint = /\$[A-Za-z_][\w:]*\s*=|\b(?:Get|Set|New|Remove|Write|Start|Stop|Test|Import|Invoke)-[A-Z]\w+|^\s*param\s*\(|\[(?:string|int|switch|cmdletbinding)/gim;
const CmdHint = /^\s*(?:@echo\s+off|rem\s|setlocal|goto\s|::)|%\w+%|%~/gim, BashHint = /^\s*(?:fi|done|esac)\s*$|\$\(|\becho\s|\bif\s+\[|\bapt(?:-get)?\s|\bsystemctl\s|\$\{/gm;

/** Sprache, Fassung von PowerShell und ob das sicher ist. */
export function language(file, text) {
    const first = text.split('\n', 1)[0], shebang = first.startsWith('#!');
    const edition = /^\s*#requires\s+.*(?:-Version\s+[67]|-PSEdition\s+Core)/im.test(text) || shebang && first.includes('pwsh') || /\?\?=?|ForEach-Object\s+-Parallel|\?\.\w/i.test(text) ? '7' : '5';
    const known = Extensions[extensionOf(file)];
    if (known) return { shell: known, edition, sure: true };
    if (shebang && first.includes('pwsh')) return { shell: 'powershell', edition: '7', sure: true };
    if (shebang && first.includes('sh')) return { shell: 'bash', edition, sure: true };
    const ps = count(text, PowerShellHint), cmd = count(text, CmdHint), bash = count(text, BashHint);
    return { shell: cmd > ps && cmd > bash ? 'cmd' : bash > ps ? 'bash' : 'powershell', edition, sure: false };
}

/** „check-drive-space.ps1“ wird zu „Check drive space“. */
export function nameOf(file) {
    const name = file.replaceAll('\\', '/').split('/').at(-1).replace(/\.[^.]*$/, '').replace(/[_-]/g, ' ').trim().replace(/\s+/g, ' ');
    return name ? (name[0].toUpperCase() + name.slice(1)).slice(0, MaxName) : 'Neues Skript';
}

// ---- Kopf ----
const join = text => text.split('\n').map(l => l.trim().replace(/^#+/, '').trim()).filter(Boolean).join(' ');

function help(shell, text) {
    let name = '', about = '', author = '', version = ''; const parameters = new Map();
    const comment = shell === 'powershell' ? /<#([\s\S]*?)#>/.exec(text) : null, section = /^[ \t#]*\.([A-Z]+)[ \t]*([^\n]*)\n([\s\S]*?)(?=^[ \t#]*\.[A-Z]{4,}|(?![\s\S]))/gim;
    const found = comment && comment.index < 4000 ? [...(comment[1] + '\n').matchAll(section)] : [];
    if (found.length) {
        let synopsis = '', description = '';
        for (const [, key, rest, body] of found) switch (key.toUpperCase()) {
            case 'SYNOPSIS': synopsis = join(body); break;
            case 'DESCRIPTION': description = join(body); break;
            case 'PARAMETER': parameters.set(rest.trim().toLowerCase(), join(body)); break;
            case 'NOTES': author = /^\s*(?:Author|Autor)\s*:\s*([^|\n]+)/im.exec(body)?.[1].trim() ?? author; version = /^\s*(?:Script\s*)?Version\s*:\s*v?(\d[\w.+-]*)/im.exec(body)?.[1] ?? version; break;
            case 'VERSION': version = /^\s*v?(\d[\w.+-]*)/.exec(rest || join(body))?.[1] ?? version; break;
        }
        about = description || synopsis;
    } else {
        // Zusammenhängende Kommentare am Anfang.
        const lines = [];
        for (const raw of text.split('\n').slice(0, 40)) {
            const l = raw.trim(), low = l.toLowerCase();
            if (!l && !lines.length || l.startsWith('#!') || low.startsWith('@echo') || low.startsWith('#requires')) continue;
            let c = shell === 'cmd' ? l.startsWith('::') ? l.slice(2) : low.startsWith('rem ') ? l.slice(4) : null : l.startsWith('#') ? l.replace(/^#+/, '') : null;
            if (c === null) break;
            c = c.replace(/^[ \t=\-*#]+|[ \t=\-*#]+$/g, '');
            const p = /^(name|titel|title|beschreibung|description|autor|author|version)\s*:\s*(.+)$/i.exec(c);
            if (p) { const value = p[2].trim(), key = p[1].toLowerCase(); if (/^(name|tit)/.test(key)) name = value; else if (key.startsWith('aut')) author = value; else if (key === 'version') version = value; else about = value; }
            else if (c) lines.push(c);
        }
        about ||= lines.slice(0, 6).join(' ');
    }
    return { name: clip(name, MaxName), text: clip(about, MaxDescription), author: clip(author, 100), version: clip(version, 40), parameters };
}

// ---- Eingaben ----
const Reserved = new Set('PATH PATHEXT HOME USER LOGNAME SHELL IFS ENV BASH_ENV BASHOPTS SHELLOPTS PS4 PROMPT_COMMAND COMSPEC SYSTEMROOT WINDIR TEMP TMP PSMODULEPATH USERPROFILE ARGS INPUT HOST ERROR TRUE FALSE NULL PID PWD MATCHES THIS PSITEM PSCMDLET PSBOUNDPARAMETERS MYINVOCATION EXECUTIONCONTEXT LASTEXITCODE PROFILE PSHOME PSVERSIONTABLE FOREACH SWITCH SENDER EVENT STACKTRACE UID EUID PPID'.split(' '));
const CmdKnown = new Set('PATH TEMP TMP WINDIR SYSTEMROOT SYSTEMDRIVE USERPROFILE USERNAME USERDOMAIN COMPUTERNAME PROGRAMFILES PROGRAMDATA ALLUSERSPROFILE PUBLIC APPDATA LOCALAPPDATA COMSPEC CD DATE TIME RANDOM ERRORLEVEL HOMEDRIVE HOMEPATH LOGONSERVER OS PROCESSOR_ARCHITECTURE NUMBER_OF_PROCESSORS PATHEXT CMDCMDLINE PROGRAMW6432 SESSIONNAME'.split(' '));
const valid = name => /^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(name) && !Reserved.has(name.toUpperCase()) && !/^(BASTION|LD_|DYLD_)/i.test(name);
const Input = (name, type, value = '', required = false, options = []) => ({ name, label: name, type, default: value, required, field: '', hint: '', options });

export function inputs(shell, text, hints = help(shell, text).parameters) {
    const found = [];
    const add = i => {
        if (found.length >= MaxItems || !valid(i.name) || found.some(f => f.name.toLowerCase() === i.name.toLowerCase())) return;
        if (i.type === 'text' && /kennwort|passwor[dt]|secret|token|api_?key|geheim/i.test(i.name)) i = { ...i, type: 'password', default: '' };
        found.push({ ...i, hint: clip(hints.get(i.name.toLowerCase()) ?? '', 300) });
    };
    if (shell === 'bash') {
        for (const m of text.split('\n').filter(l => !l.trimStart().startsWith('#')).join('\n').matchAll(/\$\{([A-Za-z_][A-Za-z0-9_]*):?([-?])([^{}]*)\}/g)) {
            let value = m[2] === '-' ? m[3].replace(/^["']+|["']+$/g, '') : ''; if (/[$`]/.test(value)) value = '';
            add(Input(m[1], /^\s*[-+]?(\d+(\.\d*)?|\.\d+)\s*$/.test(value) ? 'number' : 'text', value, m[2] === '?'));
        }
    } else if (shell === 'cmd') {
        const own = new Set([...text.matchAll(/\bset\s+(?:\/[ap]\s+)?"?([A-Za-z_][A-Za-z0-9_]*)\s*=/gi)].map(m => m[1].toUpperCase()));
        for (const m of text.matchAll(/%([A-Za-z_][A-Za-z0-9_]*)%/g)) if (!own.has(m[1].toUpperCase()) && !CmdKnown.has(m[1].toUpperCase())) add(Input(m[1], 'text'));
    } else for (const part of paramBlock(text)) { const i = parameter(part); if (i) add(i); }
    return found;
}

/** Überspringt einen Kommentar oder eine Zeichenkette und gibt die neue Stelle zurück. */
function skip(text, at) {
    const to = (what, more) => { const e = text.indexOf(what, at); return e < 0 ? text.length : e + more; };
    if (text.startsWith('<#', at)) return to('#>', 2);
    if (text[at] === '#') return to('\n', 0);
    const quote = text[at]; if (quote !== "'" && quote !== '"') return at;
    for (at++; at < text.length;) {
        if (quote === '"' && text[at] === '`') { at += 2; continue; }
        if (text[at] === quote) { if (text[at + 1] === quote) { at += 2; continue; } at++; break; }
        at++;
    }
    return Math.min(at, text.length);
}

/** Teile des param-Blocks am Anfang eines PowerShell-Skripts, an den Kommas getrennt und ohne Kommentare. */
export function paramBlock(text) {
    let at = 0;
    while (at < text.length) {
        if (/\s/.test(text[at])) { at++; continue; }
        const next = skip(text, at); if (next !== at) { at = next; continue; }
        if (text[at] === '[') { let depth = 0; do { const n = skip(text, at); if (n !== at) { at = n; continue; } depth += text[at] === '[' ? 1 : text[at] === ']' ? -1 : 0; at++; } while (at < text.length && depth > 0); continue; }
        if (/^using $/i.test(text.slice(at, at + 6))) { const n = text.indexOf('\n', at); at = n < 0 ? text.length : n; continue; }
        break;
    }
    if (text.slice(at, at + 5).toLowerCase() !== 'param') return [];
    at += 5; while (at < text.length && /\s/.test(text[at])) at++;
    if (text[at++] !== '(') return [];
    const parts = []; let level = 0, part = '';
    while (at < text.length) {
        const next = skip(text, at);
        if (next !== at) { if (text[at] === "'" || text[at] === '"') part += text.slice(at, next); at = next; continue; }
        const c = text[at++];
        if ('([{'.includes(c)) level++;
        else if (')]}'.includes(c)) { if (level === 0) return [...parts, part].map(p => p.trim()).filter(Boolean); level--; }
        if (c === ',' && level === 0) { parts.push(part); part = ''; } else part += c;
    }
    return [];
}

const Numbers = new Set(['int', 'int32', 'int64', 'long', 'double', 'decimal', 'float', 'single', 'uint32', 'uint16', 'byte']);
const unquote = m => m[1] !== undefined ? m[1].replaceAll("''", "'") : m[2];
function parameter(part) {
    const m = /^([\s\S]*?)\$([A-Za-z_]\w*)\s*(?:=\s*([\s\S]*))?$/.exec(part); if (!m) return null;
    const before = m[1], value = (m[3] ?? '').trim(), types = [...before.matchAll(/\[\s*([\w.[\]]+)\s*\]/g)].map(t => t[1].toLowerCase().replaceAll('system.', '')), has = (...names) => types.some(t => names.includes(t));
    const quoted = /'((?:[^']|'')*)'|"([^"$`]*)"/g, set = /ValidateSet\s*\(([^)]*)\)/i.exec(before), options = set ? [...set[1].matchAll(quoted)].map(unquote) : [];
    const type = options.length ? 'choice' : types.some(t => Numbers.has(t)) ? 'number' : has('switch', 'bool', 'boolean') ? 'bool' : has('datetime') ? 'date' : has('securestring', 'security.securestring') ? 'password' : 'text';
    quoted.lastIndex = 0; const q = quoted.exec(value);
    const plain = q && q[0].length === value.length ? unquote(q) : /^\$true$/i.test(value) ? 'true' : /^\$false$/i.test(value) ? 'false' : /^-?\d+(\.\d+)?$/.test(value) ? value : '';
    return Input(m[2], type, preset(type, plain, options), /\bMandatory\b(?!\s*=\s*\$false)/i.test(before), options);
}
/** Vorgabe so, wie Bastion sie speichert. Was nicht passt, fällt weg. */
function preset(type, raw, options) {
    const text = raw.trim(); if (!text || text.length > MaxValue || type === 'password') return '';
    switch (type) {
        case 'number': return /^-?\d+(\.\d+)?$/.test(text) ? text : '';
        case 'date': return /^\d{4}-\d\d-\d\d$/.test(text) ? text : '';
        case 'bool': return /^(true|ja|1|yes|on|\$true)$/i.test(text) ? 'true' : /^(false|nein|0|no|off|\$false)$/i.test(text) ? 'false' : '';
        case 'choice': return options.find(o => o.toLowerCase() === text.toLowerCase()) ?? '';
        default: return text;
    }
}

// ---- Angaben für Bastion in der Datei ----
const Defaults = { shell: 'powershell', edition: '5', bits: 64, seconds: 300, user: false, platforms: ['windows'], ok: 0, warning: 2, bad: 1, script: '', inputs: [], outputs: [], mask: [], view: [] };
const NoHeal = { enabled: false, shell: 'powershell', code: '', on: 'bad', max: 2, hours: 24, recheck: 2, alarmNow: false };
function meta(text) {
    const lines = text.split('\n'), bare = l => { const t = l.trimStart(); return /^rem /i.test(t) ? t.slice(4) : t.startsWith('#') ? t.slice(1) : t; };
    const from = lines.slice(0, 3).findIndex(l => bare(l).trim() === 'bastion-script-begin'); if (from < 0) return null;
    const to = lines.findIndex((l, i) => i >= from && bare(l).trim() === 'bastion-script-end'); if (to < 0) return null;
    try { const m = JSON.parse(lines.slice(from + 1, to).map(bare).join('\n')); return m?.name && m.definition ? { ...m, body: [...lines.slice(0, from), ...lines.slice(to + 1)].join('\n') } : null; } catch { return null; }
}

/** Liest eine Skriptdatei. */
export function read(file, source) {
    const text = newlines(cleanText(source)).replace(/^\uFEFF+/, ''), m = meta(text);
    if (m) {
        const d = { ...Defaults, ...Object.fromEntries(Object.entries(m.definition).filter(([k, v]) => k in Defaults && v !== null)), script: m.body.trimEnd() };
        // Eigene Felder und Kennwörter gehören zu einem bestimmten Bastion.
        d.inputs = d.inputs.map(i => ({ ...i, field: '', default: i.type === 'password' ? '' : i.default ?? '' })); d.outputs = d.outputs.map(o => ({ ...o, field: '' }));
        return { name: m.name, description: m.description ?? '', author: m.author ?? '', version: '', category: m.category ?? '', license: m.license ?? '', checks: !!m.checks, jobs: m.jobs !== false, sure: true, definition: d };
    }
    const { shell, edition, sure } = language(file, text), h = help(shell, text);
    return { name: h.name || nameOf(file), description: h.text, author: h.author, version: h.version, category: '', license: '', checks: false, jobs: true, sure,
        definition: { ...Defaults, shell, edition: shell === 'powershell' ? edition : '5', script: text.trimEnd(), inputs: inputs(shell, text, h.parameters), platforms: shell === 'bash' ? ['linux', 'macos'] : ['windows'] } };
}
/** Wo das Skript überhaupt laufen kann. */
export const fits = (d, system) => system === 'windows' ? d.shell !== 'bash' : d.shell === 'bash' || d.shell === 'powershell' && d.edition === '7' && d.bits === 64;

// ---- Eintrag ----
/** Baut aus den Angaben den Eintrag, wie Bastion ihn teilt. */
export function entryOf(item) {
    const d = item.definition, platforms = Object.keys(Systems).filter(s => d.platforms.includes(s) && fits(d, s)), version = line(item.version, 40);
    return {
        format: 'bastion-community', schema: 1, id: item.id, kind: 'script', name: line(item.name, MaxName), description: block(item.description, MaxDescription), vendor: line(item.vendor, 60), systems: platforms, tags: tagsOf(item.tags),
        // Die laufende Nummer vergibt die Community. Die eigene Version steht im Inhalt und unter „Was ist neu“.
        news: block([version && `Version ${version}`, item.news].filter(Boolean).join('\n'), MaxNews), bastion: FormatVersion,
        content: { key: item.id, category: line(item.category, 60), author: line(item.author, 100), license: line(item.license, 100), ...(version && { version }), checks: !!item.checks, jobs: !!item.jobs, definition: { ...d, script: newlines(cleanText(d.script)).trimEnd(), platforms, heal: NoHeal } },
        parts: [],
    };
}
export const tagsOf = text => { const seen = new Set(); return (Array.isArray(text) ? text : String(text ?? '').split(',')).map(t => line(t, 30)).filter(t => t && !seen.has(t.toLowerCase()) && seen.add(t.toLowerCase())).slice(0, MaxTags); };
/** Was vor dem Hochladen fehlt, als Satz. */
export function problemOf(item) {
    const e = entryOf(item), s = e.content.definition.script;
    return !e.name ? 'Der Name fehlt.' : !s.trim() ? 'Das Skript ist leer.' : s.length > MaxScript ? `Das Skript ist zu lang, mehr als ${MaxScript.toLocaleString('de-DE')} Zeichen nimmt Bastion nicht.` : !e.systems.length ? 'Wähle mindestens ein System, auf dem das Skript läuft.' : !e.content.checks && !e.content.jobs ? 'Wähle Job, Check oder beides.' : '';
}
/** Prüfsumme über alles, was zählt. „Was ist neu“ gehört nicht dazu. */
export const hashOf = entry => sha(JSON.stringify({ ...entry, news: '', bastion: '' }));

async function gzip(text) {
    const packed = new Uint8Array(await new Response(new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer());
    let raw = ''; for (let i = 0; i < packed.length; i += 0x8000) raw += String.fromCharCode(...packed.subarray(i, i + 0x8000)); return btoa(raw);
}
/** Text des Issues. Passt der Inhalt nicht hinein, kommt er gepackt in eigene Kommentare. */
export async function pack(entry, hash) {
    // Ein Gravis könnte den Rahmen beenden, die beiden Zeilentrenner die Zeile.
    const json = JSON.stringify(entry).replace(/[`\u2028\u2029]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
    const head = (parts, mark) => `<!-- bastion:entry ${JSON.stringify({ id: entry.id, kind: entry.kind, hash, parts, mark })} -->\nDiesen Eintrag hat das Upload-Tool für Bastion RMM angelegt. Änderungen gehen dort.\n\n`, title = `[Skript] ${entry.name}`;
    if (json.length <= MaxBody - 1000) return { title, body: `${head(0, '')}<!-- bastion:content -->\n\`\`\`\`\`\`json\n${json}\n\`\`\`\`\`\`\n`, pieces: [], mark: '' };
    const text = await gzip(json), chunks = text.match(new RegExp(`.{1,${MaxBody}}`, 'g')), mark = (await sha(text)).slice(0, 8);
    if (chunks.length > MaxPieces) throw new Error('Der Eintrag ist zu groß.');
    return { title, body: `${head(chunks.length, mark)}Der Inhalt steht gepackt in ${chunks.length} Kommentaren.\n`, pieces: chunks.map((p, i) => `<!-- bastion:part ${mark} ${i + 1}/${chunks.length} -->\n\`\`\`\n${p}\n\`\`\`\n`), mark };
}

// ---- Prüfung ----
const SecretKey = /(?:kennwort|passwor[dt]|passphrase|secret|token|api_?key|community)$/i;
function* texts(node, path = '') {
    if (Array.isArray(node)) for (const [i, x] of node.entries()) yield* texts(x, `${path} ${i + 1}`);
    else if (node && typeof node === 'object') for (const [k, v] of Object.entries(node)) yield* texts(v, path ? `${path} › ${k}` : k);
    else if (typeof node === 'string') yield [path, node];
}
const Places = { name: 'Name', description: 'Beschreibung', news: 'Was ist neu', 'content › definition › script': 'Skript', 'content › author': 'Autor', 'content › category': 'Kategorie', 'content › license': 'Lizenz', 'content › version': 'Version' };
const placeOf = path => Places[path] ?? (path.startsWith('tags') ? 'Tags' : path.includes('› inputs') ? 'Eingaben' : path);
const Private = [
    [/(?<![\d.])(?:10\.\d{1,3}|192\.168|172\.(?:1[6-9]|2\d|3[01])|169\.254|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7]))\.\d{1,3}\.\d{1,3}(?![\d.])/g, 'interne Adresse'], [/\\\\[\w.-]+\\[\w$.-]+/g, 'Freigabe'],
    [/\b[\w-]+(?:\.[\w-]+)*\.(?:local|lan|intern|internal|home|corp)\b/gi, 'interner Name'], [/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, 'E-Mail-Adresse'],
];
/**
 * Dieselbe Prüfung wie in der Community (check/community.mjs) mit denselben Mustern.
 * block = damit lehnt sie den Eintrag ab, warn = gefährliche Befehle, private = sieht jeder, sobald es oben ist.
 */
export function inspect(entry, patterns) {
    const compile = list => list.map(p => [new RegExp(p.pattern, p.ignoreCase ? 'i' : ''), p.text]), blocks = compile(patterns.block), warns = compile(patterns.warn), out = { block: [], warn: [], private: [] };
    for (const [path, text] of texts({ name: entry.name, description: entry.description, news: entry.news, tags: entry.tags, content: entry.content })) {
        const place = placeOf(path), lines = text.split('\n');
        if (SecretKey.test(path.split(' › ').at(-1)) && text.length > 2 && !['true', 'false', 'null'].includes(text) && !text.includes('{') && !text.startsWith('$')) out.block.push({ place, line: 0, text: 'sieht nach Kennwort oder Schlüssel aus', value: '' });
        lines.forEach((l, i) => {
            const at = { place, line: lines.length > 1 ? i + 1 : 0, value: l.trim().slice(0, 160) };
            const hit = blocks.find(([p]) => p.test(l)); if (hit) out.block.push({ ...at, text: hit[1] });
            for (const [p, t] of warns) if (p.test(l)) out.warn.push({ ...at, text: t });
            for (const [p, t] of Private) for (const m of l.matchAll(p)) out.private.push({ ...at, text: t, value: m[0] });
        });
    }
    for (const k in out) out[k] = out[k].slice(0, 100);
    return out;
}

// ---- Quellen ----
/** Lizenzen, die kein Nennen des Urhebers verlangen und damit zu CC0 passen. */
export const Free = new Set(['CC0-1.0', 'Unlicense', '0BSD', 'MIT-0', 'WTFPL']);
const Slug = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/, Name = /^[A-Za-z0-9._-]{1,100}$/;
/** Versteht ein Repository, einen Ordner, eine Datei, einen Gist und jeden anderen https-Link auf ein Skript. */
export function address(input) {
    let text = String(input ?? '').trim().replace(/^<|>$/g, ''); if (!text) return null;
    if (/^[\w-]+\/[\w.-]+$/.test(text)) text = 'https://github.com/' + text;
    else if (/^(?:www\.)?(?:github\.com|raw\.githubusercontent\.com|gist\.github\.com)\//i.test(text)) text = 'https://' + text;
    let url; try { url = new URL(text); } catch { return null; }
    if (url.protocol !== 'https:' || url.username || url.password) return null;
    let parts; try { parts = url.pathname.split('/').filter(Boolean).map(decodeURIComponent); } catch { return null; }
    if (parts.some(p => p === '.' || p === '..')) return null;
    const host = url.hostname.toLowerCase().replace(/^www\./, ''), repo = () => { const name = (parts[1] ?? '').replace(/\.git$/i, ''); return Slug.test(parts[0] ?? '') && Name.test(name) ? `${parts[0]}/${name}` : null; };
    if (host === 'github.com') {
        const r = repo(); if (!r) return null;
        if (parts.length === 2) return { kind: 'repo', repo: r, rest: [] };
        if (parts[2] === 'tree' && parts[3]) return { kind: 'repo', repo: r, rest: parts.slice(3) };
        if ((parts[2] === 'blob' || parts[2] === 'raw') && parts[4]) return { kind: 'file', repo: r, rest: refs(parts.slice(3)) };
        return parts[2] === 'releases' && parts[3] === 'download' ? { kind: 'url', url: url.href } : null;
    }
    if (host === 'raw.githubusercontent.com') { const r = repo(); return r && parts[3] ? { kind: 'file', repo: r, rest: refs(parts.slice(2)) } : null; }
    if (host === 'gist.github.com') { const id = parts.find(p => /^[0-9a-f]{20,40}$/i.test(p)); return id ? { kind: 'gist', id } : null; }
    return { kind: 'url', url: url.href };
}
const refs = parts => parts[0] === 'refs' && parts[1] === 'heads' && parts[3] ? parts.slice(2) : parts;
/** Ein Branch darf Schrägstriche haben. Alle Aufteilungen, die wahrscheinlichste zuerst. */
export const splits = (rest, least) => Array.from({ length: Math.min(4, rest.length - least) }, (_, i) => ({ ref: rest.slice(0, i + 1).join('/'), path: rest.slice(i + 1).join('/') }));

/** Abstand bis zum nächsten Schreiben. GitHub erlaubt 80 in der Minute und 500 in der Stunde, das Tool bleibt darunter. */
export function pause(times, now) {
    const gap = (list, max, span) => list.length >= max ? list[list.length - max] + span - now : 0, hour = times.filter(t => now - t < 3_600_000), minute = hour.filter(t => now - t < 60_000);
    return Math.max(0, gap(hour, 440, 3_600_000), gap(minute, 40, 60_000), hour.length ? hour.at(-1) + 1200 - now : 0);
}
