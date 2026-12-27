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

function createElement(tagName = 'div') {
  const element = {
    tagName: tagName.toUpperCase(),
    className: '',
    id: '',
    textContent: '',
    type: '',
    title: '',
    children: [],
    listeners: {},
    attributes: {},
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
    addEventListener(type, handler) {
      (this.listeners[type] ||= []).push(handler);
    },
    setAttribute(name, value) {
      this.attributes[name] = value;
    },
    classList: {
      contains: (name) => element.className.split(/\s+/).includes(name),
    },
    querySelector(selector) {
      return find(this, selector, true);
    },
    querySelectorAll(selector) {
      const found = [];
      collect(this, selector, found);
      return found;
    },
  };
  return element;
}

function matches(element, selector) {
  if (!selector) return false;
  if (selector.startsWith('.')) return element.className.split(/\s+/).includes(selector.slice(1));
  if (selector.startsWith('#')) return element.id === selector.slice(1);
  return element.tagName === selector.toUpperCase();
}

function find(element, selector, first) {
  for (const child of element.children) {
    if (matches(child, selector)) return child;
    const nested = find(child, selector, first);
    if (nested) return nested;
  }
  return null;
}

function collect(element, selector, found) {
  for (const child of element.children) {
    if (matches(child, selector)) found.push(child);
    collect(child, selector, found);
  }
}

function click(element) {
  for (const handler of element.listeners.click || []) handler();
}

test('the client scale script installs a menu, shortcuts and native zoom messages', () => {
  const userMenu = createElement();
  userMenu.className = 'hidden absolute';
  const separator = createElement();
  separator.className = 'border-t border-zinc-800 my-1';
  const logout = createElement('button');
  logout.id = 'menuLogoutBtn';
  separator.parentNode = userMenu;
  logout.parentNode = userMenu;
  logout.previousElementSibling = separator;
  userMenu.children.push(separator, logout);

  const documentElement = createElement();
  const head = createElement();
  const document = {
    title: 'REVA',
    documentElement,
    head,
    body: createElement(),
    children: [documentElement],
    listeners: {},
    getElementById: (id) => (id === 'userMenu' ? userMenu : id === 'menuLogoutBtn' ? logout : null),
    createElement: (tag) => createElement(tag),
    addEventListener(type, handler) { (this.listeners[type] ||= []).push(handler); },
    querySelector(selector) { return find(document, selector); },
  };
  head.children.push(userMenu);
  document.documentElement.children.push(head);
  const sent = [];
  const store = new Map();
  const sandbox = {
    window: null,
    document,
    MutationObserver: class { constructor(handler) { this.handler = handler; } observe() {} },
    setTimeout: (handler) => handler(),
    JSON,
    Math,
    isFinite,
    parseFloat,
    console,
    localStorage: {
      getItem: (key) => (store.has(key) ? store.get(key) : null),
      setItem: (key, value) => store.set(key, String(value)),
    },
  };
  sandbox.window = {
    localStorage: sandbox.localStorage,
    chrome: { webview: { postMessage: (message) => sent.push(JSON.parse(message)) } },
  };

  vm.runInNewContext(scaleScriptSource(), sandbox);

  const group = userMenu.querySelector('.reva-scale-group');
  assert.ok(group, 'scale group is added to the user menu');
  const value = group.querySelector('.reva-scale-value');
  assert.equal(value.textContent, '100%');
  assert.deepEqual(sent.at(-1), { type: 'zoom', level: 1 });

  const buttons = group.querySelectorAll('.reva-scale-btn');
  assert.equal(buttons.length, 3, 'scale shows smaller, value and bigger buttons');
  click(buttons[2]);
  assert.equal(value.textContent, '110%');
  assert.deepEqual(sent.at(-1), { type: 'zoom', level: 1.1 });
  click(buttons[1]);
  assert.equal(value.textContent, '100%');
  assert.deepEqual(sent.at(-1), { type: 'zoom', level: 1 });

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
  assert.equal(value.textContent, '110%');
  assert.deepEqual(sent.at(-1), { type: 'zoom', level: 1.1 });

  keydown(event('-', 'Minus'));
  assert.equal(value.textContent, '100%');
  keydown(event('0', 'Digit0'));
  assert.equal(value.textContent, '100%');
  assert.deepEqual(sent.at(-1), { type: 'zoom', level: 1 });
});
