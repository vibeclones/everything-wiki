/*
 * Browser-only stand-in for the Puter SDK (https://js.puter.com/v2/), used by the Vibeclones copies of
 * apps from https://github.com/HeyPuter/everything so they run with no account.
 *
 * Files and key-value data are kept in this browser (IndexedDB), one database per app. Anything that needs
 * Puter's servers (AI, email, publishing, sharing, server code) is reported as unavailable.
 */
(() => {
  'use strict';

  const script = document.currentScript;
  const APP = (script && script.dataset.app) || 'app';
  const HOME = '/local';
  const APPDIR = `${HOME}/AppData/${APP}`;
  const VIRTUAL_DIRS = new Set(['/', HOME, `${HOME}/AppData`, APPDIR, `${HOME}/Desktop`, `${HOME}/Documents`,
    `${HOME}/Pictures`, `${HOME}/Videos`, `${HOME}/Public`, `${HOME}/Trash`]);

  const failure = (code, message) => ({ code, message, error: { code, message } });
  const fail = (code, message) => Promise.reject(failure(code, message));

  /* ---------- storage ---------- */

  let opening = null;
  function open() {
    opening ||= new Promise((resolve, reject) => {
      const req = indexedDB.open(`puter-local:${APP}`, 1);
      req.onupgradeneeded = () => {
        req.result.createObjectStore('fs', { keyPath: 'path' });
        req.result.createObjectStore('kv', { keyPath: 'key' });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return opening;
  }

  /** Run `work(store, done)` in one transaction; the promise settles when the transaction does. */
  async function tx(name, mode, work) {
    const db = await open();
    return new Promise((resolve, reject) => {
      const t = db.transaction(name, mode);
      let result;
      let thrown;
      t.oncomplete = () => resolve(result);
      t.onerror = () => reject(thrown || t.error);
      // A full disk aborts the transaction without an error event.
      t.onabort = () => reject(thrown || t.error || failure('storage_full', 'This browser refused to save the data.'));
      try {
        work(t.objectStore(name), (value) => { result = value; });
      } catch (err) {
        thrown = err;
        t.abort();
      }
    });
  }

  const read1 = (name, key) => tx(name, 'readonly', (s, done) => { s.get(key).onsuccess = (e) => done(e.target.result); });

  /* ---------- files ---------- */

  function normalize(input) {
    let path = input && typeof input === 'object' ? input.path : input;
    path = String(path ?? '');
    if (path === '~' || path.startsWith('~/')) path = HOME + path.slice(1);
    else if (!path.startsWith('/')) path = `${APPDIR}/${path}`;
    const parts = [];
    for (const part of path.split('/')) {
      if (!part || part === '.') continue;
      if (part === '..') parts.pop();
      else parts.push(part);
    }
    return `/${parts.join('/')}`;
  }

  const parentOf = (path) => path.slice(0, path.lastIndexOf('/')) || '/';
  const nameOf = (path) => path.slice(path.lastIndexOf('/') + 1);
  const join = (dir, name) => `${dir === '/' ? '' : dir}/${name}`;
  const now = () => Math.floor(Date.now() / 1000); // Puter's timestamps are in seconds
  const virtualDir = (path) => ({ path, dir: true, created: 0, modified: 0 });

  async function entry(path) {
    return (await read1('fs', path)) || (VIRTUAL_DIRS.has(path) ? virtualDir(path) : undefined);
  }

  function item(e) {
    const info = {
      id: e.path, uid: e.path, uuid: e.path, path: e.path, name: nameOf(e.path), dirname: parentOf(e.path),
      parent_uid: parentOf(e.path), is_dir: !!e.dir, isDirectory: !!e.dir, size: e.dir ? null : e.blob.size,
      type: e.dir ? null : e.blob.type, created: e.created, modified: e.modified, accessed: e.modified,
    };
    Object.defineProperties(info, {
      read: { value: (opts) => fs.read(e.path, opts) },
      write: { value: (data) => fs.write(e.path, data) },
      delete: { value: () => fs.delete(e.path) },
    });
    return info;
  }

  const put = (e) => tx('fs', 'readwrite', (s) => { s.put(e); });

  /** Every stored entry below `path` (not `path` itself). */
  const below = (path) => tx('fs', 'readonly', (s, done) => {
    const prefix = path === '/' ? '/' : `${path}/`;
    s.getAll(IDBKeyRange.bound(prefix, `${prefix}￿`)).onsuccess = (e) => done(e.target.result);
  });

  async function ensureDir(path) {
    const e = await entry(path);
    if (e) {
      if (!e.dir) throw failure('dest_is_not_a_directory', `Not a folder: ${path}`);
      return;
    }
    await ensureDir(parentOf(path));
    await put({ path, dir: true, created: now(), modified: now() });
  }

  async function freeName(path) {
    const dir = parentOf(path);
    const name = nameOf(path);
    const dot = name.lastIndexOf('.');
    const stem = dot > 0 ? name.slice(0, dot) : name;
    const ext = dot > 0 ? name.slice(dot) : '';
    for (let i = 1; ; i += 1) {
      const next = join(dir, `${stem} (${i})${ext}`);
      if (!(await entry(next))) return next;
    }
  }

  const missing = (path) => fail('subject_does_not_exist', `Entry not found: ${path}`);

  /** Where a move or copy ends up, and whether something is in the way. */
  async function target(source, destination, opts) {
    const dest = normalize(destination);
    const into = await entry(dest);
    let path = into?.dir ? join(dest, opts.newName || nameOf(source)) : opts.newName ? join(dest, opts.newName) : dest;
    if (await entry(path)) {
      if (opts.dedupeName) path = await freeName(path);
      else if (!opts.overwrite) throw failure('item_with_same_name_exists', `Already exists: ${path}`);
    }
    return path;
  }

  async function relocate(from, to, keep) {
    const root = await entry(from);
    const all = [root, ...(root.dir ? await below(from) : [])];
    await ensureDir(parentOf(to));
    await tx('fs', 'readwrite', (s) => {
      for (const e of all) {
        s.put({ ...e, path: to + e.path.slice(from.length), modified: now() });
        if (!keep) s.delete(e.path);
      }
    });
    return item(await entry(to));
  }

  const fs = {
    async read(path, opts) {
      const p = normalize(path);
      const e = await entry(p);
      if (!e) return missing(p);
      if (e.dir) return fail('cannot_read_a_directory', `Is a folder: ${p}`);
      if (opts?.offset == null && opts?.byte_count == null) return e.blob;
      const start = opts.offset || 0;
      return e.blob.slice(start, opts.byte_count == null ? undefined : start + opts.byte_count);
    },

    async write(path, data, opts = {}) {
      if (path instanceof Blob && data === undefined) {
        data = path;
        path = path.name || 'untitled';
      }
      let p = normalize(path);
      const current = await entry(p);
      if (current && (current.dir || opts.overwrite === false)) {
        if (!opts.dedupeName) return fail('item_with_same_name_exists', `Already exists: ${p}`);
        p = await freeName(p);
      }
      await ensureDir(parentOf(p));
      const blob = data instanceof Blob ? data : new Blob([data ?? ''], { type: typeof data === 'string' ? 'text/plain' : '' });
      const e = { path: p, dir: false, blob, created: current?.created || now(), modified: now() };
      await put(e);
      return item(e);
    },

    async mkdir(path, opts = {}) {
      let p = normalize(path && typeof path === 'object' ? path.path : path);
      const current = await read1('fs', p);
      if (current) {
        if (opts.dedupeName) p = await freeName(p);
        else return fail('item_with_same_name_exists', `Already exists: ${p}`);
      }
      await ensureDir(p);
      return item(await entry(p));
    },

    async readdir(path) {
      const p = normalize(path);
      const e = await entry(p);
      if (!e) return missing(p);
      if (!e.dir) return fail('readdir_of_non_directory', `Not a folder: ${p}`);
      return (await below(p)).filter((child) => parentOf(child.path) === p).map(item);
    },

    async stat(path) {
      const p = normalize(path);
      const e = await entry(p);
      return e ? item(e) : missing(p);
    },

    async delete(path, opts = {}) {
      if (Array.isArray(path)) {
        for (const one of path) await fs.delete(one, opts);
        return;
      }
      const p = normalize(path);
      if (!(await entry(p))) return missing(p);
      const children = await below(p);
      if (children.length && opts.recursive === false) return fail('directory_not_empty', `Folder is not empty: ${p}`);
      await tx('fs', 'readwrite', (s) => {
        for (const child of children) s.delete(child.path);
        if (!opts.descendantsOnly) s.delete(p);
      });
    },

    async rename(path, newName) {
      const from = normalize(path);
      if (!(await entry(from))) return missing(from);
      const to = join(parentOf(from), newName);
      if (to !== from && (await entry(to))) return fail('item_with_same_name_exists', `Already exists: ${to}`);
      return to === from ? item(await entry(from)) : relocate(from, to, false);
    },

    async move(source, destination, opts = {}) {
      const from = normalize(source);
      if (!(await entry(from))) return missing(from);
      const to = await target(from, destination, opts);
      return to === from ? item(await entry(from)) : relocate(from, to, false);
    },

    async copy(source, destination, opts = {}) {
      const from = normalize(source);
      if (!(await entry(from))) return missing(from);
      return relocate(from, await target(from, destination, opts), true);
    },

    async upload(files, dir = APPDIR, opts = {}) {
      const list = files instanceof Blob ? [files] : Array.from(files);
      const out = [];
      for (const file of list) {
        out.push(await fs.write(join(normalize(dir), file.name || 'untitled'), file, { dedupeName: true, overwrite: false, ...opts }));
      }
      return out.length === 1 ? out[0] : out;
    },

    // The apps use read links to share things with other people, and there is no server to serve them.
    getReadURL: () => unavailable('Sharing links'),

    async space() {
      const { quota = 0, usage = 0 } = (await navigator.storage?.estimate?.()) || {};
      return { capacity: quota, used: usage };
    },

    share: () => unavailable('Sharing'),
  };

  /* ---------- key-value ---------- */

  const plain = (value) => (value === undefined ? null : JSON.parse(JSON.stringify(value)));
  const live = (row) => row && !(row.expires && row.expires <= now());

  /** Read, change and write one key inside a single transaction, so counters can't race. */
  const change = (key, fn) => tx('kv', 'readwrite', (s, done) => {
    s.get(String(key)).onsuccess = (e) => {
      const row = live(e.target.result) ? e.target.result : undefined;
      const value = plain(fn(row ? row.value : null));
      s.put({ key: String(key), value, expires: row?.expires });
      done(value);
    };
  });

  const clone = (value) => (value && typeof value === 'object' ? JSON.parse(JSON.stringify(value)) : value);

  function setPath(object, path, fn) {
    const parts = String(path).split('.');
    const root = object && typeof object === 'object' ? clone(object) : {};
    let at = root;
    for (const part of parts.slice(0, -1)) {
      if (!at[part] || typeof at[part] !== 'object') at[part] = {};
      at = at[part];
    }
    const last = parts[parts.length - 1];
    const next = fn(at[last]);
    if (next === undefined) delete at[last];
    else at[last] = next;
    return root;
  }

  const eachPath = (current, changes, fn) => Object.entries(changes).reduce((value, [path, x]) => setPath(value, path, (old) => fn(old, x)), current);

  function bump(key, amount, sign) {
    if (amount && typeof amount === 'object') return change(key, (v) => eachPath(v, amount, (old, x) => (Number(old) || 0) + sign * x));
    return change(key, (v) => (Number(v) || 0) + sign * (amount ?? 1));
  }

  const kv = {
    async set(key, value, expireAt) {
      const rows = Array.isArray(key) ? key : key && typeof key === 'object' ? [key] : [{ key, value, expireAt }];
      await tx('kv', 'readwrite', (s) => {
        for (const row of rows) s.put({ key: String(row.key), value: plain(row.value), expires: row.expireAt });
      });
      return true;
    },

    async get(key) {
      if (Array.isArray(key)) return Promise.all(key.map((k) => kv.get(k)));
      const row = await read1('kv', String(key && typeof key === 'object' ? key.key : key));
      return live(row) ? row.value : null;
    },

    async del(key) {
      await tx('kv', 'readwrite', (s) => { for (const k of [].concat(key)) s.delete(String(k)); });
      return true;
    },

    async list(a, b) {
      let pattern = '*';
      let returnValues = false;
      let limit;
      let cursor;
      if (typeof a === 'string') {
        pattern = a;
        returnValues = !!b;
      } else if (typeof a === 'boolean') returnValues = a;
      else if (a) ({ pattern = '*', returnValues = false, limit, cursor } = a);
      const prefix = pattern.replace(/\*+$/, '');
      const rows = await tx('kv', 'readonly', (s, done) => {
        s.getAll(prefix ? IDBKeyRange.bound(prefix, `${prefix}￿`) : undefined).onsuccess = (e) => done(e.target.result);
      });
      const all = rows.filter(live).map((row) => (returnValues ? { key: row.key, value: row.value } : row.key));
      if (limit === undefined && cursor === undefined) return all;
      const from = Number(cursor) || 0;
      const to = from + (limit || all.length);
      return { items: all.slice(from, to), cursor: to < all.length ? String(to) : undefined };
    },

    incr: (key, amount) => bump(key, amount, 1),
    decr: (key, amount) => bump(key, amount, -1),

    add(key, value) {
      if (value && typeof value === 'object' && !Array.isArray(value)) {
        return change(key, (v) => eachPath(v, value, (old, x) => [].concat(old ?? [], x)));
      }
      return change(key, (v) => [].concat(v ?? [], value));
    },

    update: (key, changes) => change(key, (v) => eachPath(v, changes, (old, x) => x)),
    remove: (key, ...paths) => change(key, (v) => paths.reduce((value, p) => setPath(value, p, () => undefined), v)),

    async expireAt(key, timestamp) {
      await tx('kv', 'readwrite', (s) => {
        s.get(String(key)).onsuccess = (e) => { if (e.target.result) s.put({ ...e.target.result, expires: timestamp }); };
      });
      return true;
    },
    expire: (key, seconds) => kv.expireAt(key, now() + seconds),

    async flush() {
      await tx('kv', 'readwrite', (s) => { s.clear(); });
      return true;
    },
  };

  /* ---------- account, window and things that need a server ---------- */

  // Notes names the first notebook after the account; with no name it calls it "My Notebook".
  const USERNAME = APP === 'notes' ? '' : 'local';
  const user = () => ({ uuid: 'local', username: USERNAME, email: '', email_confirmed: false, is_temp: false });

  const auth = {
    isSignedIn: () => true,
    signIn: async () => ({ success: true, username: 'local' }),
    signOut: async () => {},
    getUser: async () => user(),
    whoami: async () => user(),
    getProfilePicture: async () => null,
    getMonthlyUsage: async () => ({}),
  };

  function unavailable(what) {
    return fail('not_available', `${what} needs Puter's servers, so it isn't available in this copy.`);
  }
  const service = (what, methods, extra = {}) => ({ ...Object.fromEntries(methods.map((m) => [m, () => unavailable(what)])), ...extra });

  function picked(file) {
    return {
      name: file.name, path: join(`${HOME}/Desktop`, file.name), uid: file.name, size: file.size, is_dir: false,
      type: file.type, modified: Math.floor(file.lastModified / 1000), read: async () => file,
    };
  }

  const nothing = () => {};

  const ui = {
    /** Pick from this computer, where Puter would offer its cloud drive. */
    showOpenFilePicker(opts = {}) {
      return new Promise((resolve) => {
        const input = document.createElement('input');
        input.type = 'file';
        input.multiple = !!opts.multiple;
        if (opts.accept) input.accept = [].concat(opts.accept).join(',');
        input.onchange = () => {
          const files = Array.from(input.files, picked);
          resolve(opts.multiple ? files : files[0]);
        };
        input.click();
      });
    },
    async showSaveFilePicker(content, suggestedName = 'untitled') {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(content instanceof Blob ? content : new Blob([content ?? '']));
      a.download = suggestedName;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 60000);
      return { name: suggestedName, path: join(`${HOME}/Desktop`, suggestedName) };
    },
    alert: async (message, buttons) => { window.alert(message); return buttons?.[0]?.value ?? buttons?.[0]?.label ?? true; },
    confirm: async (message) => window.confirm(message),
    prompt: async (message, value) => window.prompt(message, value),
    setWindowTitle: (title) => { document.title = title; },
    parentApp: () => null,
    wasLaunchedWithItems: () => false,
    onLaunchedWithItems: nothing,
    onWindowClose: nothing,
    onItemsOpened: nothing,
    hideWindow: nothing,
    showWindow: nothing,
    setWindowSize: nothing,
    setWindowPosition: nothing,
    maximizeWindow: nothing,
    minimizeWindow: nothing,
    focusWindow: nothing,
    contextMenu: nothing,
    setMenubar: nothing,
    showSpinner: nothing,
    hideSpinner: nothing,
    notify: nothing,
    exit: nothing,
    launchApp: () => unavailable('Opening other Puter apps'),
  };

  const puter = {
    env: 'web',
    appID: `local-${APP}`,
    appInstanceID: 'local',
    args: {},
    isLocalCopy: true,
    auth,
    fs,
    kv,
    ui,
    // ai, peer and net are left out on purpose: the apps look for them and hide those features.
    workers: service("Server code", ['create', 'delete', 'get', 'exec'], { list: async () => [] }),
    hosting: service('Publishing', ['create', 'update', 'delete', 'get'], { list: async () => [] }),
    email: service('Email', ['send', 'sendTransactional', 'get', 'create'], { list: async () => [] }),
    perms: { check: async () => false, request: async () => false },
    apps: service('Puter apps', ['create', 'get', 'update', 'delete'], { list: async () => [] }),
    drivers: service('This service', ['call']),
    print: () => window.print(),
    exit: nothing,
  };

  window.puter = puter;

  /* ---------- tell the person where their data is ---------- */

  // The apps' own text talks about a Puter account and cloud. Say once, per app, where things really are.
  const SEEN = `vc-local-copy-notice:${APP}`;
  function notice() {
    try {
      if (window.top !== window || localStorage.getItem(SEEN)) return;
    } catch {
      /* no storage access: show it */
    }
    const host = document.createElement('div');
    host.setAttribute('data-local-copy-notice', '');
    const root = host.attachShadow({ mode: 'open' });
    root.innerHTML = `<style>
      div { position: fixed; left: 50%; bottom: 14px; transform: translateX(-50%); z-index: 2147483647; box-sizing: border-box;
        width: min(520px, calc(100vw - 24px)); display: flex; gap: 14px; align-items: center; padding: 12px 14px;
        font: 13px/1.45 system-ui, sans-serif; color: #fff; background: #1f2430; border: 1px solid #555d70;
        border-radius: 10px; box-shadow: 0 8px 28px rgba(0,0,0,.4); }
      button { font: inherit; font-weight: 600; color: #1f2430; background: #fff; border: 0; border-radius: 7px;
        padding: 7px 14px; cursor: pointer; white-space: nowrap; }
    </style>
    <div role="note"><span><b>Vibeclones copy.</b> Your data is saved only in this browser, not in a Puter account,
      even where the app says otherwise. Clearing site data erases it.</span><button type="button">Got it</button></div>`;
    root.querySelector('button').addEventListener('click', () => {
      try {
        localStorage.setItem(SEEN, '1');
      } catch {
        /* it will show again next time */
      }
      host.remove();
    });
    document.body.append(host);
  }
  if (document.readyState === 'loading') addEventListener('DOMContentLoaded', notice);
  else notice();
})();
