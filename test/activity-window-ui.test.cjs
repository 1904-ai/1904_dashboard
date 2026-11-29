const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');

const ROOT = join(__dirname, '..');
const html = readFileSync(join(ROOT, 'activity.html'), 'utf8');
const preloadSource = readFileSync(join(ROOT, 'activity-preload.cjs'), 'utf8');
const mainSource = readFileSync(join(ROOT, 'main.cjs'), 'utf8');

function createElement(tag, id = '') {
  const listeners = new Map();
  const attrs = new Map();
  const classes = new Set();
  const el = {
    tagName: tag.toUpperCase(),
    id,
    parentNode: null,
    get className() { return [...classes].join(' '); },
    set className(value) {
      classes.clear();
      for (const token of String(value || '').split(/\s+/).filter(Boolean)) classes.add(token);
    },
    classList: {
      toggle(name, force) {
        const add = force === undefined ? !classes.has(name) : Boolean(force);
        if (add) classes.add(name);
        else classes.delete(name);
        return add;
      },
      contains(name) { return classes.has(name); },
    },
    disabled: false,
    hidden: false,
    open: false,
    title: '',
    textContent: '',
    type: '',
    scrollTop: 0,
    scrollHeight: 100,
    clientHeight: 100,
    dataset: {},
    children: [],
    get firstElementChild() { return el.children[0] ?? null; },
    get lastElementChild() { return el.children[el.children.length - 1] ?? null; },
    get nextElementSibling() {
      if (!el.parentNode) return null;
      const idx = el.parentNode.children.indexOf(el);
      return idx >= 0 ? el.parentNode.children[idx + 1] ?? null : null;
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    dispatchEvent(event) {
      for (const fn of listeners.get(event.type) ?? []) fn(event);
    },
    click() {
      el.dispatchEvent({ type: 'click', preventDefault() {} });
    },
    setAttribute(name, value) {
      attrs.set(name, String(value));
    },
    removeAttribute(name) {
      attrs.delete(name);
    },
    toggleAttribute(name, force) {
      const add = force === undefined ? !attrs.has(name) : Boolean(force);
      if (add) attrs.set(name, '');
      else attrs.delete(name);
      return add;
    },
    getAttribute(name) {
      return attrs.get(name) ?? null;
    },
    remove() {
      if (!el.parentNode) return;
      const idx = el.parentNode.children.indexOf(el);
      if (idx >= 0) el.parentNode.children.splice(idx, 1);
      el.parentNode = null;
    },
    append(...nodes) {
      for (const child of nodes) {
        if (child.parentNode) child.remove();
        child.parentNode = el;
        el.children.push(child);
      }
    },
    insertBefore(child, before) {
      if (child.parentNode) child.remove();
      child.parentNode = el;
      if (!before) {
        el.children.push(child);
        return child;
      }
      const idx = el.children.indexOf(before);
      if (idx < 0) el.children.push(child);
      else el.children.splice(idx, 0, child);
      return child;
    },
    replaceChildren(...nodes) {
      for (const old of el.children) old.parentNode = null;
      el.children = [];
      el.append(...nodes);
    },
  };
  return el;
}

function collectText(node) {
  if (!node) return '';
  if (!node.children.length) return node.textContent;
  return node.children.map(collectText).join('');
}

function findByClass(node, className) {
  if (!node) return null;
  if (node.classList?.contains(className)) return node;
  for (const child of node.children) {
    const found = findByClass(child, className);
    if (found) return found;
  }
  return null;
}

function loadActivityWindow({ snapshot } = {}) {
  const elements = new Map();
  for (const match of html.matchAll(/<([a-z0-9-]+)\b([^>]*)>/gi)) {
    const [, tag, rawAttrs] = match;
    const idMatch = /\bid="([^"]+)"/.exec(rawAttrs);
    if (!idMatch) continue;
    const el = createElement(tag, idMatch[1]);
    el.hidden = /\bhidden\b/.test(rawAttrs);
    el.open = /\bopen\b/.test(rawAttrs);
    elements.set(el.id, el);
  }

  const windowListeners = new Map();
  const ipcListeners = new Map();
  const sent = [];

  const document = {
    documentElement: { dataset: {} },
    getElementById(id) {
      const el = elements.get(id);
      if (!el) throw new Error(`Missing element #${id} in activity.html`);
      return el;
    },
    createElement(tag) {
      return createElement(tag);
    },
  };

  const ipcRenderer = {
    async invoke(channel) {
      if (channel === '1904:activity-snapshot') return snapshot;
      return null;
    },
    send(channel, ...args) {
      sent.push({ channel, args });
    },
    on(channel, fn) {
      ipcListeners.set(channel, fn);
    },
  };

  const sandbox = {
    document,
    window: {
      addEventListener(type, fn) {
        if (!windowListeners.has(type)) windowListeners.set(type, []);
        windowListeners.get(type).push(fn);
      },
    },
    require(name) {
      if (name === 'electron') return { ipcRenderer };
      throw new Error(`Unexpected require(${name})`);
    },
    console,
    Date,
    Map,
    Set,
    Number,
    String,
    Boolean,
    Array,
    Object,
    Promise,
  };

  vm.runInNewContext(preloadSource, sandbox, { filename: 'activity-preload.cjs' });
  for (const fn of windowListeners.get('DOMContentLoaded') ?? []) fn();

  const flush = async () => {
    for (let i = 0; i < 6; i++) await new Promise(resolve => setImmediate(resolve));
  };

  return {
    $: id => document.getElementById(id),
    sent,
    flush,
    emitState(state) {
      ipcListeners.get('1904:activity-state')?.({}, state);
    },
    emitOutput(batch) {
      ipcListeners.get('1904:activity-output')?.({}, batch);
    },
  };
}

