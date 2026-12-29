// Prüft das echte Fenster der Mac-App gegen ein nachgebautes GitHub: TAGS=dev ./build.sh, App auspacken, node test/mac.mjs <App> [Bild]
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fakeGitHub } from './github.mjs';

const [app, picture] = process.argv.slice(2), work = mkdtempSync(join(tmpdir(), 'mac-')), source = join(work, 'repo'); mkdirSync(join(source, 'scripts'), { recursive: true });
const put = (name, text) => { writeFileSync(join(work, name), text); return join(work, name); }, pause = ms => new Promise(go => setTimeout(go, ms));
for (const n of ['eins', 'zwei', 'drei', 'vier']) put(`repo/scripts/${n}.ps1`, `# Skript ${n}\nGet-Date`);
const gh = await fakeGitHub({ source }), timer = setInterval(() => gh.check(true), 1500);
const signOut = () => { try { execFileSync('security', ['delete-generic-password', '-s', 'rmm.bastion.community-upload'], { stdio: 'ignore' }); } catch { /* nicht angemeldet */ } }; signOut();
const child = spawn(join(app, 'Contents/MacOS/bastion-community-upload'), { stdio: ['pipe', 'pipe', 'inherit'], env: { ...process.env, REAL_WINDOW: '1', FAKE_GITHUB: gh.url, PICK: [put('datei a.ps1', 'Get-Host'), put('dätei b.ps1', 'Get-Process')].join(':') } });
const ended = new Promise(go => child.once('exit', go)), outside = [], waiting = []; let address;
createInterface({ input: child.stdout }).on('line', l => { if (l.startsWith('http')) address = l; else if (l.startsWith('outside ')) outside.push(l.slice(8)); else if (l.startsWith('result ')) waiting.shift()?.[0](JSON.parse(l.slice(7))); else { console.error(l); waiting.shift()?.[1](new Error(l)); } });
const order = line => new Promise((go, no) => { waiting.push([go, no]); child.stdin.write(line + '\n'); setTimeout(() => no(new Error('Keine Antwort auf ' + line)), 8000).unref(); });
const js = code => order('js ' + code), state = () => order('state'), step = t => console.log('✓', t);
const until = async (what, ask, ms = 15000) => { for (const end = Date.now() + ms; ;) { if (await ask().catch(() => false)) return; if (Date.now() > end) throw new Error('Kam nicht: ' + what); await pause(200); } };
const click = name => js(`(() => { const b = [...document.querySelectorAll('dialog[open] button, button')].find(b => b.textContent === ${JSON.stringify(name)}); b.click(); return true; })()`), seen = t => js(`document.body.innerText.includes(${JSON.stringify(t)})`);
const shot = () => { if (picture) execFileSync('screencapture', ['-x', picture]); };
try {
    await until('Oberfläche', () => js(`document.querySelector('#account').textContent === 'Mit GitHub anmelden'`)); assert.equal((await state()).title, 'Bastion Community Upload'); step('Fenster zeigt die Oberfläche');
    await click('Dateien auswählen'); await until('Dateien', () => js(`document.querySelectorAll('#list tr').length === 3`)); await order('menu panel'); await until('Dateiauswahl', async () => (await state()).modal); await pause(1500); if (picture) execFileSync('screencapture', ['-x', picture.replace('.png', '-dateien.png')]); await order('cancel'); await until('Abbrechen', async () => !(await state()).modal); step('Dateien auswählen');
    await js(`(document.querySelector('#account').click(), true)`); await until('Code', () => seen('ABCD-1234')); await click('Code kopieren'); await until('Kopiert', () => seen('Kopiert')); assert.equal(execFileSync('pbpaste', { encoding: 'utf8' }), 'ABCD-1234'); step('Code kopieren');
    await click('GitHub öffnen'); await until('Browser', async () => outside.includes('https://github.com/login/device')); assert.equal(await js('location.host'), new URL(address).host); step('GitHub öffnet im Browser');
    await until('Anmeldung', () => js(`document.querySelector('#account').textContent === 'anna'`), 20000); step('Anmeldung');
    await js(`(document.querySelector('#link').focus(), true)`); await order('menu paste:'); await until('Einsetzen', () => js(`document.querySelector('#link').value === 'ABCD-1234'`)); await order('menu selectAll:'); await order('menu cut:'); await until('Ausschneiden', () => js(`document.querySelector('#link').value === ''`)); step('Einsetzen, Alles auswählen, Ausschneiden über das Menü');
    await js(`(location.href = 'https://example.org/', true)`); await pause(800); assert.equal(await js('location.host'), new URL(address).host); step('Fremde Seiten kommen nicht in das Fenster');
    await js(`(document.querySelector('#link').value = 'fremd/Skripte', document.querySelector('#load').click(), true)`); await until('Repo', () => seen('4 Skripte')); await js(`(document.querySelector('dialog input[type=checkbox]').click(), true)`); shot();
    await js(`([...document.querySelectorAll('dialog button')].find(b => /übernehmen|laden|hinzufügen/i.test(b.textContent)).click(), true)`); await until('Liste', () => js(`document.querySelectorAll('#list tr').length === 7`)); step('Repo laden');
    await js(`(document.querySelectorAll('#send-card input[type=checkbox]').forEach(b => b.click()), true)`); gh.slow = 1; await js(`(document.querySelector('#send-card button.main').click(), true)`); await until('Wach', async () => (await state()).awake); step('Mac bleibt beim Hochladen wach');
    await order('menu performClose:'); await until('Rückfrage', async () => (await state()).modal); if (picture) execFileSync('screencapture', ['-x', picture.replace('.png', '-frage.png')]); await order('press 1000'); await until('Weiter', async () => !(await state()).modal); step('Schließen fragt nach, „Weiter hochladen“ lässt es offen');
    await order('menu performMiniaturize:'); await until('Fertig', () => js(`/6 Skripte stehen/.test(document.querySelector('#send-card').textContent)`), 45000); assert.equal(gh.index().length, 6); await until('Schlafen', async () => !(await state()).awake); step('Lädt im Dock abgelegt weiter');
    const running = join(homedir(), 'Library/Application Support/Bastion Community Upload/running'); assert.ok(existsSync(running)); await order('menu terminate:'); assert.equal(await Promise.race([ended, pause(8000).then(() => 'läuft noch')]), 0); assert.ok(!existsSync(running)); step('Beenden');
} catch (e) { console.error(e, await js('document.body.innerText').catch(x => x.message)); shot(); process.exitCode = 1; } finally { clearInterval(timer); child.kill(); gh.stop(); signOut(); }
