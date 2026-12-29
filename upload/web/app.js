import * as core from './core.mjs';
import { Problem, download, github, local, stayAlive, wait } from './api.js';

const $ = id => document.getElementById(id), DefaultRepo = 'DerMilderJoghurt/bastion-community';
const app = { version: '', account: null, settings: {}, patterns: null, index: [], items: [], sending: false, stop: false, results: null, mineChosen: new Set(), erased: new Set() };
const many = (n, one, more) => `${n.toLocaleString('de-DE')} ${n === 1 ? one : more}`;
const repoOf = () => app.settings.repo || DefaultRepo;

/** Baut ein Element. Texte kommen immer als Text hinein, nie als HTML. */
function h(tag, props = {}, ...children) {
    const [name, ...classes] = tag.split('.'), e = document.createElement(name); if (classes.length) e.className = classes.join(' ');
    for (const [k, v] of Object.entries(props ?? {})) if (k.startsWith('on')) e.addEventListener(k.slice(2), v); else if (k in e && k !== 'list') e[k] = v; else if (v !== undefined) e.setAttribute(k, v);
    e.append(...children.flat(9).filter(c => c !== null && c !== undefined && c !== false)); return e;
}
const link = (url, text) => h('a', { href: url, target: '_blank', rel: 'noopener noreferrer' }, text);
async function copyText(value) {
    try { await navigator.clipboard.writeText(value); return true; } catch { const area = h('textarea', { value }); $('dialog').append(area); area.select(); const ok = document.execCommand('copy'); area.remove(); return ok; }
}
function notice(text) { $('notice').hidden = !text; $('notice').replaceChildren(...(text ? [h('span', {}, text), h('button.plain', { onclick: () => notice('') }, 'Schließen')] : [])); if (text) $('notice').scrollIntoView({ block: 'nearest' }); }
async function busy(button, work) { const text = button.textContent; button.disabled = true; notice(''); try { return await work(t => { button.textContent = t; }); } catch (e) { report(e); } finally { button.disabled = false; button.textContent = text; } }
function report(e) { if (!(e instanceof Problem)) console.error(e); if (e.status === 401) { app.account = null; head(); } notice(e instanceof Problem ? e.message : 'Das hat nicht geklappt: ' + e.message); }

let saving = Promise.resolve();
const save = () => { saving = saving.then(() => local('settings', 'PUT', app.settings)).catch(report); return saving; };

// ---------- Fenster ----------
/** Zeigt ein Fenster. Es schließt mit Esc und dem Knopf, nicht mit einem Klick daneben, damit keine Eingabe verloren geht. */
function dialog(title, body, foot, narrow = false) {
    const d = $('dialog'); d.className = narrow ? 'narrow' : ''; d.replaceChildren(h('div.box', {}, h('div.top', {}, h('h2.grow', {}, title), h('button', { onclick: () => d.close(), title: 'Schließen' }, '✕')), h('div.body', {}, body), foot && h('div.foot', {}, foot)));
    if (!d.open) d.showModal(); return d;
}
const closeDialog = () => $('dialog').close();
const field = (label, input, note, wide) => h('label.field' + (wide ? '.wide' : ''), {}, h('span', {}, label), input, note && h('small', {}, note));
const text = (value, max, more = {}) => h('input', { value: value ?? '', maxLength: max, ...more });

// ---------- Anmeldung und Repo ----------
function head() { $('repo').textContent = repoOf(); $('account').textContent = app.account ? app.account.login : 'Mit GitHub anmelden'; $('account').className = app.account ? 'chip' : 'chip main'; }

async function signIn() {
    if (app.account) {
        const out = h('button.danger', { onclick: async () => { await local('logout', 'POST'); app.account = null; head(); refresh(); closeDialog(); } }, 'Abmelden');
        dialog('GitHub-Konto', [h('p', {}, 'Angemeldet als ', link(`https://github.com/${app.account.login}`, app.account.login), '. Unter diesem Konto stehen deine Einträge in der Community.'), h('p.muted', {}, 'Zum Wechseln melde dich hier ab und danach neu an.')], out, true); return;
    }
    const token = h('input', { type: 'password', autocomplete: 'off', placeholder: 'github_pat_…' }), box = h('div', {}, h('p.muted', {}, 'Einen Moment …')), problem = h('div'), d = $('dialog');
    const done = async account => { app.account = account; head(); closeDialog(); try { await community(); } catch (e) { report(e); } await refresh(); };
    const byToken = h('button', { onclick: async () => { problem.replaceChildren(); try { await done((await local('login/token', 'POST', { token: token.value })).account); } catch (e) { problem.replaceChildren(h('div.note.bad', {}, e.message)); } } }, 'Mit Token anmelden');
    dialog('Mit GitHub anmelden', [box, problem, h('details', {}, h('summary.muted.small', {}, 'Geht nicht? Mit einem Token anmelden'), h('p.muted.small', {}, 'Nötig ist es nur für ein eigenes Community-Repo ohne die App „Bastion RMM Community“. Der Token braucht dort das Recht „Issues: Read and write“. ', link(`https://github.com/settings/personal-access-tokens/new?name=Bastion%20Community%20Upload&issues=write&target_name=${encodeURIComponent(repoOf().split('/')[0])}`, 'Token auf GitHub anlegen')), h('div.row', {}, h('div.grow', {}, token), byToken))], null, true);
    let run = true; d.addEventListener('close', () => { run = false; }, { once: true });
    try {
        const code = await local('login', 'POST'); let every = code.interval, open = /^https:\/\/github\.com\//.test(code.page) ? code.page : 'https://github.com/login/device';
        const copy = h('button', { onclick: async () => { copy.textContent = await copyText(code.code) ? 'Kopiert' : 'Bitte von Hand kopieren'; } }, 'Code kopieren');
        box.replaceChildren(h('p', {}, 'Öffne die Seite von GitHub und gib dort diesen Code ein:'), h('div.code', {}, code.code), h('div.row', { style: 'margin-top:12px' }, copy, h('button.main', { onclick: () => window.open(open, '_blank', 'noopener') }, 'GitHub öffnen')), h('p.muted.small', {}, 'Danach geht es hier von selbst weiter. Dein Kennwort sieht dieses Programm nie, die Anmeldung liegt verschlüsselt auf diesem Computer.'));
        while (run) { await wait(every * 1000); if (!run) return; const r = await local('login/poll', 'POST'); if (r.account) return await done(r.account); every = r.interval ?? every; }
    } catch (e) { if (run) problem.replaceChildren(h('div.note.bad', {}, e.message)); }
}