function makeRun(id, status, overrides = {}) {
  return {
    id,
    status,
    kind: 'deploy',
    task: { title: overrides.title ?? `Deploy ${id}` },
    sender: { name: 'You' },
    app: { name: 'Realzy' },
    access: 'full',
    network: true,
    command: overrides.command ?? 'git pull --ff-only\ndocker compose up -d --build',
    cwd: 'C:\\Users\\demo\\AppData\\Local\\Temp\\1904-deploy',
    outside: false,
    reason: 'You started this deploy from 1904 Desktop.',
    approval: 'manual',
    exitCode: status === 'done' ? 0 : status === 'failed' ? 1 : null,
    durationMs: status === 'running' ? undefined : 12_400,
    output: overrides.output ?? [],
  };
}

function baseState({ runs = [], history = [], seq = 1 } = {}) {
  return {
    seq,
    connection: { connected: true, paused: false, text: 'Connected to 1904 as Workstation-26.' },
    away: [],
    allowances: [],
    runs,
    history,
    folders: [],
  };
}

test('Computer Activity window opens 200px wider and taller with a larger running output area', () => {
  const winMatch = /function showActivity\([^)]*\)[\s\S]*?new BrowserWindow\(\{([\s\S]*?)\}\);/.exec(mainSource);
  assert.ok(winMatch, 'showActivity BrowserWindow declaration exists');
  const width = Number(/\bwidth:\s*(\d+)/.exec(winMatch[1])?.[1]);
  const height = Number(/\bheight:\s*(\d+)/.exec(winMatch[1])?.[1]);
  assert.equal(width, 960, `expected Computer Activity window width 960 (760 + 200), got ${width}`);
  assert.ok(height >= 800, `expected taller Computer Activity window height (>= 800), got ${height}`);
  assert.match(html, /#runs\s+\.run\s+\.output\s*\{[^}]*max-height:\s*max\(400px,/, 'current run output pane grows taller than 320px');
  assert.match(html, /#runs\s+\.run\[data-status="running"\]\s+\.output\s*\{[^}]*min-height:\s*260px/, 'running command output has a generous minimum height');
  assert.match(html, /<details id="history-details" class="history-disclosure">/, 'past commands disclosure starts collapsed without open attribute');
  assert.doesNotMatch(preloadSource, /innerHTML/, 'activity-preload never parses untrusted text as HTML');
});

test('Only the current running command is shown expanded while past session runs and log history collapse by default', async () => {
  const ui = loadActivityWindow({
    snapshot: baseState({
      runs: [
        makeRun('run_now', 'running', { title: 'Deploy Realzy', output: [{ stream: 'stdout', text: '#17 CACHED\n' }] }),
        makeRun('run_prev_1', 'done', { title: 'Earlier deploy 1' }),
        makeRun('run_prev_2', 'failed', { title: 'Earlier deploy 2' }),
      ],
      history: [
        makeRun('hist_1', 'done', { title: 'Yesterday deploy 1', output: [{ stream: 'stdout', text: 'done\n' }] }),
        makeRun('hist_2', 'done', { title: 'Yesterday deploy 2' }),
      ],
    }),
  });
  await ui.flush();

  assert.equal(ui.$('runs').children.length, 1);
  assert.equal(findByClass(ui.$('runs').children[0], 'run-title').textContent, 'Deploy Realzy');
  assert.equal(ui.$('runs-empty').hidden, true);

  assert.equal(ui.$('past-runs').children.length, 2);
  assert.equal(ui.$('past-runs').hidden, false);
  assert.equal(ui.$('history').children.length, 2);
  assert.equal(ui.$('history').hidden, false);

  assert.equal(ui.$('history-section').hidden, false);
  assert.equal(ui.$('history-count').textContent, '4');
  assert.equal(ui.$('history-details').open, false, 'past commands disclosure is collapsed by default');
});

test('Finishing a run keeps it in view; starting the next run moves it into collapsed past commands with output intact', async () => {
  const ui = loadActivityWindow({
    snapshot: baseState({
      seq: 2,
      runs: [
        makeRun('run_1', 'running', { title: 'Deploy Realzy #1', output: [{ stream: 'stdout', text: 'step 1\n' }] }),
        makeRun('run_0', 'done', { title: 'Deploy Realzy #0' }),
      ],
      history: [makeRun('hist_0', 'done', { title: 'Old deploy' })],
    }),
  });
  await ui.flush();

  ui.emitOutput({ seq: 3, chunks: [{ id: 'run_1', stream: 'stdout', text: 'step 2\n' }] });
  assert.equal(collectText(findByClass(ui.$('runs').children[0], 'output')), 'step 1\nstep 2\n');

  // run_1 finishes: it must remain visible as the current run so it does not vanish while being watched.
  ui.emitState(baseState({
    runs: [
      makeRun('run_1', 'done', { title: 'Deploy Realzy #1' }),
      makeRun('run_0', 'done', { title: 'Deploy Realzy #0' }),
    ],
    history: [makeRun('hist_0', 'done', { title: 'Old deploy' })],
  }));

  assert.equal(ui.$('runs').children.length, 1);
  assert.equal(findByClass(ui.$('runs').children[0], 'run-title').textContent, 'Deploy Realzy #1');
  assert.equal(collectText(findByClass(ui.$('runs').children[0], 'output')), 'step 1\nstep 2\n');
  assert.equal(ui.$('history-count').textContent, '2');

  // A new run starts: run_1 moves into #past-runs with its streamed output preserved.
  ui.emitState(baseState({
    runs: [
      makeRun('run_2', 'running', { title: 'Deploy Realzy #2' }),
      makeRun('run_1', 'done', { title: 'Deploy Realzy #1' }),
      makeRun('run_0', 'done', { title: 'Deploy Realzy #0' }),
    ],
    history: [makeRun('hist_0', 'done', { title: 'Old deploy' })],
  }));

  assert.equal(ui.$('runs').children.length, 1);
  assert.equal(findByClass(ui.$('runs').children[0], 'run-title').textContent, 'Deploy Realzy #2');
  assert.equal(ui.$('past-runs').children.length, 2);
  assert.equal(findByClass(ui.$('past-runs').children[0], 'run-title').textContent, 'Deploy Realzy #1');
  assert.equal(collectText(findByClass(ui.$('past-runs').children[0], 'output')), 'step 1\nstep 2\n');
  assert.equal(ui.$('history-count').textContent, '3');
  assert.equal(ui.$('history-details').open, false);
});

test('Expanding past commands stays open across updates, and empty/history-only states toggle visibility cleanly', async () => {
  const ui = loadActivityWindow({
    snapshot: baseState({
      runs: [],
      history: [
        makeRun('hist_1', 'done', { title: 'Past 1' }),
        makeRun('hist_2', 'done', { title: 'Past 2' }),
      ],
    }),
  });
  await ui.flush();

  assert.equal(ui.$('runs').children.length, 0);
  assert.equal(ui.$('runs-empty').hidden, false);
  assert.equal(ui.$('past-runs').hidden, true);
  assert.equal(ui.$('history').children.length, 2);
  assert.equal(ui.$('history-section').hidden, false);
  assert.equal(ui.$('history-count').textContent, '2');
  assert.equal(ui.$('history-details').open, false);

  // User expands Past commands; subsequent state refreshes preserve open state.
  ui.$('history-details').open = true;
  ui.emitState(baseState({
    runs: [makeRun('run_live', 'running', { title: 'Live run' })],
    history: [
      makeRun('hist_1', 'done', { title: 'Past 1' }),
      makeRun('hist_2', 'done', { title: 'Past 2' }),
    ],
  }));
  assert.equal(ui.$('history-details').open, true);
  assert.equal(ui.$('runs').children.length, 1);

  // When both past runs and history are empty, the Past commands section hides.
  ui.emitState(baseState({ runs: [], history: [] }));
  assert.equal(ui.$('history-section').hidden, true);
  assert.equal(ui.$('runs-empty').hidden, false);
});
