// The sign-in page of Amateur Almanac, after the one of Amateur Office: Google
// sign-in, then the program from the user's own Google Drive (or this device's
// copy of it), its SHA-256 checked every time. The program runs in a frame and
// asks this page for everything about Drive; the sign-in itself stays in here,
// in memory only.
(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const SCOPE = 'https://www.googleapis.com/auth/drive.file';
  const API = 'https://www.googleapis.com/drive/v3/files', UP = 'https://www.googleapis.com/upload/drive/v3/files';
  const FOLDER = 'application/vnd.google-apps.folder', KEEP = 'almanac-files', APPS = 'almanac-app-', NAME = 'Amateur Almanac', ID = 'almanac';
  const { sha256: KNOWN, published } = window.ALMANAC_PROGRAM, CLIENT = window.ALMANAC_CLIENT;
  const BASE = new URL('.', document.currentScript.src).href;

  class Say extends Error {}
  const say = m => { $('say').textContent = m; };
  const why = e => e instanceof Say ? e.message : navigator.onLine === false ? 'No internet.' : `It did not work (${e?.name ?? 'error'}).`;

  // ------------------------------------------------------------ signing in
  let token = '', until = 0;
  const signedIn = () => !!token && Date.now() < until;

  let script;
  const prepare = () => script ??= new Promise((ok, no) => {
    const s = document.createElement('script');
    s.src = 'https://accounts.google.com/gsi/client'; // Google gives it no fixed version to pin.
    s.async = true;
    s.onload = () => ok();
    s.onerror = () => { script = null; s.remove(); no(new Say("Google's sign-in can't be reached. Check the internet connection.")); };
    document.head.append(s);
  });

  // Call it straight from a press: browsers open Google's window only then.
  const signIn = () => new Promise((ok, no) => {
    const fail = m => no(new Say(m));
    google.accounts.oauth2.initTokenClient({
      client_id: CLIENT, scope: SCOPE,
      callback: r => {
        if (!r.access_token) return fail('The sign-in was not finished.');
        if (!(r.scope ?? '').split(' ').includes(SCOPE)) return fail('Google Drive was not allowed. Sign in again and allow it.');
        token = r.access_token;
        until = Date.now() + ((+r.expires_in || 3600) - 60) * 1000;
        ok();
      },
      error_callback: e => fail(e?.type === 'popup_failed_to_open' ? "The browser blocked Google's window. Allow pop-ups for this page." : 'The sign-in was not finished.'),
    }).requestAccessToken();
  });

  // ------------------------------------------------------------- Drive
  // For the page and, through almanacHost, for the program: only Google's Drive
  // address ever gets the sign-in.
  async function send(method, url, headers = {}, body = null) {
    if (!signedIn()) return { status: 401, body: new Uint8Array(0), location: null };
    if (!/^https:\/\/www\.googleapis\.com\/(upload\/)?drive\/v3\/files([/?]|$)/.test(new URL(url).href)) throw new Say('Not an address of Google Drive.');
    const r = await fetch(url, {
      method, body, headers: { ...headers, Authorization: 'Bearer ' + token }, cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer',
      signal: AbortSignal.timeout(body?.length > 1 << 20 || /alt=media/.test(url) ? 300000 : 45000),
    });
    if (r.status === 401) token = '';
    return { status: r.status, body: new Uint8Array(await r.arrayBuffer()), location: r.headers.get('Location') };
  }
  async function ask(method, url, json, extra) {
    const r = await send(method, url, { ...(json && { 'Content-Type': 'application/json; charset=UTF-8' }), ...extra }, json ? new TextEncoder().encode(JSON.stringify(json)) : null);
    if (r.status === 401) throw new Say('Please sign in again.');
    if (r.status < 200 || r.status > 299) throw new Say(`Google Drive answered with an error (${r.status}).`);
    return r;
  }
  const read = r => r.body.length ? JSON.parse(new TextDecoder().decode(r.body)) : {};
  const search = async (q, fields) => read(await ask('GET', `${API}?${new URLSearchParams({ q, fields: `files(${fields})`, orderBy: 'createdTime' })}`)).files ?? [];

  async function folder(name, parent) {
    const [f] = await search(`name = '${name}' and mimeType = '${FOLDER}' and trashed = false${parent ? ` and '${parent}' in parents` : ''}`, 'id');
    return f?.id ?? read(await ask('POST', API + '?fields=id', { name, mimeType: FOLDER, ...(parent && { parents: [parent] }) })).id;
  }
  const inDrive = async () => (await search(`appProperties has { key='program' and value='${ID}' } and trashed = false`, 'id,sha256Checksum,ownedByMe')).filter(f => f.ownedByMe !== false);

  async function upload(bytes) {
    const [old] = await inDrive();
    const about = { name: ID + '.awp', appProperties: { program: ID }, ...(!old && { parents: [await folder('Program', await folder(NAME))] }) };
    const r = await ask(old ? 'PATCH' : 'POST', `${UP}${old ? '/' + old.id : ''}?uploadType=resumable&fields=id`, about, { 'X-Upload-Content-Type': 'application/octet-stream' });
    if (!r.location?.startsWith(UP)) throw new Say('Google Drive gave no place for the file.');
    const done = await send('PUT', r.location, { 'Content-Type': 'application/octet-stream' }, bytes);
    if (done.status < 200 || done.status > 299) throw new Say(`Google Drive did not take the file (${done.status}).`);
  }

  // ------------------------------------------------------------- the program
  const sha = async b => [...new Uint8Array(await crypto.subtle.digest('SHA-256', b))].map(x => x.toString(16).padStart(2, '0')).join('');
  const KEPT = new URL('kept/' + ID, BASE).href;
  const kept = async () => { const r = await caches.match(KEPT, { cacheName: KEEP }).catch(() => null); return r ? new Uint8Array(await r.arrayBuffer()) : null; };

  /// The newest allowed copy: this device's when it is the newest, else
  /// Drive's. Null when Drive has none yet.
  async function fetchProgram() {
    let bytes = await kept(), hash = bytes ? await sha(bytes) : '';
    if (!KNOWN.includes(hash)) bytes = null, hash = '';
    if (hash === KNOWN[0]) return { bytes, hash };
    const files = await inDrive();
    // The first time: a small file as the program's place. The PC at home may
    // overwrite it, or the user puts the program in with "Choose the file".
    if (!files.length) await upload(new TextEncoder().encode('The program comes here.\n'));
    const f = KNOWN.map(h => files.find(f => f.sha256Checksum === h)).find(Boolean);
    if (!f || f.sha256Checksum === hash) return bytes && { bytes, hash };
    const got = (await ask('GET', `${API}/${f.id}?alt=media`)).body, h = await sha(got);
    if (!KNOWN.includes(h)) { if (bytes) return { bytes, hash }; throw new Say('The program file in Google Drive is not one this page knows. It was not opened.'); }
    try { await (await caches.open(KEEP)).put(KEPT, new Response(got)); } catch { /* no room: opens from Drive each time */ }
    return { bytes: got, hash: h };
  }

  // gzip of [4 bytes length][JSON { files: [{ name, type, size }] }][the files]
  async function unpack({ bytes, hash }) {
    const name = APPS + hash.slice(0, 16), root = new URL('app/' + hash.slice(0, 16) + '/', BASE).href;
    if (!(await caches.match(root + 'unpacked', { cacheName: name }))) {
      const all = new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
      const n = new DataView(all.buffer).getUint32(0), { files } = JSON.parse(new TextDecoder().decode(all.subarray(4, 4 + n)));
      await caches.delete(name);
      const c = await caches.open(name);
      let at = 4 + n;
      for (const f of files) await c.put(root + f.name.split('/').map(encodeURIComponent).join('/'), new Response(all.slice(at, at += f.size), { headers: { 'content-type': f.type } }));
      await c.put(root + 'unpacked', new Response('yes')); // Last: a half unpacked one is done again.
    }
    const good = new Set(KNOWN.map(h => APPS + h.slice(0, 16)));
    for (const k of await caches.keys()) if (k.startsWith(APPS) && !good.has(k)) await caches.delete(k);
    return root + 'index.html';
  }

  let busy = false, waiting = 0;
  async function open() {
    if (busy) return;
    clearTimeout(waiting);
    busy = true; show(); say(`Opening ${NAME}…`);
    try {
      await worker;
      const p = await fetchProgram();
      if (!p) {
        say('The program is not in your Google Drive yet. The PC at home puts it there by itself while it is on; this page keeps looking. Or press More, then Choose the file.');
        waiting = setTimeout(() => signedIn() && $('stage').hidden && open(), 15000);
        return;
      }
      const url = await unpack(p), f = $('stage');
      $('home').hidden = true; f.hidden = false;
      await new Promise((ok, no) => { f.onload = () => { if (f.contentWindow.location.href !== 'about:blank') ok(); }; setTimeout(() => no(new Say('The program did not open in 60 seconds.')), 60000); f.src = url; });
      f.contentWindow.focus(); say('');
    } catch (e) {
      $('stage').hidden = true; $('stage').src = 'about:blank'; $('home').hidden = false;
      say(why(e));
    } finally { busy = false; show(); }
  }

  // What the program may ask. It never gets the sign-in itself.
  window.almanacHost = Object.freeze({
    signIn, send,
    left: () => signedIn() ? Math.floor((until - Date.now()) / 1000) : 0,
  });

  // ------------------------------------------------------------- the page
  let ready = false;
  function show() {
    const inn = signedIn();
    $('who').textContent = inn ? 'Signed in.' : 'Not signed in.';
    $('signin').hidden = inn; $('signin').disabled = !ready || busy;
    $('open').hidden = !inn; $('open').disabled = busy;
    $('file').disabled = !inn || busy; $('filelabel').classList.toggle('off', !inn || busy);
  }
  $('open').onclick = open;
  $('signin').onclick = async () => {
    const job = signIn();
    say('');
    try { await job; show(); if (!$('more').open) await open(); } catch (e) { say(why(e)); }
    show();
  };
  $('file').onchange = async () => {
    const f = $('file').files[0];
    if (!f || busy) return;
    clearTimeout(waiting);
    busy = true; show();
    let done = false;
    try {
      say('Checking the file…');
      const bytes = new Uint8Array(await f.arrayBuffer());
      if (await sha(bytes) !== KNOWN[0]) throw new Say('That file is not the newest version of the program this page knows. Nothing was changed.');
      say('Putting it into Google Drive…');
      await upload(bytes);
      say(`${NAME} is in your Google Drive.`);
      done = true;
    } catch (e) { say(why(e)); } finally { $('file').value = ''; busy = false; show(); }
    if (done) await open();
  };
  $('forget').onclick = async () => {
    for (const k of await caches.keys()) if (k === KEEP || k.startsWith(APPS)) await caches.delete(k);
    say("The program's copy is off this device.");
  };
  $('foot').textContent = `${NAME}\nPublished: ${published}\n© ${new Date(published || Date.now()).getFullYear()} DadBot42`;

  const worker = 'serviceWorker' in navigator && 'DecompressionStream' in window
    ? navigator.serviceWorker.register(BASE + 'sw.js').then(() => navigator.serviceWorker.ready).then(() => navigator.serviceWorker.controller || new Promise(ok => navigator.serviceWorker.addEventListener('controllerchange', ok, { once: true })))
    : Promise.reject(new Say('This browser is too old for the program.'));
  worker.catch(() => {});
  (async () => {
    show();
    if (!CLIENT) return say('This page is not set up yet.');
    const reach = async () => { try { await prepare(); ready = true; say(''); } catch (e) { say(why(e)); } show(); };
    addEventListener('online', () => { if (!ready) reach(); });
    await reach();
  })();
})();