/** Liest Verzeichnis und Prüfmuster der Community. */
/** Lädt das Verzeichnis. Was hier gerade gelöscht wurde, steht dort noch bis zum nächsten Abgleich und bleibt draußen. */
async function community() {
    const base = `/repos/${repoOf()}/contents/`, parse = b => JSON.parse(new TextDecoder().decode(b));
    try {
        const [index, patterns] = await Promise.all([github('GET', base + 'index.json', undefined, { raw: true }), app.patterns ? null : github('GET', base + 'check/patterns.json', undefined, { raw: true })]);
        app.index = parse(index).entries.filter(e => !app.erased.has(e.issue)); if (patterns) app.patterns = parse(patterns);
    } catch (e) { if (e instanceof Problem && e.status !== 404) throw e; throw new Problem(`${repoOf()} ist kein Community-Repo von Bastion.`, 404); }
}
const mine = () => app.account ? app.index.filter(e => e.authorId === app.account.id) : [];

function chooseRepo() {
    const input = text(repoOf(), 200, { spellcheck: false }), problem = h('div'), author = text(app.settings.author, 100, { placeholder: 'Leer lassen oder dein Name' });
    const ok = h('button.main', { onclick: () => busy(ok, async () => {
        const at = core.address(input.value); if (at?.kind !== 'repo') { problem.replaceChildren(h('div.note.bad', {}, 'Gib ein Repo an, zum Beispiel ' + DefaultRepo + '.')); return; }
        const before = [app.settings.repo, app.patterns, app.index]; Object.assign(app, { patterns: null }); app.settings.repo = at.repo;
        try { await community(); } catch (e) { [app.settings.repo, app.patterns, app.index] = before; problem.replaceChildren(h('div.note.bad', {}, e.message)); return; }
        app.settings.author = core.line(author.value, 100); await save(); head(); closeDialog(); await refresh();
    }) }, 'Speichern');
    dialog('Einstellungen', [field('Community-Repo', input, 'Dorthin gehen die Skripte.'), h('p'), field('Autor für eigene Dateien', author, 'Steht im Skript selbst ein Autor, gilt der.'), problem], ok, true);
}

// ---------- Laden ----------
const license = l => l?.spdx_id && l.spdx_id !== 'NOASSERTION' ? l.spdx_id : l?.name ?? '';

async function add(sources) {
    let skipped = 0; app.replaced = [];
    for (const { file, bytes, source, from } of sources) {
        const content = bytes && core.decode(bytes); if (!content?.trim()) { skipped++; continue; }
        if (app.items.some(i => i.source.key === source.key)) { app.items = app.items.filter(i => i.source.key !== source.key); app.replaced.push(file); }
        const r = core.read(file, content);
        app.items.push({ uid: crypto.randomUUID(), file, source, chosen: true, fresh: false, original: r.definition.script, name: r.name, description: from ? `${core.block(r.description, core.MaxDescription - from.length - 12)}\n\nQuelle: ${from}`.trim() : r.description, author: r.author || (source.own ? app.settings.author ?? '' : source.owner ?? ''), version: r.version, category: r.category, license: r.license || source.license || '', vendor: '', tags: '', news: '', checks: r.checks, jobs: r.jobs, sure: r.sure, definition: r.definition });
    }
    await refresh(); return skipped;
}

/** Holt mehreres nacheinander, höchstens vier gleichzeitig. */
async function each(list, work) { let next = 0; const out = []; await Promise.all(Array.from({ length: 4 }, async () => { while (next < list.length) { const i = next++; out[i] = await work(list[i], i); } })); return out; }

async function loadLink(value, step) {
    const at = core.address(value); if (!at) throw new Problem('Das ist kein Link, den das Tool versteht. Es gehen ein GitHub-Repo, ein Ordner darin, ein einzelnes Skript und ein Gist, alles mit https.');
    if (at.kind === 'repo') return pickFromRepo(at, step);
    if (at.kind === 'file') {
        const repo = await github('GET', `/repos/${at.repo}`), l = license(repo.license); let last;
        for (const { ref, path } of core.splits(at.rest, 1)) try {
            const bytes = await github('GET', `/repos/${at.repo}/contents/${path.split('/').map(encodeURIComponent).join('/')}?ref=${encodeURIComponent(ref)}`, undefined, { raw: true });
            if (bytes.length > core.MaxFile) throw new Problem('Die Datei ist größer als 1 MB, das ist kein Skript.');
            const skipped = await add([fromRepo(repo, l, path, bytes)]); if (skipped) throw new Problem('Das ist keine Textdatei.'); return;
        } catch (e) { last = e; if (e.status !== 404) throw e; }
        throw last;
    }
    if (at.kind === 'gist') {
        const gist = await github('GET', `/gists/${at.id}`), files = Object.values(gist.files), scripts = files.filter(f => core.Extensions[core.extensionOf(f.filename)]), wanted = scripts.length ? scripts : files.slice(0, 1);
        const list = []; for (const f of wanted) list.push({ file: f.filename, from: gist.html_url, bytes: f.truncated ? (await download(f.raw_url)).bytes : new TextEncoder().encode(f.content), source: { key: `gist:${at.id}/${f.filename}`, label: 'Gist ' + (gist.owner?.login ?? ''), url: gist.html_url, owner: gist.owner?.login ?? '', license: '', free: false, own: gist.owner?.id === app.account?.id } });
        await add(list); return;
    }
    const { bytes, type } = await download(at.url); if (/^text\/html/i.test(type)) throw new Problem('Unter diesem Link liegt eine Webseite, kein Skript. Nimm den Link auf die Datei selbst.');
    const url = new URL(at.url), file = decodeURIComponent(url.pathname.split('/').at(-1)) || url.hostname; if (await add([{ file, bytes, from: at.url, source: { key: 'url:' + at.url, label: url.hostname, url: at.url, license: '', free: false } }])) throw new Problem('Das ist keine Textdatei.');
}
const fromRepo = (repo, l, path, bytes) => { const url = `https://github.com/${repo.full_name}/blob/${encodeURIComponent(repo.default_branch)}/${path.split('/').map(encodeURIComponent).join('/')}`; return { file: path, bytes, from: url, source: { key: `github:${repo.full_name.toLowerCase()}/${path}`, label: repo.full_name, url, owner: repo.owner.login, license: l, free: core.Free.has(l), own: !!app.account && repo.owner.id === app.account.id } }; };

