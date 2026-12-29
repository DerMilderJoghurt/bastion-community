// Verbindung zum Programm. Der Schlüssel steht hinter dem # der Adresse und gilt nur bis zum Beenden.
if (location.hash.length > 20) { sessionStorage.setItem('key', location.hash.slice(1)); history.replaceState(null, '', '/'); }
const key = sessionStorage.getItem('key') ?? '';

export class Problem extends Error { constructor(text, status = 0) { super(text); this.status = status; } }
async function ask(path, options = {}) {
    let r; try { r = await fetch(path, { ...options, headers: { ...options.headers, 'X-Key': key } }); } catch { throw new Problem('Das Programm läuft nicht mehr. Starte es neu.', -1); }
    return r;
}
async function said(r) { try { const b = await r.json(); return b.error ?? b.message ?? ''; } catch { return ''; } }

export async function local(path, method = 'GET', body) {
    const r = await ask('/api/' + path, { method, body: body === undefined ? undefined : JSON.stringify(body) }); if (!r.ok) throw new Problem(await said(r) || 'Das hat nicht geklappt.', r.status); return r.json();
}
export const wait = ms => local(`wait?ms=${Math.min(60000, Math.max(0, Math.round(ms)))}`);
/** Datei von einem Link, ohne Anmeldung. */
export async function download(url) {
    let r; for (let attempt = 1; ; attempt++) { r = await ask('/api/fetch?url=' + encodeURIComponent(url)); if (r.ok) break; if (attempt >= 4 || r.status !== 429 && r.status < 500) throw new Problem(await said(r), r.status); await wait(2000 * attempt); }
    return { bytes: new Uint8Array(await r.arrayBuffer()), type: r.headers.get('X-File-Type') ?? '' };
}

/** Fragt GitHub. Bremst es, wartet das Tool so lange, wie GitHub verlangt. onWait bekommt die Sekunden. */
export async function github(method, path, body, { raw = false, onWait, tries = 6, base = '/api/gh' } = {}) {
    for (let attempt = 1; ; attempt++) {
        const r = await ask(base + path, { method, headers: raw ? { Accept: 'application/vnd.github.raw+json' } : {}, body: body === undefined ? undefined : JSON.stringify(body) });
        if (r.ok) return r.status === 204 ? null : raw ? new Uint8Array(await r.arrayBuffer()) : r.json();
        const text = await said(r), slow = r.status === 429 || r.status === 403 && (r.headers.has('Retry-After') || r.headers.get('X-RateLimit-Remaining') === '0' || /rate limit|abuse/i.test(text));
        if (slow && attempt < tries) {
            const reset = Number(r.headers.get('X-RateLimit-Reset')) * 1000 - Date.now(); let left = Number(r.headers.get('Retry-After')) * 1000 || (r.headers.get('X-RateLimit-Remaining') === '0' && reset > 0 ? reset : 60000 * attempt);
            if (!onWait && left > 90_000) throw new Problem('GitHub nimmt gerade nichts mehr an. Versuche es in einer Stunde noch einmal, angemeldet geht mehr.', r.status);
            for (; left > 0; left -= 5000) { if (onWait?.(Math.ceil(left / 1000)) === false) throw new Problem('Angehalten.', -2); await wait(Math.min(left, 5000)); }
            continue;
        }
        // Nur Lesen darf sich von selbst wiederholen. Ein zweites Anlegen gäbe einen doppelten Eintrag.
        if (r.status >= 500 && method === 'GET' && attempt < 3) { await wait(1500 * attempt); continue; }
        throw new Problem(r.status === 401 ? text : slow ? 'GitHub nimmt gerade nichts mehr an. Versuche es später noch einmal.' : r.status >= 500 ? 'GitHub ist gerade nicht erreichbar.' : r.status === 404 ? 'Das gibt es auf GitHub nicht, oder dein Konto darf es nicht sehen.' : r.status === 403 ? 'GitHub lässt das mit diesem Konto nicht zu.' : `GitHub hat das nicht angenommen${text ? ': ' + text : '.'}`, r.status);
    }
}

/** Solange diese Verbindung steht, weiß das Programm, dass ein Fenster offen ist. */
export async function stayAlive(lost) {
    for (let fails = 0; fails < 3;) try { const reader = (await ask('/api/alive')).body.getReader(); for (; ;) { const { done } = await reader.read(); if (done) break; fails = 0; } fails++; } catch { fails++; await new Promise(go => setTimeout(go, 1000)); }
    lost();
}
