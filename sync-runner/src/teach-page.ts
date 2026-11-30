/**
 * Teach mode, the part that runs inside the program's page (injected with addInitScript). It must be self-contained:
 * no imports, nothing from outside the function.
 *
 * - While you sign in, it notes WHICH fields you type into and which button you press — as selectors. The values you
 *   type are never read: only the element's position is.
 * - After you are signed in, a small toolbar lets you say "this is my balance", "this is my status", "this is the
 *   certificate list"… and you click the element. It works out the most stable selector it can (a test id or other
 *   data attribute, an id that does not look generated, an aria label without numbers, stable classes, then a short
 *   path) and checks that it matches exactly that element (or, for a list, all items alike).
 * Messages go to the runner through window.__pwTeachSend (exposeBinding).
 */
export interface TeachField {
  id: string;
  label: string;
  /** a list (click one item); fields `within` a list are clicked inside one item */
  list?: boolean;
  within?: string;
  optional?: boolean;
}

export type TeachMessage =
  | { type: 'username' | 'password' | 'submit'; selector: string; url: string }
  | { type: 'mark'; field: string; selector: string; text: string; url: string; count: number }
  | { type: 'list'; field: string; item: string; count: number; text: string; url: string }
  | { type: 'within'; field: string; list: string; selector: string; text: string; url: string }
  | { type: 'save' | 'quit' };