async function pickFromRepo(at, step) {
    const repo = await github('GET', `/repos/${at.repo}`), l = license(repo.license); let tree, folder = '', branch = repo.default_branch, last;
    if (!at.rest.length) tree = await github('GET', `/repos/${at.repo}/git/trees/${encodeURIComponent(branch)}?recursive=1`);
    else { for (const { ref, path } of core.splits([...at.rest, ''], 1)) try { tree = await github('GET', `/repos/${at.repo}/git/trees/${encodeURIComponent(ref)}?recursive=1`); branch = ref; folder = path.replace(/\/$/, ''); break; } catch (e) { last = e; if (e.status !== 404) throw e; } if (!tree) throw last; }
    const files = tree.tree.filter(f => f.type === 'blob' && core.Extensions[core.extensionOf(f.path)] && f.size > 0 && f.size <= core.MaxFile && (!folder || f.path.startsWith(folder + '/')));
    if (!files.length) throw new Problem(`In ${repo.full_name}${folder ? '/' + folder : ''} liegt kein Skript.`);
    const known = new Set(mine().map(e => e.id)); if (app.account) await Promise.all(files.map(async f => { f.known = known.has(await core.idOf(app.account.id, `github:${repo.full_name.toLowerCase()}/${f.path}`)); }));
    const chosen = new Set(files.length === 1 ? files : []), folders = [...new Set(files.map(f => f.path.split('/').slice(0, -1).join('/')))].sort();
    const search = h('input.grow', { type: 'search', placeholder: 'Suchen', oninput: () => draw() }), where = h('select', { onchange: () => draw() }, h('option', { value: '*' }, 'Alle Ordner'), folders.map(f => h('option', { value: f }, f || '(oberste Ebene)'))), table = h('table'), go = h('button.main'), all = h('input', { type: 'checkbox', title: 'Alle gezeigten auswählen' });
    const shown = () => files.filter(f => (where.value === '*' || f.path.split('/').slice(0, -1).join('/') === where.value) && f.path.toLowerCase().includes(search.value.trim().toLowerCase()));
    const total = () => { const list = shown(); all.checked = list.length > 0 && list.every(f => chosen.has(f)); all.indeterminate = !all.checked && list.some(f => chosen.has(f)); go.disabled = !chosen.size; go.textContent = chosen.size ? many(chosen.size, 'Skript übernehmen', 'Skripte übernehmen') : 'Skripte übernehmen'; };
    all.onchange = () => { for (const f of shown()) if (all.checked) chosen.add(f); else chosen.delete(f); draw(); };
    const draw = () => { table.replaceChildren(h('tr', {}, h('th.tight', {}, all), h('th', {}, 'Skript'), h('th.tight', {}, 'Sprache'), h('th.tight', {}, '')), ...shown().map(f => { const box = h('input', { type: 'checkbox', checked: chosen.has(f), 'aria-label': f.path, onchange: () => { if (box.checked) chosen.add(f); else chosen.delete(f); total(); } }); return h('tr', {}, h('td.tight', {}, box), h('td', {}, f.path), h('td.tight', {}, { powershell: 'PowerShell', bash: 'Bash', cmd: 'CMD' }[core.Extensions[core.extensionOf(f.path)]]), h('td.tight', {}, f.known && h('span.badge', {}, 'Schon hochgeladen'))); })); total(); };
    go.onclick = () => busy(go, async say => {
        let done = 0; const list = await each([...chosen], async f => {
            const path = f.path.split('/').map(encodeURIComponent).join('/');
            // Öffentliche Dateien holt das Tool direkt, das zählt nicht gegen die Grenze der Schnittstelle.
            const bytes = repo.private ? await github('GET', `/repos/${repo.full_name}/git/blobs/${f.sha}`, undefined, { raw: true }) : (await download(`https://raw.githubusercontent.com/${repo.full_name}/${branch.split('/').map(encodeURIComponent).join('/')}/${path}`)).bytes;
            say(`${++done} von ${chosen.size} geladen`); return fromRepo(repo, l, f.path, bytes);
        });
        const skipped = await add(list); closeDialog(); if (skipped) notice(`${many(skipped, 'Datei ist', 'Dateien sind')} leer oder kein Text und fehlen in der Liste.`);
    });
    step?.(); draw();
    dialog(repo.full_name, [h('p', { style: 'margin-top:0' }, `${many(files.length, 'Skript', 'Skripte')}, Lizenz: ${l || 'keine angegeben'}. `, licenseNote(l, repo.owner.id === app.account?.id)), tree.truncated && h('div.note.warn', {}, 'Das Repo ist sehr groß, GitHub nennt nicht alle Dateien. Nimm den Link auf einen Ordner darin.'), h('div.row', { style: 'margin-top:12px' }, search, folders.length > 1 && where), h('div.scroll', {}, table)], go);
}
const licenseNote = (l, own) => h('span.muted', {}, own ? 'Das Repo gehört dir.' : core.Free.has(l) ? 'Damit darfst du die Skripte weitergeben.' : 'In der Community steht alles unter CC0. Das geht hier nur, wenn der Urheber es erlaubt.');

async function loadFiles(files) {
    const list = [], bad = []; for (const f of files) if (f.size > core.MaxFile || !core.Extensions[core.extensionOf(f.name)] && !/\.txt$/i.test(f.name)) bad.push(f.name); else list.push({ file: f.name, bytes: new Uint8Array(await f.arrayBuffer()), source: { key: 'file:' + f.name, label: 'Datei', url: '', license: 'CC0-1.0', free: false, own: true, file: true } });
    const skipped = await add(list); if (app.replaced.length) notice(`${app.replaced.slice(0, 5).map(n => `„${n}“`).join(', ')} stand schon in der Liste und wurde ersetzt. Ist es ein anderes Skript, gib der Datei einen eigenen Namen.`); else if (bad.length || skipped) notice(bad.length ? `Kein Skript oder zu groß: ${bad.slice(0, 5).join(', ')}${bad.length > 5 ? ' und weitere' : ''}. Es gehen .ps1, .sh, .cmd und .bat bis 1 MB.` : `${many(skipped, 'Datei ist', 'Dateien sind')} leer oder kein Text.`);
}

