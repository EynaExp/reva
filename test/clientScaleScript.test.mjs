import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const root = path.resolve(import.meta.dirname, '..');

function scaleScriptSource() {
  const source = fs.readFileSync(path.join(root, 'client', 'src', 'main.rs'), 'utf8');
  const match = source.match(/const CLIENT_SCALE_SCRIPT: &str = r#"([\s\S]*?)"#;/);
  assert.ok(match, 'CLIENT_SCALE_SCRIPT is present in client/src/main.rs');
  return match[1];
}

function matches(element, selector) {
  if (!selector) return false;
  if (selector.startsWith('.')) return element.className.split(/\s+/).includes(selector.slice(1));
  if (selector.startsWith('#')) return element.id === selector.slice(1);
  return element.tagName === selector.toUpperCase();
}

function collect(element, selector, found) {
  for (const child of element.children || []) {
    if (matches(child, selector)) found.push(child);
    collect(child, selector, found);
  }
}

function find(element, selector) {
  for (const child of element.children || []) {
    if (matches(child, selector)) return child;
    const nested = find(child, selector);
    if (nested) return nested;
  }
  return null;
}

function createElement(tagName = 'div') {
  const classes = new Set();
  const element = {
    tagName: tagName.toUpperCase(),
    id: '',
    textContent: '',
    type: '',
    title: '',
    min: '',
    max: '',
    step: '',
    value: '',
    hidden: false,
    children: [],
    dataset: {},
    style: {},
    listeners: {},
    attributes: {},
    classList: {
      add: (...names) => names.forEach((name) => classes.add(name)),
      remove: (...names) => names.forEach((name) => classes.delete(name)),
      contains: (name) => classes.has(name),
      toggle(name, force) {
        const next = force === undefined ? !classes.has(name) : Boolean(force);
        if (next) classes.add(name);
        else classes.delete(name);
        return next;
      },
    },
    appendChild(child) {
      this.children.push(child);
      child.parentNode = this;
      return child;
    },
    insertBefore(child, before) {
      const index = this.children.indexOf(before);
      if (index === -1) this.children.push(child);
      else this.children.splice(index, 0, child);
      child.parentNode = this;
      return child;
    },
    contains(node) {
      if (node === this) return true;
      for (const child of this.children) {
        if (child.contains(node)) return true;
      }
      return false;
    },
    addEventListener(type, handler) {
      (this.listeners[type] ||= []).push(handler);
    },
    setAttribute(name, value) {
      this.attributes[name] = value;
    },
    getBoundingClientRect() {
      return { left: 120, right: 180, top: 40, bottom: 60 };
    },
    querySelector(selector) {
      return find(this, selector);
    },
    querySelectorAll(selector) {
      const found = [];
      collect(this, selector, found);
      return found;
    },
  };
  Object.defineProperty(element, 'className', {
    get: () => [...classes].join(' '),
    set: (value) => {
      classes.clear();
      String(value).split(/\s+/).filter(Boolean).forEach((name) => classes.add(name));
    },
  });
  return element;
}

function fire(element, type) {
  for (const handler of element.listeners[type] || []) handler({ target: element, preventDefault() {}, stopPropagation() {} });
}

test('the client scale item opens a panel with slider, presets, input and shortcuts', () => {
  const userMenu = createElement();
  userMenu.className = 'hidden absolute';
  const separator = createElement();
  separator.className = 'border-t border-zinc-800 my-1';
  const logout = createElement('button');
  logout.id = 'menuLogoutBtn';
  logout.previousElementSibling = separator;
  userMenu.appendChild(separator);
  userMenu.appendChild(logout);

  const documentElement = createElement();
  const head = createElement();
  const body = createElement();
  head.appendChild(userMenu);
  documentElement.appendChild(head);
  const document = {
    title: 'REVA',
    documentElement,
    head,
    body,
    children: [documentElement],
    listeners: {},
    getElementById(id) {
      if (id === 'userMenu') return userMenu;
      if (id === 'menuLogoutBtn') return logout;
      return find(document, `#${id}`);
    },
    createElement: (tag) => createElement(tag),
    addEventListener(type, handler) { (this.listeners[type] ||= []).push(handler); },
    querySelector(selector) { return find(document, selector); },
  };
  const sent = [];
  const store = new Map();
  const windowListeners = {};
  const sandbox = {
    window: null,
    document,
    MutationObserver: class { observe() {} },
    setTimeout: (handler) => handler(),
    JSON,
    Math,
    Number,
    isFinite,
    parseInt,
    String,
    console,
    localStorage: {
      getItem: (key) => (store.has(key) ? store.get(key) : null),
      setItem: (key, value) => store.set(key, String(value)),
    },
  };
  sandbox.window = {
    localStorage: sandbox.localStorage,
    chrome: { webview: { postMessage: (message) => sent.push(JSON.parse(message)) } },
    innerWidth: 1440,
    innerHeight: 900,
    addEventListener(type, handler) { (windowListeners[type] ||= []).push(handler); },
  };

  vm.runInNewContext(scaleScriptSource(), sandbox);

  const item = document.getElementById('revaScaleItem');
  assert.ok(item, 'a single Scale menu item is added');
  assert.equal(item.querySelector('.reva-scale-item-value').textContent, '100%');
  assert.deepEqual(sent.at(-1), { type: 'zoom', level: 1 });

  fire(item, 'click');
  const panel = document.body.querySelector('.reva-scale-panel');
  assert.ok(panel, 'clicking Scale adds the panel');
  assert.equal(panel.hidden, false);
  assert.equal(panel.querySelector('.reva-scale-panel-value').textContent, '100%');

  const slider = panel.querySelector('.reva-scale-slider');
  slider.value = '125';
  fire(slider, 'input');
  assert.equal(panel.querySelector('.reva-scale-panel-value').textContent, '125%');
  assert.deepEqual(sent.at(-1), { type: 'zoom', level: 1.25 });
  fire(slider, 'change');
  assert.equal(store.get('reva_client_scale'), '125');

  const preset = panel.querySelectorAll('.reva-scale-preset').find((button) => button.dataset.scale === '75');
  fire(preset, 'mouseenter');
  assert.equal(panel.querySelector('.reva-scale-panel-value').textContent, '75%');
  fire(preset, 'mouseleave');
  assert.equal(panel.querySelector('.reva-scale-panel-value').textContent, '125%');
  fire(preset, 'click');
  assert.equal(store.get('reva_client_scale'), '75');

  const number = panel.querySelector('.reva-scale-number');
  number.value = '140';
  fire(number, 'change');
  assert.equal(panel.querySelector('.reva-scale-panel-value').textContent, '140%');
  assert.deepEqual(sent.at(-1), { type: 'zoom', level: 1.4 });

  fire(panel.querySelector('.reva-scale-reset'), 'click');
  assert.equal(panel.querySelector('.reva-scale-panel-value').textContent, '100%');
  assert.equal(store.get('reva_client_scale'), '100');

  const keydown = document.listeners.keydown[0];
  const event = (key, code) => ({
    ctrlKey: true,
    altKey: false,
    key,
    code,
    prevented: false,
    preventDefault() { this.prevented = true; },
    stopPropagation() {},
  });
  const up = event('+', 'Equal');
  keydown(up);
  assert.ok(up.prevented, 'Ctrl++ is handled by the client');
  assert.equal(panel.querySelector('.reva-scale-panel-value').textContent, '110%');
  keydown(event('-', 'Minus'));
  assert.equal(panel.querySelector('.reva-scale-panel-value').textContent, '100%');
  keydown(event('0', 'Digit0'));
  assert.equal(panel.querySelector('.reva-scale-panel-value').textContent, '100%');

  for (const handler of document.listeners.click || []) handler({ target: document.body });
  assert.equal(panel.hidden, true, 'an outside click closes the scale panel');
});
