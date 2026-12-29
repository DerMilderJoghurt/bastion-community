import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import * as core from '../web/core.mjs';
import { run } from '../../check/community.mjs';

const patterns = JSON.parse(readFileSync(new URL('../../check/patterns.json', import.meta.url), 'utf8')), utf8 = t => new TextEncoder().encode(t);
const item = async (file, text, more = {}) => ({ ...core.read(file, text), id: await core.idOf(101, file), vendor: '', tags: '', news: '', ...more });
const Script = `<#
.SYNOPSIS
  Kurz
.DESCRIPTION
  Räumt den
  Ordner auf.
.PARAMETER Modus
  Wie gründlich
.NOTES
  Author: Erika Beispiel | License: CC0
  Version: 1.4.2
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory)][ValidateSet('Schnell','Langsam')][string]$Modus = 'schnell', # a, b
  [Parameter(Mandatory=$false)][int]$Tage = 30, [switch]$Still, [string]$Kennwort = "abc", [string]$Path = 'x'
)
"fertig"`;

test('Kopf und Eingaben aus dem Skript', async () => {
    const r = core.read('auf-raeumen.ps1', Script); assert.deepEqual([r.name, r.description, r.author, r.version], ['Auf raeumen', 'Räumt den Ordner auf.', 'Erika Beispiel', '1.4.2']);
    assert.deepEqual(r.definition.inputs.map(i => [i.name, i.type, i.default, i.required, i.hint]), [['Modus', 'choice', 'Schnell', true, 'Wie gründlich'], ['Tage', 'number', '30', false, ''], ['Still', 'bool', '', false, ''], ['Kennwort', 'password', '', false, '']]);
});
test('Sprache und Kodierung', () => {
    assert.equal(core.read('a.sh', '#!/bin/sh\necho 1').definition.shell, 'bash'); assert.equal(core.read('a.ps1', '#requires -Version 7.2\n1').definition.edition, '7'); assert.equal(core.read('a.bat', 'echo %ZIEL%').definition.inputs[0].name, 'ZIEL');
    assert.equal(core.decode(new Uint8Array([0xFF, 0xFE, 0x41, 0, 0xE4, 0])), 'Aä'); assert.equal(core.decode(new Uint8Array([0x41, 0xE4, 13, 10])), 'Aä\n'); assert.equal(core.decode(utf8('\uFEFFx')), 'x'); assert.equal(core.decode(new Uint8Array([0x50, 0, 1])), null);
});
test('Links', () => {
    const k = u => { const a = core.address(u); return a && [a.kind, a.repo ?? a.id ?? a.url, a.rest?.join('/')]; }, r = 'fleschutz/PowerShell';
    assert.deepEqual(k('https://github.com/fleschutz/PowerShell'), ['repo', r, '']); assert.deepEqual(k('github.com/fleschutz/PowerShell.git'), ['repo', r, '']); assert.deepEqual(k('fleschutz/PowerShell'), ['repo', r, '']); assert.deepEqual(k('https://github.com/fleschutz/PowerShell/tree/main/scripts'), ['repo', r, 'main/scripts']);
    assert.deepEqual(k('https://github.com/fleschutz/PowerShell/blob/main/scripts/brew-coffee.ps1'), ['file', r, 'main/scripts/brew-coffee.ps1']); assert.deepEqual(k('https://raw.githubusercontent.com/fleschutz/PowerShell/refs/heads/main/a.ps1'), ['file', r, 'main/a.ps1']); assert.equal(k('https://example.org/a.ps1')[0], 'url');
    for (const bad of ['', 'http://example.org/a.ps1', 'https://a:b@example.org/x', 'https://github.com/a', 'https://github.com/a/b/issues/1', 'file:///etc/passwd', 'javascript:1']) assert.equal(k(bad), null, bad);
    assert.deepEqual(core.splits(['a', 'b', 'c.ps1'], 1), [{ ref: 'a', path: 'b/c.ps1' }, { ref: 'a/b', path: 'c.ps1' }]);
});
test('Die Community nimmt an, was das Tool schickt', async () => {
    const issues = [], comments = new Map(), store = new Map(), user = { id: 101, login: 'anna' };
    const add = async i => { const e = core.entryOf(i), hash = await core.hashOf(e), p = await core.pack(e, hash), number = issues.length + 1; issues.push({ number, user, title: p.title, body: p.body, state: 'open', labels: [], comments: p.pieces.length, created_at: new Date().toISOString(), updated_at: new Date().toISOString() }); comments.set(number, p.pieces.map(body => ({ user, body }))); return [e, hash, p]; };
    const [first, hash] = await add(await item('auf-raeumen.ps1', Script + '\n"`` \u2028 <!-- --> ``````"', { version: '2.0', news: 'Schneller', tags: 'a, B, a', author: 'Ich' })), noise = Array.from({ length: 4000 }, (_, i) => Math.sin(i).toString(36) + Math.cos(i).toString(36)).join('\n'), [big, , packed] = await add(await item('lang.ps1', noise.slice(0, 99_000)));
    assert.ok(packed.pieces.length > 0 && packed.pieces.every(p => p.length < 65_000)); await run({ patterns, log: () => { }, files: { read: p => store.get(p) ?? null, write: (p, t) => store.set(p, t), remove: p => store.delete(p) }, github: { issues: async () => issues, comments: async n => comments.get(n), label: async () => { }, comment: async (n, t) => assert.fail(t) } });
    const index = JSON.parse(store.get('index.json')).entries, back = JSON.parse(store.get(`entries/${index[0].key}.json`)); assert.equal(index.length, 2); assert.equal(index[0].sent, hash); assert.equal(back.news, 'Version 2.0\nSchneller'); assert.deepEqual(back.tags, ['a', 'B']); assert.deepEqual(back.content, JSON.parse(JSON.stringify(first.content))); assert.equal(back.content.author, 'Ich'); assert.equal(back.content.version, '2.0');
    assert.equal(JSON.parse(store.get(`entries/${index[1].key}.json`)).content.definition.script, big.content.definition.script);
});
test('Prüfung vor dem Hochladen', async () => {
    const look = async t => { const f = core.inspect(core.entryOf(await item('x.ps1', t)), patterns); return [f.block.length, f.warn.length, f.private.length]; };
    assert.deepEqual(await look("$password = 'Sommer2026'"), [1, 0, 0]); assert.deepEqual(await look('iex $a'), [0, 1, 0]); assert.deepEqual(await look('ping 192.168.0.10\n\\\\srv\\daten'), [0, 0, 2]); assert.deepEqual(await look('ping 8.8.8.8 # 1.10.2.3.4'), [0, 0, 0]);
    assert.match(core.problemOf(await item('x.ps1', ' ')), /leer/); assert.match(core.problemOf(await item('x.ps1', '1', { jobs: false })), /Job/); assert.match(core.problemOf(await item('x.ps1', 'x'.repeat(100_001))), /zu lang/);
});
test('Angaben für ein fremdes Bastion fallen weg', () => {
    const r = core.read('x.ps1', `# bastion-script-begin\n# ${JSON.stringify({ key: 'k', name: 'Mein Skript', author: 'A', checks: true, definition: { shell: 'powershell', inputs: [{ name: 'P', type: 'password', default: 'geheim', field: 'f' }], heal: { enabled: true, code: 'x' } } })}\n# bastion-script-end\nGet-Date`);
    assert.equal(r.name, 'Mein Skript'); assert.equal(r.definition.script, 'Get-Date'); assert.deepEqual([r.definition.inputs[0].default, r.definition.inputs[0].field], ['', '']); assert.ok(!('heal' in r.definition));
});
test('Tempo bleibt unter den Grenzen von GitHub', () => {
    let now = 0; const times = []; for (let i = 0; i < 1000; i++) { for (let p; (p = core.pause(times, now)) > 0;) now += p; times.push(now); }
    for (const [span, max] of [[60_000, 80], [3_600_000, 500]]) for (let i = max; i < times.length; i++) assert.ok(times[i] - times[i - max] >= span);
    assert.ok(times[439] < 12 * 60_000);
});