// ---------- Liste ----------
/** Bringt alle Skripte auf den Stand der Community: Gibt es sie schon, und was findet die Prüfung? */
async function refresh() {
    for (const i of app.items) {
        const id = app.account ? await core.idOf(app.account.id, i.source.key + (i.fresh ? '|' + i.uid : '')) : i.id ?? await core.idOf(0, i.source.key), known = app.account ? mine().find(e => e.id === id) : null;
        if (i.id !== id || known && !i.known) { i.id = id; i.known = known; if (known && i.seen !== known.key + known.version) { i.seen = known.key + known.version; await adopt(i); } } else i.known = known;
    }
    await each(app.items, judge); draw();
}
/** Was beim letzten Mal zu diesem Eintrag angegeben wurde, gilt weiter. Nur das Skript und seine Eingaben sind neu. */
async function adopt(i) {
    let old; try { old = JSON.parse(new TextDecoder().decode(await github('GET', `/repos/${repoOf()}/contents/entries/${i.known.key}.json`, undefined, { raw: true }))); } catch (e) { if (e.status === 401) throw e; return; }
    const c = old.content ?? {}, d = c.definition ?? {}; Object.assign(i, { name: old.name, description: old.description, vendor: old.vendor, tags: old.tags.join(', '), category: c.category ?? '', author: c.author ?? '', license: c.license ?? '', version: i.version || (c.version ?? ''), checks: !!c.checks, jobs: !!c.jobs });
    if (d.shell === i.definition.shell) i.definition = { ...d, script: i.definition.script, inputs: i.definition.inputs, edition: i.definition.edition === '7' ? '7' : d.edition };
}
async function judge(i) {
    const entry = core.entryOf(i); i.hash = await core.hashOf(entry); i.problem = core.problemOf(i); i.finds = app.patterns ? core.inspect(entry, app.patterns) : { block: [], warn: [], private: [] };
    const sent = app.settings.sent?.[place(i.id)]; i.same = i.known?.sent === i.hash; i.waiting = !i.same && sent?.hash === i.hash && Date.now() - sent.at < 3_600_000;
}
const place = id => `${repoOf().toLowerCase()}|${id}`, blocked = i => i.problem || i.finds.block.length > 0, ready = i => i.chosen && !blocked(i) && !i.same && !i.waiting;
function badge(i) {
    if (i.state) return h('span.badge.' + i.state.kind, { title: i.state.text }, i.state.label);
    if (i.problem) return h('span.badge.bad', { title: i.problem }, 'Angabe fehlt'); if (i.finds.block.length) return h('span.badge.bad', { title: 'Damit lehnt die Community das Skript ab.' }, 'Kennwort gefunden');
    if (i.same) return h('span.badge', {}, 'Schon hochgeladen'); if (i.waiting) return h('span.badge', {}, 'Wird geprüft');
    return i.known ? h('span.badge.new', {}, `Neue Fassung ${i.known.version + 1}`) : h('span.badge.new', {}, 'Neu');
}
const shownItems = () => { const q = $('filter').value.trim().toLowerCase(); return q ? app.items.filter(i => [i.name, i.file, i.author, i.source.label, i.tags].join(' ').toLowerCase().includes(q)) : app.items; };

function draw() {
    const list = shownItems(), chosen = app.items.filter(i => i.chosen); $('list-card').hidden = $('send-card').hidden = !app.items.length;
    $('list-title').textContent = many(app.items.length, 'Skript', 'Skripte') + (chosen.length !== app.items.length ? `, ${chosen.length.toLocaleString('de-DE')} ausgewählt` : ''); $('bulk').disabled = $('remove').disabled = !chosen.length || app.sending;
    const all = h('input', { type: 'checkbox', title: 'Alle gezeigten auswählen', checked: list.length > 0 && list.every(i => i.chosen), disabled: app.sending, onchange: () => { for (const i of list) i.chosen = all.checked; draw(); } });
    $('list').replaceChildren(h('tr', {}, h('th.tight', {}, all), h('th', {}, 'Name'), h('th', {}, 'Autor'), h('th.tight', {}, 'Version'), h('th', {}, 'Quelle'), h('th.tight', {}, 'Hinweise'), h('th.tight', {}, 'Stand'), h('th.tight', {}, '')), ...list.map(i => {
        const box = h('input', { type: 'checkbox', checked: i.chosen, disabled: app.sending, 'aria-label': i.name, onchange: () => { i.chosen = box.checked; draw(); } });
        return h('tr', {}, h('td.tight', {}, box), h('td.long', { title: i.description }, i.name), h('td.long', {}, i.author || h('span.muted', {}, 'keiner')), h('td.tight', {}, i.version), h('td.long', { title: i.source.url || i.file }, i.source.url ? link(i.source.url, i.source.label) : i.file),
            h('td.tight', {}, (i.finds.warn.length > 0 || i.finds.private.length > 0) && h('span.badge.warn', { title: 'Einzelheiten unter „Bearbeiten“' }, many(i.finds.warn.length + i.finds.private.length, 'Hinweis', 'Hinweise'))), h('td.tight', {}, badge(i)), h('td.tight', {}, h('button', { disabled: app.sending, onclick: () => edit([i]) }, 'Bearbeiten')));
    }));
    drawSend();
}