/* eslint-disable */
export function teachScript(fields: TeachField[]) {
  if (window.top !== window || (window as any).__pwTeach) return;
  (window as any).__pwTeach = true;
  const send = (m: unknown) => {
    try {
      (window as any).__pwTeachSend?.(m);
    } catch (e) {}
  };
  const ATTRS = ['data-testid', 'data-test-id', 'data-test', 'data-qa', 'data-qaid', 'data-locator', 'data-automation-id', 'data-cy', 'name'];
  const generated = (v: string | null) => !v || v.length > 60 || /\d{4,}|[a-f0-9]{8,}|^(css|sc|jsx|emotion|chakra|mui)-|__[a-z0-9]{5,}$|^[a-z]{1,3}\d+[a-z0-9]*$/i.test(v);
  const q = (v: string) => v.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  const count = (sel: string, root: ParentNode = document) => {
    try {
      return root.querySelectorAll(sel).length;
    } catch (e) {
      return -1;
    }
  };
  const tagOf = (el: Element) => el.tagName.toLowerCase();
  const classes = (el: Element) => Array.from(el.classList).filter((c) => !generated(c) && c.length < 40 && !/^(is-|has-)?(active|selected|open|hover|focus|visible|hidden)$/i.test(c)).slice(0, 2);
  /** selectors that name the element by itself, best first */
  const own = (el: Element): string[] => {
    const t = tagOf(el);
    const out: string[] = [];
    for (const a of ATTRS) {
      const v = el.getAttribute(a);
      if (v && !generated(v) && !/\d/.test(v.replace(/\d+$/, '')) && v.length < 60) out.push(`${t}[${a}="${q(v)}"]`);
    }
    for (const a of el.getAttributeNames()) if (a.startsWith('data-') && !ATTRS.includes(a) && !generated(a) && a.length < 40) out.push(`${t}[${a}]`);
    const id = el.getAttribute('id');
    if (id && !generated(id)) out.push(`#${CSS.escape(id)}`);
    const al = el.getAttribute('aria-label');
    if (al && !/\d/.test(al) && al.length < 60) out.push(`${t}[aria-label="${q(al)}"]`);
    const c = classes(el);
    if (c.length) out.push(t + c.map((x) => '.' + CSS.escape(x)).join(''));
    return out;
  };
  const step = (el: Element): string => {
    const t = tagOf(el);
    const c = classes(el);
    let s = t + c.map((x) => '.' + CSS.escape(x)).join('');
    const p = el.parentElement;
    if (p) {
      const same = Array.from(p.children).filter((x) => x.tagName === el.tagName);
      if (same.length > 1 && Array.from(p.children).filter((x) => x.matches(s)).length > 1) s += `:nth-of-type(${same.indexOf(el) + 1})`;
    }
    return s;
  };
  /** the most stable selector that matches exactly this element within root */
  const selectorFor = (el: Element, root: ParentNode = document): string => {
    for (const s of own(el)) if (count(s, root) === 1) return s;
    // anchor on the nearest ancestor that has a stable unique selector, then a short path down
    const chain: Element[] = [el];
    let a = el.parentElement;
    while (a && a !== root && a !== document.documentElement && chain.length < 7) {
      const anchor = own(a).find((s) => count(s, root) === 1);
      if (anchor) {
        for (const tail of [own(el)[0], step(el)].filter(Boolean) as string[]) {
          const s = `${anchor} ${tail}`;
          if (count(s, root) === 1) return s;
        }
        const s = `${anchor} > ${chain.slice().reverse().map(step).join(' > ')}`;
        if (count(s, root) === 1) return s;
      }
      chain.push(a);
      a = a.parentElement;
    }
    const path: string[] = [];
    for (let n: Element | null = el; n && n !== document.body && n !== root; n = n.parentElement) path.unshift(step(n));
    return (root === document ? 'body > ' : '') + path.join(' > ');
  };
  /** the repeated item an element belongs to: its selector matches every sibling item alike */
  const itemOf = (el: Element): { item: Element; selector: string } | null => {
    for (let n: Element | null = el, i = 0; n && n.parentElement && i < 8; n = n.parentElement, i++) {
      const p = n.parentElement;
      const c = classes(n);
      const sig = tagOf(n) + (c.length ? '.' + CSS.escape(c[0]) : '');
      const sibs = Array.from(p.children).filter((x) => x.matches(sig));
      if (sibs.length >= 2) {
        const parentSel = selectorFor(p);
        return { item: n, selector: `${parentSel} > ${sig}` };
      }
      // one data-attribute item type (li[data-cert]) repeated anywhere on the page
      const d = own(n).find((s) => /\[data-[^=\]]+\]$/.test(s));
      if (d && count(d) >= 2) return { item: n, selector: d };
    }
    return null;
  };
  const within = (item: Element, el: Element): string => {
    if (item === el) return ':scope';
    for (const s of own(el)) if (count(s, item) === 1) return s;
    const path: string[] = [];
    for (let n: Element | null = el; n && n !== item; n = n.parentElement) path.unshift(step(n));
    return path.join(' > ');
  };
  const text = (el: Element) => ((el as HTMLElement).innerText || el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 120);

  // ── sign-in: which fields, never what is typed ──
  let typedPassword = false;
  document.addEventListener(
    'input',
    (e) => {
      const el = e.target as HTMLInputElement;
      if (!el || el.tagName !== 'INPUT' || host?.contains(el)) return;
      const type = (el.getAttribute('type') || 'text').toLowerCase();
      if (type === 'password') {
        typedPassword = true;
        send({ type: 'password', selector: selectorFor(el), url: location.href });
      } else if (['text', 'email', 'tel', ''].includes(type)) send({ type: 'username', selector: selectorFor(el), url: location.href });
    },
    true,
  );
  document.addEventListener(
    'submit',
    (e) => {
      const f = e.target as HTMLFormElement;
      const btn = ((e as SubmitEvent).submitter as Element | null) || f.querySelector('button[type=submit], input[type=submit], button:not([type])');
      if (typedPassword && btn) send({ type: 'submit', selector: selectorFor(btn), url: location.href });
    },
    true,
  );

  // ── the toolbar ──
  let armed: TeachField | null = null;
  const lists: Record<string, Element[]> = {};
  const listSel: Record<string, string> = {};
  let host: HTMLElement | null = null;
  const render = () => {
    if (!document.body) return void setTimeout(render, 200);
    host = document.createElement('div');
    host.setAttribute('style', 'position:fixed;z-index:2147483647;right:12px;bottom:12px');
    const root = host.attachShadow({ mode: 'closed' });
    const box = document.createElement('div');
    box.setAttribute('style', 'font:13px/1.4 system-ui,sans-serif;background:#111827;color:#f9fafb;border-radius:10px;padding:10px;max-width:290px;box-shadow:0 6px 24px rgba(0,0,0,.35)');
    const title = document.createElement('div');
    title.textContent = 'PointWise Sync · teach';
    title.setAttribute('style', 'font-weight:600;margin-bottom:4px');
    const hint = document.createElement('div');
    hint.textContent = 'Sign in first. Then press a button and click that value on the page.';
    hint.setAttribute('style', 'color:#d1d5db;margin-bottom:6px');
    box.append(title, hint);
    for (const f of fields) {
      const b = document.createElement('button');
      b.textContent = (f.within ? '↳ ' : '') + f.label + (f.optional ? ' (if shown)' : '');
      b.setAttribute('style', 'display:block;width:100%;text-align:left;margin:3px 0;padding:5px 8px;border:0;border-radius:6px;background:#374151;color:#fff;cursor:pointer;font:inherit');
      b.onclick = (e) => {
        e.stopPropagation();
        if (f.within && !lists[f.within]) {
          hint.textContent = 'Mark the list first, then this.';
          return;
        }
        armed = f;
        hint.textContent = `Now click: ${f.label}`;
      };
      box.append(b);
    }
    const row = document.createElement('div');
    row.setAttribute('style', 'display:flex;gap:6px;margin-top:6px');
    for (const [label, type, bg] of [
      ['Save', 'save', '#16a34a'],
      ['Quit', 'quit', '#6b7280'],
    ] as const) {
      const b = document.createElement('button');
      b.textContent = label;
      b.setAttribute('style', `flex:1;padding:6px;border:0;border-radius:6px;background:${bg};color:#fff;cursor:pointer;font:inherit`);
      b.onclick = (e) => {
        e.stopPropagation();
        send({ type });
        hint.textContent = type === 'save' ? 'Saving… see the terminal.' : 'Closing…';
      };
      row.append(b);
    }
    box.append(row);
    root.append(box);
    document.documentElement.appendChild(host);
    (window as any).__pwTeachHint = (s: string) => (hint.textContent = s);
  };
  render();
  // the same as pressing a toolbar button (the toolbar is in a closed shadow root; tests use this)
  (window as any).__pwTeachArm = (id: string) => {
    armed = fields.find((f) => f.id === id) ?? null;
  };

  document.addEventListener(
    'click',
    (e) => {
      if (!armed || (host && e.composedPath().includes(host))) return;
      e.preventDefault();
      e.stopPropagation();
      const el = e.target as Element;
      const f = armed;
      armed = null;
      const say = (s: string) => (window as any).__pwTeachHint?.(s);
      if (f.list) {
        const it = itemOf(el);
        if (!it) return say('That does not look like one item of a list. Try clicking on another item.');
        lists[f.id] = Array.from(document.querySelectorAll(it.selector));
        listSel[f.id] = it.selector;
        send({ type: 'list', field: f.id, item: it.selector, count: lists[f.id].length, text: text(it.item), url: location.href });
        return say(`${f.label}: ${lists[f.id].length} item(s) found.`);
      }
      if (f.within) {
        const item = lists[f.within].find((x) => x.contains(el));
        if (!item) return say('Click inside one of the list items you marked.');
        const s = within(item, el);
        send({ type: 'within', field: f.id, list: f.within, selector: s, text: text(el), url: location.href });
        return say(`${f.label}: "${text(el).slice(0, 40)}"`);
      }
      const s = selectorFor(el);
      send({ type: 'mark', field: f.id, selector: s, text: text(el), url: location.href, count: count(s) });
      say(`${f.label}: "${text(el).slice(0, 40)}"`);
    },
    true,
  );
}
/* eslint-enable */