// ---------- Angaben ----------
const Licenses = ['CC0-1.0', 'Unlicense', 'MIT', 'Apache-2.0', 'GPL-3.0', 'BSD-3-Clause'];
const finds = (title, kind, list) => list.length > 0 && h(`div.note.${kind}`, {}, h('strong', {}, title), h('ul.finds', {}, list.slice(0, 12).map(f => h('li', {}, `${f.place}${f.line ? `, Zeile ${f.line}` : ''}: ${f.text} `, f.value && h('code', {}, f.value))), list.length > 12 && h('li', {}, `und ${list.length - 12} weitere`)));
/** Angaben für ein Skript oder für mehrere. Bei mehreren bleibt alles, was leer ist, wie es war. */
function edit(items) {
    const one = items.length === 1 ? items[0] : null, i = one ?? { definition: { platforms: [] } }, keep = one ? '' : 'Bleibt, wie es ist', datalist = h('datalist', { id: 'licenses' }, Licenses.map(l => h('option', { value: l })));
    const f = { name: one && text(i.name, core.MaxName), description: h('textarea', { value: i.description ?? '', maxLength: core.MaxDescription, placeholder: keep }), author: text(i.author, 100, { placeholder: keep }), version: text(i.version, 40, { placeholder: keep || 'zum Beispiel 1.0.0' }), category: text(i.category, 60, { placeholder: keep || 'zum Beispiel Wartung' }), license: text(i.license, 100, { placeholder: keep, list: 'licenses' }), vendor: text(i.vendor, 60, { placeholder: keep || 'zum Beispiel Microsoft' }), tags: text(i.tags, 270, { placeholder: keep || 'mit Komma getrennt' }), news: h('textarea', { value: i.news ?? '', maxLength: core.MaxNews - 60, placeholder: keep }) };
    const use = one ? null : h('select', {}, h('option', { value: '' }, keep), h('option', { value: 'job' }, 'Job'), h('option', { value: 'check' }, 'Check'), h('option', { value: 'both' }, 'Job und Check'));
    const tick = (label, checked, onchange, disabled = false) => { const input = h('input', { type: 'checkbox', checked, disabled, onchange: () => onchange?.(input.checked) }); return { input, view: h('label', {}, input, h('span', {}, label)) }; };
    const job = one && tick('Job', i.jobs), check = one && tick('Check', i.checks), draft = one && { ...i.definition, platforms: [...i.definition.platforms] }, systems = h('div.checks'), edition = one && draft.shell === 'powershell' && h('select', { onchange: () => { draft.edition = edition.value.slice(0, 1); draft.bits = edition.value === '5-32' ? 32 : 64; drawSystems(); } }, h('option', { value: '5-64' }, 'PowerShell 5.1'), h('option', { value: '5-32' }, 'PowerShell 5.1 mit 32 Bit'), h('option', { value: '7-64' }, 'PowerShell 7'));
    if (edition) edition.value = `${draft.edition}-${draft.bits}`;
    const drawSystems = () => systems.replaceChildren(...Object.entries(core.Systems).map(([key, label]) => { const can = core.fits(draft, key); return tick(label, can && draft.platforms.includes(key), on => { draft.platforms = draft.platforms.filter(p => p !== key); if (on) draft.platforms.push(key); }, !can).view; })); if (one) drawSystems();
    const fresh = one && (i.known || i.fresh) && tick('Als eigenen neuen Eintrag hochladen', i.fresh), problem = h('div');
    const ok = h('button.main', { onclick: () => busy(ok, async () => {
        for (const item of items) {
            for (const [key, input] of Object.entries(f)) if (input && (one || input.value.trim())) item[key] = input.value;
            if (use?.value) Object.assign(item, { jobs: use.value !== 'check', checks: use.value !== 'job' }); if (one) Object.assign(item, { jobs: job.input.checked, checks: check.input.checked, definition: { ...draft, platforms: draft.platforms.filter(p => core.fits(draft, p)) } }); item.state = null;
        }
        if (fresh && fresh.input.checked !== i.fresh) i.fresh = fresh.input.checked;
        if (one) { const p = core.problemOf(i); if (p) { problem.replaceChildren(h('div.note.bad', {}, p)); return; } }
        await refresh(); closeDialog();
    }) }, 'Übernehmen');
    dialog(one ? i.name : `Angaben für ${many(items.length, 'Skript', 'Skripte')}`, [
        !one && h('p.muted', { style: 'margin:0 0 12px' }, 'Was du leer lässt, ändert sich nicht.'), one && i.known && h('div.note', { style: 'margin:0 0 12px' }, 'Das gibt es schon von dir: ', link(`https://github.com/${repoOf()}/issues/${i.known.issue}`, i.known.name), `, Fassung ${i.known.version}. Beim Hochladen wird daraus die nächste Fassung.`, h('div.checks', { style: 'margin-top:6px' }, fresh.view)),
        one && !i.known && i.fresh && h('div.checks', { style: 'margin-bottom:12px' }, fresh.view),
        h('div.grid', {}, f.name && field('Name', f.name, '', true), field('Beschreibung', f.description, '', true), field('Autor', f.author, one ? 'In der Liste der Community steht zusätzlich dein GitHub-Konto.' : ''), field('Version', f.version, one ? 'Deine eigene Nummer. Die Community zählt die Fassungen außerdem selbst.' : ''), field('Kategorie', f.category), field('Lizenz des Originals', f.license), field('Hersteller', f.vendor), field('Tags', f.tags, `Höchstens ${core.MaxTags}`),
            one ? h('div.field', {}, h('span', {}, 'Verwendung'), h('div.checks', {}, job.view, check.view)) : field('Verwendung', use), edition && field('Läuft mit', edition), one && h('div.field', {}, h('span', {}, 'Systeme'), systems), field('Was ist neu', f.news, '', true)), datalist, problem,
        one && [!i.sure && h('div.note.warn', {}, 'Die Sprache ist nur vermutet. Gib der Datei eine Endung wie .ps1 und lade sie neu, falls sie nicht stimmt.'), finds('Damit lehnt die Community das Skript ab', 'bad', i.finds.block), finds('Das kann jeder lesen', 'warn', i.finds.private), finds('Darauf weist die Community hin', 'warn', i.finds.warn), i.definition.inputs.length > 0 && [h('h3', {}, 'Eingaben aus dem Skript'), h('p.muted', { style: 'margin:0' }, i.definition.inputs.map(n => n.name + (n.required ? ' (Pflicht)' : '')).join(', '))], h('h3', {}, 'Skript'), h('pre', {}, i.definition.script)],
    ], ok);
}

// ---------- Hochladen ----------
function drawSend() {
    const list = app.items.filter(ready), stuck = app.items.filter(i => i.chosen && blocked(i)).length, card = $('send-card');
    if (app.sending) return;
    const foreign = list.filter(i => !i.source.free && !(i.source.own && !i.source.file)), secrets = list.filter(i => i.finds.private.length), needs = [], again = list.filter(i => i.known).length;
    const accept = (label, ...more) => { const input = h('input', { type: 'checkbox', onchange: () => { go.disabled = !list.length || !needs.every(n => n.checked); } }); needs.push(input); return h('label.check', {}, input, h('span', {}, label, ...more)); };
    const go = h('button.main', { onclick: () => app.account ? send(list) : signIn() }), unfree = [...new Set(foreign.filter(i => !i.source.file).map(i => `${i.source.label} (${i.source.license || 'ohne Lizenz'})`))];
    const minutes = Math.floor((list.length - 1) / 440) * 60 + Math.ceil(((list.length - 1) % 440 + 1) / 40);
    card.replaceChildren(...[h('h2', {}, 'Hochladen nach ', link('https://github.com/' + repoOf(), repoOf())), app.results,
        h('p', {}, list.length ? `${many(list.length, 'Skript wird', 'Skripte werden')} sofort öffentlich, unter der Lizenz CC0.${again ? ` ${again === 1 ? 'Eins davon ist die neue Fassung eines vorhandenen Eintrags.' : `${again.toLocaleString('de-DE')} davon sind neue Fassungen vorhandener Einträge.`}` : ''}${minutes > 1 ? ` Das dauert etwa ${minutes > 90 ? Math.round(minutes / 60) + ' Stunden' : minutes + ' Minuten'}, weil GitHub nur 500 neue Einträge in der Stunde erlaubt.` : ''}` : 'Gerade ist nichts ausgewählt, das sich hochladen lässt.'),
        stuck > 0 && h('div.note.bad', {}, `${many(stuck, 'ausgewähltes Skript bleibt', 'ausgewählte Skripte bleiben')} hier, weil eine Angabe fehlt oder ein Kennwort darin steht.`),
        foreign.length > 0 && accept(foreign.length === 1 ? 'Ich darf dieses Skript veröffentlichen.' : `Ich darf diese ${many(foreign.length, 'Skript', 'Skripte')} veröffentlichen.`, unfree.length > 0 && h('span.muted', {}, ` Die Lizenz erlaubt es nicht von selbst: ${unfree.join(', ')}.`)),
        secrets.length > 0 && accept(`In ${many(secrets.length, 'Skript', 'Skripten')} stehen Adressen oder interne Namen. Die dürfen öffentlich werden.`, ' ', h('button.plain', { onclick: e => { e.preventDefault(); showPrivate(secrets); } }, 'Ansehen')),
        h('div.row', { style: 'margin-top:14px' }, go)].filter(Boolean));
    go.textContent = !app.account ? 'Mit GitHub anmelden' : list.length ? many(list.length, 'Skript hochladen', 'Skripte hochladen') : 'Hochladen'; go.disabled = !list.length || app.account && needs.length > 0;
}
const showPrivate = list => dialog('Das kann jeder lesen', list.map(i => finds(i.name, 'warn', i.finds.private)));

async function send(list) {
    const tellSending = on => local('sending', 'PUT', on).catch(() => { }); app.sending = true; tellSending(true); app.stop = false; app.results = null; const started = Date.now(), errors = []; let done = 0, last = 0;
    const bar = h('progress', { max: list.length, value: 0 }), status = h('p', {}, ''), halt = h('button', { onclick: () => { app.stop = true; halt.disabled = true; halt.textContent = 'Hält an …'; } }, 'Anhalten');
    $('send-card').replaceChildren(h('h2', {}, 'Wird hochgeladen'), h('p', {}, bar), status, h('p.muted.small', {}, 'Lass dieses Fenster offen. Brichst du ab, geht es später an derselben Stelle weiter.'), h('div.row', { style: 'margin-top:12px' }, halt)); draw();
    const say = more => { status.textContent = `${done.toLocaleString('de-DE')} von ${list.length.toLocaleString('de-DE')}${more ? ', ' + more : ''}`; bar.value = done; };
    const onWait = s => { say(`GitHub bremst, weiter in ${s > 90 ? Math.ceil(s / 60) + ' Minuten' : s + ' Sekunden'}`); return !app.stop; };
    try {
        await community();
        for (const i of list) {
            if (app.stop) break;
            i.known = mine().find(e => e.id === i.id) ?? null; if (i.known?.sent === i.hash) { i.same = true; done++; continue; }
            say(i.name);
            try { await sendOne(i, onWait); i.state = { kind: 'new', label: 'Wird geprüft', text: 'Hochgeladen, die Community prüft es gerade.' }; }
            catch (e) { if (e.status === 401 || e.status < 0) throw e; i.state = { kind: 'bad', label: 'Fehlgeschlagen', text: e.message }; errors.push([i, e.message]); if (errors.length >= 5 && errors.length === done + 1) throw new Problem('Die ersten Skripte sind alle fehlgeschlagen, deshalb hält das Tool an. ' + e.message); }
            done++; if (Date.now() - last > 3000) { last = Date.now(); draw(); }
        }
    } catch (e) { if (e.status !== -2) report(e); }
    const sent = list.filter(i => i.state?.kind === 'new'); halt.hidden = true; await save();
    if (sent.length) { bar.removeAttribute('value'); await settle(sent, t => { status.textContent = t; }, started); }
    const good = list.filter(i => i.state?.kind === 'ok'), open = list.filter(i => i.state?.kind === 'new'), bad = list.filter(i => i.state?.kind === 'bad');
    app.results = h('div', {}, good.length > 0 && h('div.note.ok', {}, `${many(good.length, 'Skript steht', 'Skripte stehen')} jetzt in der Community. `, good.length === 1 && link(`https://github.com/${repoOf()}/issues/${good[0].known.issue}`, 'Auf GitHub ansehen')), open.length > 0 && h('div.note', {}, `${many(open.length, 'Skript ist', 'Skripte sind')} hochgeladen, die Prüfung läuft noch. Unter „Meine Einträge“ siehst du später, was angekommen ist.`), bad.length > 0 && h('div.note.bad', {}, h('strong', {}, `${many(bad.length, 'Skript kam', 'Skripte kamen')} nicht durch`), h('ul.finds', {}, bad.slice(0, 20).map(i => h('li', {}, `${i.name}: ${i.state.text}`)), bad.length > 20 && h('li', {}, `und ${bad.length - 20} weitere`))));
    app.sending = false; tellSending(false); for (const i of good) Object.assign(i, { chosen: false, news: '' }); await each(app.items, judge); draw();
}

/** Legt das Issue an oder ändert es. Alte Teile räumt es danach weg. */
async function sendOne(i, onWait) {
    const entry = core.entryOf(i), hash = await core.hashOf(entry), { title, body, pieces, mark } = await core.pack(entry, hash), issues = `/repos/${repoOf()}/issues`, sent = app.settings.sent ??= {}, journal = sent[place(i.id)]; let issue = i.known?.issue ?? journal?.issue;
    const write = async (method, path, content) => { const times = app.settings.times = (app.settings.times ?? []).filter(t => Date.now() - t < 3_600_000); for (let left; (left = core.pause(times, Date.now())) > 0;) { if (left > 5000 && !onWait(Math.ceil(left / 1000)) || app.stop && left > 5000) throw new Problem('Angehalten.', -2); await wait(Math.min(left, 5000)); } times.push(Date.now()); return github(method, path, content, { onWait }); };
    const say = async number => { for (const p of pieces) await write('POST', `${issues}/${number}/comments`, { body: p }); };
    if (issue) try { await say(issue); await write('PATCH', `${issues}/${issue}`, { title, body, state: 'open' }); } catch (e) { if (i.known || e.status !== 404 && e.status !== 410) throw e; issue = 0; }
    // Mit Etikett angelegt, spart es der Prüfung einen eigenen Schritt je Eintrag.
    if (!issue) { issue = (await write('POST', issues, { title, body, labels: ['Skript'] })).number; sent[place(i.id)] = { issue, hash: '', at: Date.now() }; await save(); await say(issue); }
    sent[place(i.id)] = { issue, hash, at: Date.now() }; i.issue = issue; i.hash = hash; await save();
    if (i.known) try { for (const c of await github('GET', `${issues}/${issue}/comments?per_page=100`)) if (c.user?.id === app.account.id && c.body?.startsWith('<!-- bastion:part ') && !(mark && c.body.startsWith(`<!-- bastion:part ${mark} `))) await write('DELETE', `${issues}/comments/${c.id}`); } catch (e) { if (e.status === 401 || e.status < 0) throw e; }
}

/** Wartet, bis die Community geprüft hat. */
async function settle(list, say, started) {
    const until = Date.now() + 240_000; let open = list;
    while (open.length && Date.now() < until) {
        say(`Die Community prüft noch ${many(open.length, 'Skript', 'Skripte')} …`); await wait(8000);
        try {
            await community();
            for (const i of open) { const e = mine().find(x => x.id === i.id); if (e?.sent === i.hash) { i.known = e; i.state = { kind: 'ok', label: 'In der Community', text: `Fassung ${e.version}` }; } }
            open = open.filter(i => i.state.kind === 'new'); if (!open.length) break;
            const refused = new Set((await github('GET', `/repos/${repoOf()}/issues?state=all&labels=abgelehnt&creator=${encodeURIComponent(app.account.login)}&since=${new Date(started - 60_000).toISOString()}&per_page=100`)).map(x => x.number));
            for (const i of open.filter(x => refused.has(x.issue)).slice(0, 20)) {
                const why = (await github('GET', `/repos/${repoOf()}/issues/${i.issue}/comments?per_page=100`)).filter(c => c.user?.login === 'github-actions[bot]' && Date.parse(c.created_at) > started - 60_000).at(-1); if (!why) continue;
                i.state = { kind: 'bad', label: 'Abgelehnt', text: why.body.replace(/^Nicht angenommen\. /, '').split('\n\n')[0] }; delete app.settings.sent[place(i.id)].hash;
            }
            open = open.filter(i => i.state.kind === 'new');
        } catch (e) { if (e.status === 401 || e.status < 0) { report(e); return; } }
    }
    await save();
}

// ---------- Meine Einträge ----------
function drawMine() {
    const q = $('mine-filter').value.trim().toLowerCase(), all = mine().sort((a, b) => a.name.localeCompare(b.name, 'de')), list = all.filter(e => !q || e.name.toLowerCase().includes(q)), chosen = app.mineChosen; for (const n of [...chosen]) if (!all.some(e => e.issue === n)) chosen.delete(n);
    $('mine-title').textContent = app.account ? many(all.length, 'Eintrag', 'Einträge') : 'Meine Einträge'; $('withdraw').disabled = !chosen.size; $('withdraw').textContent = chosen.size ? `${many(chosen.size, 'Eintrag', 'Einträge')} zurückziehen` : 'Zurückziehen';
    if (!list.length) { $('mine').replaceChildren(h('tr', {}, h('td.muted', {}, !app.account ? 'Melde dich an, dann stehen hier deine Einträge.' : all.length ? 'Dazu gibt es keinen Eintrag.' : 'Von diesem Konto gibt es noch keinen Eintrag.'))); return; }
    const every = h('input', { type: 'checkbox', title: 'Alle gezeigten auswählen', checked: list.every(e => chosen.has(e.issue)), onchange: () => { for (const e of list) if (every.checked) chosen.add(e.issue); else chosen.delete(e.issue); drawMine(); } });
    $('mine').replaceChildren(h('tr', {}, h('th.tight', {}, every), h('th', {}, 'Name'), h('th.tight', {}, 'Fassung'), h('th.tight', {}, 'Geändert'), h('th.tight', {}, 'Daumen hoch'), h('th.tight', {}, '')), ...list.map(e => { const box = h('input', { type: 'checkbox', checked: chosen.has(e.issue), 'aria-label': e.name, onchange: () => { if (box.checked) chosen.add(e.issue); else chosen.delete(e.issue); drawMine(); } }); return h('tr', {}, h('td.tight', {}, box), h('td.long', { title: e.description }, e.name), h('td.tight', {}, String(e.version)), h('td.tight', {}, new Date(e.changed).toLocaleDateString('de-DE')), h('td.tight', {}, String(e.up)), h('td.tight', {}, link(`https://github.com/${repoOf()}/issues/${e.issue}`, 'Auf GitHub'))); }));
}
const Emptied = 'Zurückgezogen. Der Inhalt wurde entfernt.';
/** Löscht ein Issue ganz. Erlaubt GitHub das nicht, wird es geschlossen und geleert, dann kommt false zurück. */
async function erase(number, onWait) {
    const issues = `/repos/${repoOf()}/issues`, over = e => { if (e.status !== 404 && e.status !== 410) throw e; return true; };
    try { if ((await github('DELETE', `/${repoOf()}/${number}`, undefined, { onWait, base: '/api/issue' })).deleted) return true; } catch (e) { return over(e); }
    try {
        await github('PATCH', `${issues}/${number}`, { state: 'closed', state_reason: 'not_planned', body: Emptied }, { onWait });
        for (const c of await github('GET', `${issues}/${number}/comments?per_page=100`, undefined, { onWait })) if (c.user?.id === app.account.id && c.body?.startsWith('<!-- bastion:part ')) await github('DELETE', `${issues}/comments/${c.id}`, undefined, { onWait });
        return false;
    } catch (e) { return over(e); }
}
/** Fragt nach und löscht dann der Reihe nach. list = [{ issue, name, id? }] */
function askErase(list, title, text, label) {
    const status = h('p.muted', {}, ''), left = []; const go = h('button.danger', { onclick: () => busy(go, async () => {
        try {
            let done = 0; for (const e of list) {
                if (!await erase(e.issue, s => { status.textContent = `GitHub bremst, weiter in ${s} Sekunden`; return $('dialog').open; })) left.push(e);
                app.erased.add(e.issue); app.index = app.index.filter(x => x.issue !== e.issue); app.mineChosen.delete(e.issue); if (e.id && app.settings.sent) delete app.settings.sent[place(e.id)]; status.textContent = `${++done} von ${list.length}`; if (done < list.length) await wait(1000); if (!$('dialog').open) break;
            }
        } finally { await save(); drawMine(); }
        closeDialog(); await refresh(); leftovers(!left.length);
        if (left.length) dialog('Zurückgezogen, aber nicht gelöscht', [h('p', { style: 'margin-top:0' }, 'GitHub hat das Löschen nicht erlaubt, das darf nur, wem das Community-Repo gehört. Das Issue ist geschlossen und geleert, im Bearbeitungsverlauf zeigt GitHub den alten Inhalt aber weiter. Gehört das Repo dir, lösche es dort von Hand:'), h('ul', {}, left.slice(0, 50).map(e => h('li', {}, link(`https://github.com/${repoOf()}/issues/${e.issue}`, e.name))))], null, true);
    }) }, label);
    dialog(title, [h('p', { style: 'margin-top:0' }, text), status], [h('button', { onclick: closeDialog }, 'Abbrechen'), go], true);
}
function withdraw() {
    const list = mine().filter(e => app.mineChosen.has(e.issue)); if (!list.length) return;
    askErase(list, list.length === 1 ? `„${list[0].name}“ zurückziehen?` : `${many(list.length, 'Eintrag', 'Einträge')} zurückziehen?`, 'Danach findet sie niemand mehr in der Community, und das Issue auf GitHub wird gelöscht. Das lässt sich nicht rückgängig machen. Wer sie schon übernommen hat, behält sie. Frühere Stände der Dateien bleiben im Git-Verlauf des Repos.', 'Zurückziehen');
}
/** Aus Bastion zurückgezogene Einträge stehen noch als geschlossenes Issue da. Löschen kann sie nur der Besitzer des Repos. */
async function leftovers(show = true) {
    $('old').hidden = true; if (!show || !app.account || app.sending) return;
    try {
        const repo = repoOf(), me = app.account.id; if (!(await github('GET', `/repos/${repo}`)).permissions?.admin) return;
        const list = (await github('GET', `/repos/${repo}/issues?state=closed&creator=${encodeURIComponent(app.account.login)}&per_page=100`)).filter(i => i.user?.id === me && !i.pull_request && (i.body === Emptied || i.body?.startsWith('<!-- bastion:entry '))).map(i => ({ issue: i.number, name: i.title }));
        if (!list.length || repo !== repoOf() || app.account?.id !== me) return;
        $('old').replaceChildren(h('span.grow.muted', {}, `${many(list.length, 'zurückgezogener Eintrag steht', 'zurückgezogene Einträge stehen')} auf GitHub noch als geschlossenes Issue.`), h('button.danger', { onclick: () => askErase(list, 'Geschlossene Issues löschen?', 'Das lässt sich nicht rückgängig machen. Hast du sie aus Bastion geteilt, kann Bastion 0.111.0 denselben Eintrag danach nicht noch einmal teilen.', 'Löschen') }, 'Auf GitHub löschen')); $('old').hidden = false;
    } catch (e) { if (e.status === 401) report(e); }
}

// ---------- Start ----------
function tab(name) { $('page-upload').hidden = name !== 'upload'; $('page-mine').hidden = name !== 'mine'; $('tab-upload').classList.toggle('on', name === 'upload'); $('tab-mine').classList.toggle('on', name === 'mine'); if (name === 'mine') drawMine(); }
$('tab-upload').onclick = () => tab('upload'); $('tab-mine').onclick = () => { tab('mine'); if (!app.sending) { community().then(drawMine, report); leftovers(); } };
// Das Ereignis kommt verzögert, da kann schon das nächste Fenster offen sein.
$('dialog').addEventListener('close', () => { if (!$('dialog').open) $('dialog').replaceChildren(); });
$('repo').onclick = () => { if (!app.sending) chooseRepo(); }; $('account').onclick = () => { if (!app.sending) signIn(); };
$('source').onsubmit = e => { e.preventDefault(); if (!$('link').value.trim()) return; busy($('load'), async say => { say('Lädt …'); await loadLink($('link').value); $('link').value = ''; }); };
$('pick').onclick = () => $('files').click(); $('files').onchange = async () => { const files = [...$('files').files]; $('files').value = ''; notice(''); try { await loadFiles(files); } catch (e) { report(e); } };
$('filter').oninput = draw; $('bulk').onclick = () => edit(app.items.filter(i => i.chosen)); $('remove').onclick = () => { app.items = app.items.filter(i => !i.chosen); draw(); };
$('mine-filter').oninput = drawMine; $('mine-refresh').onclick = () => busy($('mine-refresh'), async () => { await community(); drawMine(); }); $('withdraw').onclick = withdraw;
let over = 0; const dragging = e => [...e.dataTransfer?.types ?? []].includes('Files');
addEventListener('dragenter', e => { if (dragging(e)) { e.preventDefault(); over++; $('drop').hidden = app.sending; } }); addEventListener('dragover', e => { if (dragging(e)) e.preventDefault(); }); addEventListener('dragleave', e => { if (dragging(e) && --over <= 0) { over = 0; $('drop').hidden = true; } });
addEventListener('drop', async e => { if (!dragging(e)) return; e.preventDefault(); over = 0; $('drop').hidden = true; if (app.sending) return; notice(''); tab('upload'); try { await loadFiles([...e.dataTransfer.files]); } catch (x) { report(x); } });
addEventListener('beforeunload', e => { if (app.sending) e.preventDefault(); });

try {
    const s = await local('state'); Object.assign(app, { version: s.version, account: s.account, settings: s.settings }); document.title += ' ' + s.version; stayAlive(() => notice('Das Programm läuft nicht mehr. Starte es neu.')); head();
    // Alte Vermerke braucht niemand mehr, sobald der Eintrag im Verzeichnis steht.
    await community(); for (const [k, v] of Object.entries(app.settings.sent ?? {})) if (Date.now() - v.at > 90 * 86_400_000) delete app.settings.sent[k];
} catch (e) { report(e); }
