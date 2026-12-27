import { assemble, stripComment, toIntelHex } from './sim/asm.js';
import { Machine } from './sim/machine.js';
import * as i8085 from './sim/i8085.js';
import * as i8051 from './sim/i8051.js';
import { PROGRAMS } from './programs.js';
import { WALKTHROUGH, TIPS, ABOUT } from './guide.js';

const CHIPS = { 8085: i8085, 8051: i8051 };
const $ = (id) => document.getElementById(id);
const hex = (n, w = 2) => n.toString(16).toUpperCase().padStart(w, '0');
const store = {
  get(key) { try { return localStorage.getItem(`simlab.${key}`); } catch { return null; } },
  set(key, value) { try { localStorage.setItem(`simlab.${key}`, value); } catch { /* private mode: nothing is remembered */ } },
};

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') node.className = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else if (k in node && k !== 'list' && k !== 'role') node[k] = v;
    else node.setAttribute(k, v);
  }
  node.append(...children);
  return node;
}
function icon(name) {
  const t = document.createElement('template');
  t.innerHTML = `<svg class="icon" aria-hidden="true"><use href="#i-${name}"/></svg>`;
  return t.content.firstChild;
}

let chip = document.body.dataset.device;
let machine;
let program;
let fresh = false; // the machine holds the program that is in the editor
let running = null;
let message = null;
let space = '';
let tab = 'memory';
let ran = null; // what the last step did, for the explanation line
const phone = matchMedia('(max-width: 860px)');
const calm = matchMedia('(prefers-reduced-motion: reduce)');
const code = $('code');

// Seven-segment digits

const SEGMENTS = {
  a: '8,4 34,4 30,10 12,10', b: '36,6 36,32 30,29 30,12', c: '34,38 33,62 28,56 28,41', d: '4,66 30,66 26,60 9,60',
  e: '3,38 9,41 8,56 2,62', f: '6,6 11,12 10,29 4,32', g: '8,35 11,32 28,32 32,35 28,38 11,38',
};
const SHAPES = ['abcdef', 'bc', 'abged', 'abgcd', 'fgbc', 'afgcd', 'afgedc', 'abc', 'abcdefg', 'abcdfg', 'abcefg', 'cdefg', 'adef', 'bcdeg', 'adefg', 'aefg'];

function digit(withPoint = false) {
  const t = document.createElement('template');
  const point = withPoint ? '<circle class="seg" data-s="p" cx="37" cy="66" r="3"/>' : '';
  t.innerHTML = `<svg viewBox="0 0 42 70" aria-hidden="true">${Object.entries(SEGMENTS).map(([s, p]) => `<polygon class="seg" data-s="${s}" points="${p}"/>`).join('')}${point}</svg>`;
  return t.content.firstChild;
}
const light = (svg, lit) => { for (const s of svg.children) s.classList.toggle('on', lit.includes(s.dataset.s)); };

const digits = [...document.querySelectorAll('.digits')].map((box) => {
  for (let i = 0; i < +box.dataset.digits; i++) box.append(digit());
  return box;
});
function showDigits(box, text) {
  if (box.dataset.shown === text) return;
  box.dataset.shown = text;
  [...text].forEach((c, i) => light(box.children[i], SHAPES[parseInt(c, 16)]));
}

// Editor

let paintedLine = 0;

function paintEditor() {
  const lines = code.value.split('\n');
  const byLine = new Map(program.lines.map((l) => [l.line, l]));
  const bad = new Set(program.errors.map((e) => e.line));
  $('paint').replaceChildren(...lines.map((text, i) => {
    const row = el('div', { class: bad.has(i + 1) ? 'bad' : '' });
    const m = /^(\s*[A-Za-z_?][\w?]*\s*:)?((?:'[^']*'|"[^"]*"|[^;'"]|['"])*?)(;.*)?$/.exec(text);
    if (m?.[1]) row.append(el('span', { class: 'l' }, m[1]));
    row.append(el('span', {}, m ? m[2] : text));
    if (m?.[3]) row.append(el('span', { class: 'c' }, m[3]));
    return row;
  }));
  $('gutter').replaceChildren(...lines.map((_, i) => {
    const n = i + 1;
    const l = byLine.get(n);
    const bytes = l ? [...l.bytes].slice(0, 3).map((b) => hex(b)).join(' ') + (l.bytes.length > 3 ? ' …' : '') : '';
    const on = machine.breakpoints.has(n);
    return el('div', { class: bad.has(n) ? 'g bad' : 'g' },
      el('button', { type: 'button', 'data-line': n, 'aria-pressed': on, 'aria-label': `Breakpoint on line ${n}`, tabIndex: n === 1 ? 0 : -1 }, String(n)),
      el('span', {}, l ? hex(l.addr, 4) : ''), el('span', {}, bytes));
  }));
  paintedLine = 0;
  paintLine();
}

function paintLine(scroll = false) {
  const line = fresh && program.ok ? machine.line ?? 0 : 0;
  if (line !== paintedLine) {
    for (const box of [$('paint'), $('gutter')]) {
      box.children[paintedLine - 1]?.classList.remove('now');
      box.children[line - 1]?.classList.add('now');
    }
    paintedLine = line;
  }
  if (scroll && line) {
    const box = $('editor');
    const y = 12 + (line - 1) * 24;
    if (y < box.scrollTop + 24 || y > box.scrollTop + box.clientHeight - 72) box.scrollTop = y - box.clientHeight / 3;
  }
}

function build() {
  program = assemble(code.value, CHIPS[chip].isa);
  const last = code.value.split('\n').length;
  for (const b of machine.breakpoints) if (b > last) machine.breakpoints.delete(b);
}

// Loads what is in the editor. The machine only changes when the program does.
function sync() {
  if (fresh) return program.ok;
  if (!program.ok) {
    say('Fix the marked lines first', true);
    render();
    return false;
  }
  machine.load(program);
  fresh = true;
  return true;
}

function edited() {
  pause();
  fresh = false;
  message = null;
  ran = null;
  build();
  if (program.ok) { machine.load(program); fresh = true; }
  store.set(`code.${chip}`, code.value);
  paintEditor();
  render();
}

let editTimer;
code.addEventListener('input', () => {
  pause();
  // Keep the layers the same size while typing, then assemble when there's a short break.
  const rows = code.value.split('\n');
  $('paint').replaceChildren(...rows.map((t) => el('div', {}, el('span', {}, t))));
  paintedLine = 0;
  fresh = false;
  clearTimeout(editTimer);
  editTimer = setTimeout(edited, 200);
});
function settle() {
  if (!editTimer) return;
  clearTimeout(editTimer);
  editTimer = null;
  if (!fresh) edited();
}
code.addEventListener('keydown', (e) => {
  if (e.key !== 'Tab' || e.shiftKey || e.ctrlKey || e.altKey || e.metaKey) return;
  // Escape then Tab leaves the editor, so the keyboard is never trapped.
  if (code.dataset.leave) return;
  e.preventDefault();
  const at = code.selectionStart - (code.value.lastIndexOf('\n', code.selectionStart - 1) + 1);
  document.execCommand('insertText', false, ' '.repeat(8 - (at % 8)));
});
code.addEventListener('keyup', (e) => { if (e.key === 'Escape') code.dataset.leave = '1'; else if (e.key !== 'Tab') delete code.dataset.leave; });
code.addEventListener('blur', () => { delete code.dataset.leave; });

$('gutter').addEventListener('click', (e) => {
  const button = e.target.closest('button');
  if (!button) return;
  settle();
  const line = +button.dataset.line;
  if (machine.breakpoints.has(line)) machine.breakpoints.delete(line);
  else if (program.ok && !program.lines.some((l) => l.line === line && !l.data)) say(`Line ${line} has no instruction to stop at`, true);
  else machine.breakpoints.add(line);
  $('gutter').children[line - 1]?.firstChild.setAttribute('aria-pressed', machine.breakpoints.has(line));
  render();
});
$('gutter').addEventListener('keydown', (e) => {
  const move = { ArrowDown: 1, ArrowUp: -1 }[e.key];
  const next = move && $('gutter').children[+e.target.dataset.line - 1 + move]?.firstChild;
  if (!next) return;
  e.preventDefault();
  e.target.tabIndex = -1;
  next.tabIndex = 0;
  next.focus();
});

function goToLine(line) {
  const start = code.value.split('\n').slice(0, line - 1).join('\n').length + (line > 1 ? 1 : 0);
  code.focus();
  code.setSelectionRange(start, start);
  $('editor').scrollTop = Math.max(0, (line - 4) * 24);
}

// Running

const say = (text, warn = false) => { message = { text, warn }; };
const REASONS = {
  finished: () => say('Finished. Press Run to start again, or Back to look at how it got here'),
  parked: (s) => say(`Finished. Line ${s.line} jumps to itself, so the program stays there`),
  breakpoint: (s) => say(`Stopped at the breakpoint on line ${s.line}`),
  outside: (s) => say(`The program ran on to ${hex(s.pc, 4)}H, where there's no code. End it with ${chip === '8085' ? 'HLT' : 'a line like DONE: SJMP DONE'}`, true),
  error: (s) => say(s.message, true),
  step: () => { message = null; },
};
let ended = false;
function stopped(result) {
  ended = ['finished', 'parked', 'outside', 'error'].includes(result.reason);
  REASONS[result.reason]?.(result);
  const lost = ['outside', 'error'].includes(result.reason) && machine.overwritten();
  if (lost) say(`The program wrote over its own code on line ${lost.line}. Check for a PUSH or CALL that repeats without a POP or RET`, true);
}

function step() {
  settle();
  if (running) { pause(); render(); return; }
  if (!sync()) return;
  if (ended && machine.cpu.halted) { say('The program has finished. Press Run to start again'); render(); return; }
  const text = machine.cpu.halted ? '' : machine.cpu.disassemble(machine.cpu.pc).text;
  const old = new Map(registers().map((r) => [r.name, r]));
  stopped(machine.step());
  ran = text && !message?.warn ? { text, changes: changes(old) } : null;
  render(true);
}

// "A 05 → 08", for everything the last step touched
function changes(old) {
  const out = [];
  for (const r of machine.cpu.registers()) {
    const was = old.get(r.name)?.value;
    if (!['PC', 'PSW'].includes(r.name) && was !== r.value) out.push(`${r.name} ${hex(was, r.bits / 4)} → ${hex(r.value, r.bits / 4)}`);
  }
  for (const [id, addr, was] of machine.lastWrites) {
    if (id === 'iram' && addr < 0x20) continue; // already listed as R0 to R7
    out.push(`memory ${hex(addr, id === 'iram' ? 2 : 4)} ${hex(was)} → ${hex(machine.cpu.read(id, addr))}`);
  }
  for (const f of machine.cpu.flags()) if (machine.before.get(f.name) !== f.value) out.push(`${f.name} turned ${f.value ? 'on' : 'off'}`);
  return out;
}

function stepBack() {
  settle();
  if (running) pause();
  if (!fresh) return;
  if (machine.stepBack()) { message = null; ended = false; ran = null; }
  render(true);
}

function reset() {
  settle();
  pause();
  machine.reset();
  ended = false;
  message = null;
  ran = null;
  render(true);
}

function run(until = null) {
  settle();
  if (running) { pause(); render(true); return; }
  if (!sync()) return;
  if (ended) { machine.reset(); ended = false; }
  message = null;
  ran = null;
  machine.mark();
  running = { until, first: true, last: performance.now(), owed: 0 };
  running.frame = requestAnimationFrame(tick);
  render();
}

function pause() {
  if (!running) return;
  cancelAnimationFrame(running.frame);
  running = null;
  message = null;
}

function tick(now) {
  const elapsed = Math.min(now - running.last, 100) / 1000;
  running.last = now;
  const speed = $('speed').value;
  let stop = null;
  const go = (limits) => {
    stop = machine.run({ ...limits, until: running.until, first: running.first });
    running.first = false;
  };
  if (speed === 'max') go({ ms: 12 });
  else if (speed === 'real') {
    const { cpu } = machine;
    running.owed = Math.min(running.owed + elapsed * cpu.clockHz / (cpu.clocksPerCycle ?? 1), cpu.clockHz);
    const before = cpu.cycles;
    if (running.owed >= 1) go({ cycles: running.owed, ms: 12 });
    running.owed -= cpu.cycles - before;
  } else {
    running.owed += elapsed * +speed;
    if (running.first) running.owed = 1;
    const steps = Math.floor(running.owed);
    if (steps) {
      machine.mark();
      go({ steps });
      running.owed -= steps;
    }
  }
  if (stop) {
    running = null;
    stopped(stop);
    render(true);
    return;
  }
  render(+speed <= 10);
  running.frame = requestAnimationFrame(tick);
}

function stepOver() {
  settle();
  if (running) { pause(); render(); return; }
  if (!sync()) return;
  const until = machine.stepOverTarget();
  if (until) run(until); else step();
}

$('run').addEventListener('click', () => run());
$('over').addEventListener('click', stepOver);
for (const [id, action] of [['step', step], ['back', stepBack]]) {
  // Hold the button to keep going
  let timer;
  let held = false;
  const release = () => { clearInterval(timer); clearTimeout(timer); };
  $(id).addEventListener('pointerdown', (e) => {
    if (e.button) return;
    held = false;
    timer = setTimeout(() => { timer = setInterval(() => { held = true; if (ended && id === 'step') release(); else action(); }, 140); }, 450);
  });
  for (const type of ['pointerup', 'pointerleave', 'pointercancel']) $(id).addEventListener(type, release);
  $(id).addEventListener('contextmenu', (e) => e.preventDefault());
  $(id).addEventListener('click', () => { if (!held) action(); held = false; });
}
$('reset').addEventListener('click', reset);
addEventListener('keydown', (e) => {
  if (e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return;
  const action = { F7: stepBack, F8: () => run(), F9: stepOver, F10: step }[e.key];
  if (!action) return;
  e.preventDefault();
  if (!e.repeat || e.key === 'F10' || e.key === 'F7') action();
});

// Showing the state

const boxes = new Map();

// The 8085's M is the memory byte HL points at. Trainer kits show it next to the registers.
function registers() {
  const list = machine.cpu.registers();
  if (chip !== '8085') return list;
  const get = (n) => list.find((r) => r.name === n).value;
  const at = (get('H') << 8) | get('L');
  return [...list.slice(0, 7), { name: 'M', bits: 8, at, value: machine.cpu.read('mem', at) }, ...list.slice(7)];
}
function buildRegisters() {
  boxes.clear();
  $('registers').replaceChildren(...registers().map((r) => {
    const width = r.bits / 4;
    const input = el('input', { id: `r-${r.name}`, maxLength: width, autocomplete: 'off', spellcheck: false });
    input.addEventListener('focus', () => input.select());
    input.addEventListener('change', () => {
      const v = parseInt(input.value, 16);
      if (/^[0-9A-F]+$/i.test(input.value.trim()) && sync()) { 
        pause();
        if (r.name === 'M') machine.poke('mem', registers().find((x) => x.name === 'M').at, v);
        else machine.change((cpu) => cpu.setRegister(r.name, v));
        ended = false;
      }
      render();
    });
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') input.blur(); });
    const name = el('button', { type: 'button', 'aria-label': `What is ${r.name}?`, onclick: () => about(r.name, name) }, r.name);
    input.setAttribute('aria-label', r.name);
    const box = el('div', { class: 'reg' }, name, input);
    boxes.set(r.name, { box, input, width });
    return box;
  }));
  $('flags').replaceChildren(...machine.cpu.flags().map((f) => {
    const value = el('b');
    const box = el('button', { type: 'button', onclick: () => about(f.name, box) }, el('span', { class: 'led' }), f.name, value);
    boxes.set(f.name, { box, value });
    return box;
  }));
  const small = registers().filter((r) => r.bits === 8 && !['SP', 'PSW', ...(chip === '8051' ? ['B'] : [])].includes(r.name));
  $('mini').style.setProperty('--n', small.length);
  $('mini').replaceChildren(
    el('span', { class: 'mini-regs' }, ...small.map((r) => { const b = boxes.get(r.name); b.small = el('b'); b.cell = el('span', {}, r.name, b.small); return b.cell; })),
    el('span', { class: 'mini-flags' }, ...machine.cpu.flags().map((f) => { const b = boxes.get(f.name); b.cell = el('span', {}, el('span', { class: 'led' }), f.name); return b.cell; })));
}

// A changed value slides in, so the eye catches it
function nudge(node) {
  if (!calm.matches && !running) node.animate([{ transform: 'translateY(-8px)', opacity: 0.2 }, { transform: 'none', opacity: 1 }], { duration: 220, easing: 'cubic-bezier(.22, 1, .36, 1)' });
}

function render(follow = false) {
  const { cpu } = machine;
  for (const r of registers()) {
    const b = boxes.get(r.name);
    const text = hex(r.value, b.width);
    const isNew = !['PC', 'M'].includes(r.name) && machine.before.get(r.name) !== r.value;
    if (b.input.value !== text && document.activeElement !== b.input) {
      b.input.value = text;
      if (isNew) nudge(b.input);
    }
    b.box.classList.toggle('changed', isNew);
    if (b.small) {
      if (b.small.textContent !== text) { b.small.textContent = text; if (isNew) nudge(b.small); }
      b.cell.classList.toggle('changed', isNew);
    }
  }
  for (const f of cpu.flags()) {
    const b = boxes.get(f.name);
    for (const node of [b.box, b.cell]) {
      node.classList.toggle('on', !!f.value);
      node.classList.toggle('changed', machine.before.get(f.name) !== f.value);
    }
    b.value.textContent = f.value;
  }
  const data = cpu.read(machine.codeSpace, cpu.pc);
  showDigits(digits[0], hex(cpu.pc, 4));
  showDigits(digits[1], hex(data));
  $('display').setAttribute('aria-label', `Address ${hex(cpu.pc, 4)}, data ${hex(data)}`);

  paintLine(follow);
  renderStatus();
  if (tab === 'memory') { showLook(); renderMemory(follow); }
  if (tab === 'board') renderBoard();
  if (tab === 'interrupts') renderInterrupts();
  checkGuide();
}

function renderStatus() {
  const { cpu } = machine;
  const label = running ? 'Pause' : 'Run';
  if ($('run').lastElementChild.textContent !== label) $('run').replaceChildren(icon(running ? 'pause' : 'play'), el('span', {}, label));
  $('step').disabled = $('over').disabled = !!running;
  $('back').disabled = !!running || !fresh || !machine.canStepBack;

  const size = program.lines.reduce((n, l) => n + l.bytes.length, 0);
  let text = message?.text;
  if (!text) {
    if (running) text = cpu.halted ? 'Waiting for an interrupt' : 'Running';
    else if (!program.ok) text = program.errors.length === 1 ? '1 line needs fixing' : `${program.errors.length} lines need fixing`;
    else if (machine.canStepBack) text = machine.line ? `Paused at line ${machine.line}` : 'Paused';
    else text = `Ready, ${size} bytes`;
  }
  if ($('status').textContent !== text) $('status').textContent = text;
  $('status').classList.toggle('warn', !!message?.warn || (!message && !program.ok));

  const seconds = cpu.cycles * (cpu.clocksPerCycle ?? 1) / cpu.clockHz;
  const time = seconds < 1e-3 ? `${(seconds * 1e6).toFixed(1)} µs` : seconds < 1 ? `${(seconds * 1e3).toFixed(1)} ms` : `${seconds.toFixed(1)} s`;
  $('counts').textContent = cpu.instructions ? `${cpu.instructions.toLocaleString('en')} instructions, ${cpu.cycles.toLocaleString('en')} ${chip === '8085' ? 'T-states' : 'machine cycles'}, ${time}` : '';

  const list = $('problems');
  const problems = [...program.errors, ...program.warnings];
  list.hidden = !problems.length;
  const key = problems.map((e) => e.line + e.message).join('|');
  if (list.dataset.key !== key) {
    list.dataset.key = key;
    list.replaceChildren(...problems.map((e) => el('li', {}, el('button', { type: 'button', onclick: () => goToLine(e.line) }, icon('alert'), el('b', {}, `Line ${e.line}`), el('span', {}, e.message)))));
  }
  explain();
}

// The programmer's own note on a line, if there is one
function note(line) {
  const text = line ? code.value.split('\n')[line - 1] ?? '' : '';
  const plain = stripComment(text);
  const own = text.slice(plain.length + 1).trim();
  return own && own[0].toUpperCase() + own.slice(1);
}

function explain() {
  const { cpu } = machine;
  const { describe } = CHIPS[chip].isa;
  const box = $('explain');
  let key = '';
  let next = [];
  if (running && +$('speed').value !== 2) key = 'running';
  else if (program.ok && fresh && machine.known[cpu.pc] && !cpu.halted && !ended) {
    const { text } = cpu.disassemble(cpu.pc);
    key = `${cpu.pc}${text}`;
    next = [el('span', { class: 'tag' }, 'Next'), el('code', {}, text), note(machine.line) || (describe[text.split(/\s/)[0].toUpperCase()] ?? '')];
  }
  if (ran) key += `|${cpu.instructions}`;
  box.hidden = !program.ok || (!next.length && !ran && (phone.matches || !running));
  if (box.dataset.key === key) return;
  box.dataset.key = key;
  $('ran').hidden = !ran;
  if (ran) $('ran').replaceChildren(el('span', { class: 'tag' }, 'Just ran'), el('code', {}, ran.text), ran.changes.join(', ') || 'No register, flag or memory cell changed');
  $('next').hidden = !next.length;
  $('next').replaceChildren(...next);
}

// A tap on a register or flag name says what it is for

function about(name, anchor) {
  const flag = machine.cpu.flags().find((f) => f.name === name);
  const box = $('about');
  const parts = [el('h2', {}, flag ? `${name}, the ${flag.label.toLowerCase()} flag` : name), el('p', {}, ABOUT[chip][name] ?? '')];
  if (flag) {
    parts.push(el('button', { type: 'button', class: 'button', onclick: () => {
      box.hidePopover();
      if (!sync()) return;
      pause();
      machine.change((cpu) => cpu.setFlag(name, flag.value ? 0 : 1));
      render();
    } }, flag.value ? 'Turn it off' : 'Turn it on'));
  } else if (name !== 'PC') parts.push(el('p', { class: 'hint' }, 'You can type a new value over the old one'));
  box.replaceChildren(...parts);
  box.showPopover();
  const r = anchor.getBoundingClientRect();
  box.style.left = `${Math.max(16, Math.min(r.left, innerWidth - box.offsetWidth - 16))}px`;
  box.style.top = `${r.bottom + 4 + box.offsetHeight > innerHeight ? Math.max(8, r.top - box.offsetHeight - 12) : r.bottom}px`;
}

// Memory

const ROW = 24;
const small = matchMedia('(max-width: 560px)');
const columns = () => (small.matches ? 8 : 16);
const spaceInfo = () => machine.cpu.spaces.find((s) => s.id === space);

function buildMemory() {
  const { spaces } = machine.cpu;
  if (!spaces.some((s) => s.id === space)) space = chip === '8051' ? 'iram' : spaces[0].id;
  $('space').replaceChildren(...spaces.map((s) => el('option', { value: s.id, selected: s.id === space }, s.label)));
  $('space').hidden = spaces.length < 2;
  $('goto-addr').placeholder = { mem: '2050', iram: '30', sfr: '90' }[space] ?? '0000';
  const cols = columns();
  $('p-memory').style.setProperty('--cols', cols);
  $('mem-head').replaceChildren(el('span'), ...Array.from({ length: cols }, (_, i) => el('span', {}, i.toString(16).toUpperCase())));
  document.querySelector('.mem-size').style.height = `${Math.ceil(spaceInfo().size / cols) * ROW}px`;
}

function pointers() {
  const regs = new Map(machine.cpu.registers().map((r) => [r.name, r.value]));
  if (chip === '8085') return new Set([(regs.get('H') << 8) | regs.get('L')]);
  return new Set(space === 'iram' ? [regs.get('R0'), regs.get('R1')] : space === 'sfr' ? [] : [regs.get('DPTR')]);
}

function renderMemory(follow = false) {
  const box = $('memory');
  if (box.querySelector('input')) return;
  const info = spaceInfo();
  const base = info.base ?? 0;
  const cols = columns();
  const wrote = new Set(machine.written.filter((w) => w[0] === space).map((w) => w[1]));
  // R0 to R7 live in the first bytes of internal RAM. They have their own place, so don't jump there.
  const target = [...wrote].find((a) => space !== 'iram' || a >= 0x20);
  if (follow && target !== undefined) reveal(target);
  const first = Math.floor(box.scrollTop / ROW);
  const rows = Math.min(Math.ceil(info.size / cols) - first, Math.ceil((box.clientHeight || 264) / ROW) + 1);
  const ptr = pointers();
  const pc = space === machine.codeSpace ? machine.cpu.pc : -1;
  const list = $('mem-rows');
  list.style.top = `${first * ROW}px`;
  while (list.children.length > rows) list.lastChild.remove();
  while (list.children.length < rows) list.append(el('div', { class: 'm' }));
  for (let r = 0; r < rows; r++) {
    const row = list.children[r];
    const start = base + (first + r) * cols;
    if (row.children.length !== cols + 1) row.replaceChildren(el('span'), ...Array.from({ length: cols }, () => el('button', { type: 'button', tabIndex: -1 })));
    row.firstChild.textContent = hex(start, info.size > 256 ? 4 : 2);
    for (let c = 0; c < cols; c++) {
      const addr = start + c;
      const cell = row.children[c + 1];
      const v = machine.cpu.read(space, addr);
      const text = hex(v);
      if (cell.textContent !== text) cell.textContent = text;
      cell.dataset.addr = addr;
      const cls = wrote.has(addr) ? 'wrote' : addr === pc ? 'pc' : ptr.has(addr) ? 'ptr' : v ? '' : 'zero';
      if (cell.className !== cls) cell.className = cls;
    }
  }
}

function reveal(addr) {
  const box = $('memory');
  const y = Math.floor((addr - (spaceInfo().base ?? 0)) / columns()) * ROW;
  if (y < box.scrollTop || y > box.scrollTop + box.clientHeight - ROW) box.scrollTop = Math.max(0, y - ROW * 2);
}

function goToMemory(text, id = space) {
  const v = parseInt(text, 16);
  const info = machine.cpu.spaces.find((s) => s.id === id);
  if (!/^[0-9A-F]+H?$/i.test(text.trim()) || v < (info.base ?? 0) || v >= (info.base ?? 0) + info.size) {
    toast(`${info.label} goes from ${hex(info.base ?? 0, 4)} to ${hex((info.base ?? 0) + info.size - 1, 4)}`);
    return;
  }
  if (id !== space) { space = id; buildMemory(); }
  lookAt = v;
  showLook();
}
// The list can't scroll while its tab is hidden, so remember where to go
let lookAt = null;
function showLook() {
  if (lookAt === null || !$('memory').clientHeight) return;
  $('memory').scrollTop = Math.floor((lookAt - (spaceInfo().base ?? 0)) / columns()) * ROW;
  lookAt = null;
  renderMemory();
}

function editCell(addr) {
  const info = spaceInfo();
  const base = info.base ?? 0;
  if (addr < base || addr >= base + info.size || !sync()) return;
  pause();
  reveal(addr);
  renderMemory();
  const cell = $('mem-rows').querySelector(`[data-addr="${addr}"]`);
  const input = el('input', { value: hex(machine.cpu.read(space, addr)), maxLength: 2, 'aria-label': `Value at ${hex(addr, 4)}`, autocomplete: 'off', spellcheck: false });
  let done = false;
  const finish = (save, next) => {
    if (done) return;
    done = true;
    const v = /^[0-9A-F]{1,2}$/i.test(input.value.trim()) ? parseInt(input.value, 16) : null;
    input.remove();
    $('mem-rows').replaceChildren();
    if (save && v !== null && v !== machine.cpu.read(space, addr)) machine.poke(space, addr, v);
    render();
    if (next !== undefined) editCell(next);
  };
  input.addEventListener('keydown', (e) => {
    const move = { Enter: 1, ArrowDown: columns(), ArrowUp: -columns() }[e.key];
    if (move) { e.preventDefault(); finish(true, addr + move); }
    if (e.key === 'Escape') { finish(false); $('memory').focus(); }
  });
  input.addEventListener('blur', () => finish(true));
  cell.replaceWith(input);
  input.focus();
  input.select();
}

$('memory').addEventListener('scroll', () => renderMemory());
$('memory').addEventListener('click', (e) => { if (e.target.dataset.addr) editCell(+e.target.dataset.addr); });
$('memory').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && e.target === $('memory')) { e.preventDefault(); editCell((spaceInfo().base ?? 0) + Math.ceil($('memory').scrollTop / ROW) * columns()); }
});
$('space').addEventListener('change', () => { space = $('space').value; buildMemory(); $('memory').scrollTop = 0; renderMemory(); });
$('goto').addEventListener('submit', (e) => { e.preventDefault(); goToMemory($('goto-addr').value); });
small.addEventListener('change', () => { $('mem-rows').replaceChildren(); buildMemory(); renderMemory(); });

$('fill').addEventListener('submit', (e) => {
  e.preventDefault();
  const form = e.target;
  const read = (name) => (/^[0-9A-F]+H?$/i.test(form[name].value.trim()) ? parseInt(form[name].value, 16) : NaN);
  const [from, to, value] = [read('from'), read('to'), read('value')];
  const { base = 0, size } = spaceInfo();
  const random = !form.value.value.trim();
  const problem = !(from >= base && to < base + size && from <= to) ? `Use addresses from ${hex(base, 4)} to ${hex(base + size - 1, 4)}, smallest first`
    : to - from > 4095 ? 'Fill 4096 bytes or fewer at a time'
      : !random && !(value <= 0xff) ? 'The value must be from 00 to FF' : '';
  form.querySelector('.form-error').textContent = problem;
  if (problem || !sync()) return;
  pause();
  for (let a = from; a <= to; a++) machine.poke(space, a, random ? Math.floor(Math.random() * 256) : value);
  form.hidePopover();
  reveal(from);
  render();
});
$('clear-memory').addEventListener('click', () => {
  machine.edits.clear();
  $('fill').hidePopover();
  reset();
});

// Board: LEDs, switches, one digit and the serial port

const board = { led: 1, sw: 0, seg: 2 };
let parts = {};

function portPicker(name, label) {
  const change = (e) => {
    const v = parseInt(e.target.value, 16);
    if (v >= 0 && v <= 0xff) board[name] = v;
    if (chip === '8085') e.target.value = hex(board[name]);
    if (name === 'sw') driveSwitches();
    render();
  };
  if (chip === '8085') return el('input', { class: 'hex', value: hex(board[name]), maxLength: 2, 'aria-label': `${label} port`, onchange: change });
  return el('select', { 'aria-label': `${label} port`, onchange: change }, ...[0, 1, 2, 3].map((n) => el('option', { value: n, selected: n === board[name] }, `P${n}`)));
}

let switches = 0;
function driveSwitches() {
  machine.change((cpu) => {
    if (chip === '8085') { cpu.inputs.fill(0); cpu.inputs[board.sw] = switches; } else {
      for (let p = 0; p < 3; p++) cpu.pins[p] = 0xff;
      if (board.sw < 3 || switches) cpu.pins[board.sw] = switches;
    }
  });
}

function buildBoard() {
  Object.assign(board, chip === '8085' ? { led: 1, sw: 0, seg: 2 } : { led: 1, sw: 0, seg: 2 });
  parts = {};
  const bits = [7, 6, 5, 4, 3, 2, 1, 0];
  parts.leds = bits.map(() => el('span', { class: 'led' }));
  parts.ledBox = el('div', { class: 'bits', role: 'img' }, ...bits.map((b, i) => el('div', { class: 'bit' }, parts.leds[i], String(b))));
  parts.digit = digit(true);
  const toggles = bits.map((b) => el('button', {
    type: 'button', class: 'switch', role: 'switch', 'aria-checked': !!(switches >> b & 1), 'aria-label': `Switch ${b}`,
    onclick: (e) => {
      if (!fresh && !sync()) return;
      switches ^= 1 << b;
      e.currentTarget.setAttribute('aria-checked', !!(switches >> b & 1));
      driveSwitches();
      render();
    },
  }));
  const rows = [
    el('div', { class: 'part' }, el('h3', {}, 'LEDs'), portPicker('led', 'LEDs'), parts.ledBox),
    el('div', { class: 'part' }, el('h3', {}, 'Switches'), portPicker('sw', 'Switches'), el('div', { class: 'bits' }, ...toggles.map((t, i) => el('div', { class: 'bit' }, t, String(bits[i]))))),
    el('div', { class: 'part' }, el('h3', {}, 'Digit'), portPicker('seg', 'Digit'), el('div', { class: 'one-digit' }, parts.digit), el('p', { class: 'hint' }, 'Bit 0 lights the top bar, then clockwise. Bit 6 is the middle and bit 7 the dot')),
  ];
  if (chip === '8051') {
    parts.serial = el('div', { class: 'serial', role: 'log', 'aria-label': 'Text the program sent' });
    const input = el('input', { 'aria-label': 'Text to send to the program', placeholder: 'Text to send', autocomplete: 'off' });
    const form = el('form', { class: 'row', onsubmit: (e) => {
      e.preventDefault();
      if (!input.value || !sync()) return;
      machine.change((cpu) => { for (const c of input.value) cpu.serialInput(c.charCodeAt(0) & 0xff); });
      input.value = '';
      render();
    } }, input, el('button', { class: 'button' }, 'Send'));
    rows.push(el('div', { class: 'part' }, el('h3', {}, 'Serial port'), el('span'), parts.serial, form));
  }
  $('p-board').replaceChildren(el('div', { class: 'board' }, ...rows));
}

const portValue = (n) => (chip === '8085' ? machine.cpu.outputs[n] : machine.cpu.latch(n));
function renderBoard() {
  const v = portValue(board.led);
  parts.leds.forEach((l, i) => l.classList.toggle('on', !!(v >> (7 - i) & 1)));
  parts.ledBox.setAttribute('aria-label', `LEDs show ${v.toString(2).padStart(8, '0')}`);
  const s = portValue(board.seg);
  light(parts.digit, [...'abcdefgp'].filter((_, i) => s >> i & 1));
  if (parts.serial && parts.serial.textContent !== (machine.serial || 'Nothing sent yet')) {
    parts.serial.textContent = machine.serial || 'Nothing sent yet';
    parts.serial.scrollTop = parts.serial.scrollHeight;
  }
}

// Interrupts

let sourceRows = new Map();
const PINS = { INT0: 2, INT1: 3 };
function setLine(name, on) {
  if (!sync()) return;
  machine.change((cpu) => {
    if (chip === '8085') { if (on) cpu.raise(name); else cpu.lower(name); } else if (on) cpu.pins[3] &= ~(1 << PINS[name]);
    else cpu.pins[3] |= 1 << PINS[name];
  });
}
function buildInterrupts() {
  sourceRows = new Map();
  const cells = [];
  for (const s of machine.cpu.interruptState().sources) {
    const state = el('span');
    const external = chip === '8085' || s.name in PINS;
    const button = external ? el('button', { type: 'button', class: 'button', onclick: () => {
      const { active } = machine.cpu.interruptState().sources.find((x) => x.name === s.name);
      setLine(s.name, !active);
      render();
    } }) : el('span');
    sourceRows.set(s.name, { state, button, external });
    cells.push(el('b', {}, s.label), state, el('div', {}, button));
  }
  $('p-interrupts').replaceChildren(el('p', { class: 'hint', id: 'int-note' }), el('div', { class: 'lines' }, ...cells));
}
function renderInterrupts() {
  const st = machine.cpu.interruptState();
  $('int-note').textContent = st.enabled ? 'Interrupts are on' : `Interrupts are off. ${chip === '8085' ? 'EI turns them on' : 'SETB EA turns them on'}`;
  for (const s of st.sources) {
    const r = sourceRows.get(s.name);
    const words = [`Goes to ${hex(s.vector, 4)}H`];
    if (!s.allowed) words.push(chip === '8085' ? 'masked' : 'not enabled');
    if (s.pending) words.push('waiting');
    r.state.textContent = words.join(', ');
    if (r.external) {
      r.button.textContent = s.active ? 'Release' : 'Press';
      r.button.setAttribute('aria-pressed', s.active);
      r.button.setAttribute('aria-label', `${s.active ? 'Release' : 'Press'} ${s.name}`);
    }
  }
}

// Instruction list

function buildReference() {
  const { mnemonics, describe } = CHIPS[chip].isa;
  const want = $('find-op').value.trim().toLowerCase();
  const rows = [...mnemonics].sort().filter((m) => `${m} ${describe[m] ?? ''}`.toLowerCase().includes(want));
  $('ops').replaceChildren(...(rows.length ? rows.flatMap((m) => [el('dt', {}, m), el('dd', {}, describe[m] ?? '')]) : [el('dt', {}, 'None'), el('dd', {}, `The ${chip} has no instruction that matches`)]));
}
$('find-op').addEventListener('input', buildReference);

// The highlight behind the selected button slides to its new place
function glide(box, active) {
  if (!active) return;
  box.style.setProperty('--x', `${active.offsetLeft}px`);
  box.style.setProperty('--w', active.offsetWidth);
  requestAnimationFrame(() => box.classList.add('glide'));
}

// Phone views

let view = 'program';
function openView(name) {
  view = name;
  document.body.dataset.view = name;
  for (const b of document.querySelectorAll('[data-view]')) if (b !== document.body) b.setAttribute('aria-pressed', b.dataset.view === name);
  glide(document.querySelector('.views'), document.querySelector(`.views [data-view=${name}]`));
  if (machine) { glideTabs(); render(true); }
}
const glideTabs = () => glide(document.querySelector('.tabs'), document.querySelector('.tabs [aria-selected=true]'));
for (const b of document.querySelectorAll('.views button')) b.addEventListener('click', () => openView(b.dataset.view));
$('mini').addEventListener('click', () => openView('chip'));

// On a phone some parts move to where a thumb can reach them
function place() {
  const small = phone.matches;
  if (small) {
    document.querySelector('.status').append(document.querySelector('.speed'));
    document.querySelector('main').after($('guide'));
    $('keys').before(document.querySelector('.controls'));
    document.querySelector('.right').append(document.querySelector('footer'));
  } else {
    document.querySelector('.top').append(document.querySelector('.controls'));
    document.querySelector('.controls').prepend(document.querySelector('.speed'));
    document.querySelector('.left').append($('guide'));
    document.querySelector('main').after(document.querySelector('footer'));
  }
  document.querySelector('.controls').classList.toggle('bar', small);
  openView(view);
}
phone.addEventListener('change', place);
addEventListener('resize', () => { openView(view); glideChips(); });
const glideChips = () => glide(document.querySelector('.segmented'), document.querySelector('.segmented [aria-pressed=true]'));
const fit = () => document.body.style.setProperty('--vh', `${visualViewport.height}px`);
visualViewport?.addEventListener('resize', fit);
if (window.visualViewport) fit();

// Characters that are hard to reach on a phone keyboard
$('keys').append(...[['Space', '        '], [',', ', '], [':', ':'], [';', '; '], ['#', '#'], ['@', '@'], ['H', 'H']].map(([label, text]) => el('button', { type: 'button', 'aria-label': `Insert ${label}`, onclick: () => {
  const at = code.selectionStart - (code.value.lastIndexOf('\n', code.selectionStart - 1) + 1);
  document.execCommand('insertText', false, label === 'Space' ? ' '.repeat(8 - (at % 8)) : text);
} }, label === 'Space' ? 'Tab' : label)), el('button', { type: 'button', class: 'done', onclick: () => code.blur() }, 'Done'));
$('keys').addEventListener('pointerdown', (e) => e.preventDefault()); // keep the keyboard open
$('keys').addEventListener('mousedown', (e) => e.preventDefault());
const touch = matchMedia('(pointer: coarse)');
code.addEventListener('focus', () => { if (phone.matches && touch.matches) document.body.classList.add('typing'); });
code.addEventListener('blur', () => document.body.classList.remove('typing'));

// Tabs

const tabs = [...document.querySelectorAll('[data-tab]')];
function openTab(name) {
  tab = name;
  for (const t of tabs) {
    const on = t.dataset.tab === name;
    t.setAttribute('aria-selected', on);
    t.tabIndex = on ? 0 : -1;
    $(`p-${t.dataset.tab}`).hidden = !on;
    if (on && phone.matches) t.scrollIntoView({ block: 'nearest', inline: 'center' });
  }
  glideTabs();
  render();
}
tabs.forEach((t, i) => {
  t.addEventListener('click', () => openTab(t.dataset.tab));
  t.addEventListener('keydown', (e) => {
    const move = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
    if (!move) return;
    const next = tabs[(i + move + tabs.length) % tabs.length];
    openTab(next.dataset.tab);
    next.focus();
  });
});

// Programs, files and sharing

let toastTimer;
function toast(text, action) {
  const box = $('toast');
  box.replaceChildren(el('span', {}, text));
  if (action) box.append(el('button', { type: 'button', class: 'button', onclick: () => { box.hidden = true; action.run(); } }, action.label));
  box.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { box.hidden = true; }, action ? 10000 : 4000);
}

const knownProgram = (text) => !text.trim() || Object.values(PROGRAMS).flat().some((p) => p.code === text);
function setCode(text, note) {
  const old = code.value;
  const marks = [...machine.breakpoints];
  machine.breakpoints.clear();
  code.value = text;
  edited();
  reset();
  $('editor').scrollTop = 0;
  if (note && !knownProgram(old)) toast(note, { label: 'Undo', run: () => { code.value = old; marks.forEach((b) => machine.breakpoints.add(b)); edited(); } });
}

function loadProgram(p) {
  setCode(p.code, `Loaded ${p.title}`);
  openTab(p.tab ?? 'memory');
  openView('program');
  if (p.look) goToMemory(p.look, p.space ?? space);
}
function buildPrograms() {
  $('programs').replaceChildren(el('button', { type: 'button', onclick: () => { $('programs').hidePopover(); startGuide(); } }, el('span', {}, 'Walkthrough'), el('small', {}, 'Three minutes, step by step')), ...PROGRAMS[chip].map((p) => el('button', { type: 'button', onclick: () => { $('programs').hidePopover(); loadProgram(p); } }, el('span', {}, p.title), el('small', {}, p.note))));
}
for (const button of document.querySelectorAll('[popovertarget]')) {
  $(button.getAttribute('popovertarget')).addEventListener('beforetoggle', (e) => {
    if (e.newState !== 'open') return;
    const menu = e.target;
    requestAnimationFrame(() => {
      const r = button.getBoundingClientRect();
      menu.style.top = `${r.bottom}px`;
      menu.style.left = `${Math.max(16, Math.min(r.left, innerWidth - menu.offsetWidth - 16))}px`;
    });
  });
}

function download(name, text) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
  el('a', { href: url, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
$('file').addEventListener('click', (e) => {
  const what = e.target.closest('button')?.dataset.file;
  if (!what) return;
  $('file').hidePopover();
  settle();
  if (what === 'new') setCode(chip === '8085' ? '        ORG  2000H\n        \n        HLT' : '        ORG  0000H\n        \nDONE:   SJMP DONE', 'Started a new program');
  if (what === 'new') openView('program');
  if (what === 'share') $('share').click();
  if (what === 'open') $('open-file').click();
  if (what === 'asm') download(`simlab-${chip}.asm`, code.value);
  if (what === 'hex') { if (program.ok) download(`simlab-${chip}.hex`, toIntelHex(program)); else toast('Fix the marked lines first'); }
});
$('open-file').addEventListener('change', async (e) => {
  const [file] = e.target.files;
  e.target.value = '';
  if (!file) return;
  if (file.size > 200000) { toast('That file is too big to be a program'); return; }
  setCode((await file.text()).replace(/\r\n?/g, '\n'), `Opened ${file.name}`);
});

// A shared program lives after the # in the link, so it never reaches the server.
async function squeeze(bytes, Stream) {
  return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new Stream('deflate-raw'))).arrayBuffer());
}
async function shareLink() {
  const bytes = await squeeze(new TextEncoder().encode(code.value), CompressionStream);
  const text = btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join('')).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return `${location.origin}/?device=${chip}#p=${text}`;
}
async function readShared() {
  const m = /^#p=([\w-]+)$/.exec(location.hash);
  if (!m) return null;
  try {
    const raw = atob(m[1].replace(/-/g, '+').replace(/_/g, '/'));
    const text = new TextDecoder().decode(await squeeze(Uint8Array.from(raw, (c) => c.charCodeAt(0)), DecompressionStream));
    return text.slice(0, 200000);
  } catch {
    toast("That link is damaged, so the program couldn't be opened");
    return null;
  }
}
$('share').addEventListener('click', async () => {
  const link = await shareLink();
  try {
    await navigator.clipboard.writeText(link);
    toast('Link copied. Anyone who opens it gets this program');
  } catch {
    history.replaceState(null, '', link);
    toast('The link is in the address bar, ready to copy');
  }
});

// Walkthrough and tips

let guide = { step: -1, tip: 0 };
const guideContext = () => ({ machine, program, running: !!running, chip, code: code.value, tab });
function rich(text) {
  return text.split(/(\[[^\]]+\])/).map((p) => (p.startsWith('[') ? el('kbd', {}, p.slice(1, -1)) : p));
}
function renderGuide() {
  document.querySelectorAll('.point').forEach((n) => n.classList.remove('point'));
  const steps = WALKTHROUGH[chip];
  const box = $('guide');
  document.body.classList.toggle('walking', guide.step >= 0);
  document.body.classList.toggle('walked', !!store.get('walked'));
  if (guide.step >= 0) {
    const s = steps[guide.step];
    const last = guide.step === steps.length - 1;
    box.replaceChildren(
      el('div', { class: 'progress', role: 'img', 'aria-label': `Step ${guide.step + 1} of ${steps.length}` }, ...steps.map((_, i) => el('i', { class: i <= guide.step ? 'on' : '' }))),
      el('h2', {}, s.title),
      el('p', {}, ...rich(phone.matches ? s.phone ?? s.text : s.text)),
      el('div', { class: 'row' }, el('button', { type: 'button', class: s.done ? 'button' : 'button primary', onclick: () => moveGuide(1) }, last ? 'Finish' : s.done ? 'Skip this' : 'Next'),
        last ? '' : el('button', { type: 'button', class: 'quiet', onclick: () => { guide.step = -1; renderGuide(); } }, 'Leave the walkthrough')));
    for (const id of s.point ?? []) document.querySelector(id)?.classList.add('point');
    s.enter?.({ openTab, goToMemory, openView, showLine });
  } else {
    const tips = TIPS[chip];
    box.replaceChildren(
      el('p', {}, el('b', {}, 'Tip: '), ...rich(tips[guide.tip % tips.length])),
      el('div', { class: 'row' },
        el('button', { type: 'button', class: store.get('walked') ? 'button' : 'button primary', onclick: startGuide }, store.get('walked') ? 'Repeat the walkthrough' : 'Start the walkthrough'),
        el('button', { type: 'button', class: 'quiet', onclick: () => { guide.tip++; store.set('tip', guide.tip); renderGuide(); } }, 'Next tip')));
  }
}
function showLine(text) {
  const line = code.value.split('\n').findIndex((l) => l.includes(text));
  if (line < 0) return;
  $('editor').scrollTop = Math.max(0, (line - 3) * 24);
  $('gutter').children[line].firstChild.classList.add('point');
}
function startGuide() {
  loadProgram(PROGRAMS[chip][0]);
  $('speed').value = 'real';
  guide.step = 0;
  renderGuide();
}
function moveGuide(by) {
  guide.step += by;
  if (guide.step >= WALKTHROUGH[chip].length) { guide.step = -1; store.set('walked', '1'); }
  renderGuide();
}
function checkGuide() {
  const s = guide.step >= 0 && WALKTHROUGH[chip][guide.step];
  if (s && s.done?.(guideContext())) moveGuide(1);
}

// Ask AI

const key = $('key');
try {
  // The old version kept the key for good. Move it to this tab only.
  key.value = sessionStorage.getItem('simlab.key') ?? localStorage.getItem('groq_api_key') ?? '';
  if (key.value) sessionStorage.setItem('simlab.key', key.value);
  localStorage.removeItem('groq_api_key');
} catch { /* not remembered */ }
key.addEventListener('change', () => { try { sessionStorage.setItem('simlab.key', key.value.trim()); } catch { /* not remembered */ } });
if (!document.body.dataset.serverKey) $('key-box').open = true;

function stateText() {
  const { cpu } = machine;
  const list = (items) => items.map((r) => `${r.name}=${hex(r.value, (r.bits ?? 4) / 4)}`).join(' ');
  const errors = program.errors.slice(0, 5).map((e) => `Line ${e.line}: ${e.message}`).join('\n');
  return errors ? `Assembler errors:\n${errors}` : `Next line: ${machine.line ?? 'none'}\n${list(cpu.registers())}\nFlags: ${list(cpu.flags())}`;
}
async function ask(question) {
  settle();
  const answer = el('p', {}, 'Thinking');
  $('answers').append(el('p', { class: 'me' }, question), answer);
  answer.scrollIntoView({ block: 'nearest' });
  const buttons = $('p-ask').querySelectorAll('button');
  buttons.forEach((b) => { b.disabled = true; });
  try {
    const reply = await fetch('/api/ai-help', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: question, code: code.value, state: stateText(), device_name: chip, api_key: key.value.trim() }),
    });
    const body = await reply.json();
    answer.textContent = body.message ?? body.error;
    answer.classList.toggle('warn', !reply.ok);
  } catch {
    answer.textContent = "Couldn't reach the helper. Check your connection and ask again";
    answer.classList.add('warn');
  }
  buttons.forEach((b) => { b.disabled = false; });
  answer.scrollIntoView({ block: 'nearest' });
}
$('ask').addEventListener('submit', (e) => {
  e.preventDefault();
  const q = $('question').value.trim();
  if (!q) return;
  $('question').value = '';
  ask(q);
});
$('p-ask').addEventListener('click', (e) => { if (e.target.dataset.ask) ask(e.target.dataset.ask); });

// Start

// Programs saved by the previous version of SimLab
function oldCode() {
  try { return localStorage.getItem(`code_${chip}`) || null; } catch { return null; }
}

function useChip(name, text) {
  pause();
  clearTimeout(editTimer);
  editTimer = null;
  chip = name;
  machine = new Machine(CHIPS[chip].Cpu);
  switches = 0;
  space = '';
  ended = false;
  message = null;
  guide = { step: -1, tip: +(store.get('tip') ?? 0) || 0 };
  document.title = `SimLab ${chip} simulator`;
  for (const b of document.querySelectorAll('[data-chip]')) b.setAttribute('aria-pressed', b.dataset.chip === chip);
  glideChips();
  code.value = text ?? store.get(`code.${chip}`) ?? oldCode() ?? PROGRAMS[chip][0].code;
  build();
  if (program.ok) machine.load(program);
  fresh = program.ok;
  driveSwitches();
  machine.history.length = 0;
  buildRegisters();
  buildMemory();
  buildBoard();
  buildInterrupts();
  buildReference();
  buildPrograms();
  paintEditor();
  openTab(tab);
  if (code.value === PROGRAMS[chip][0].code) goToMemory(PROGRAMS[chip][0].look, PROGRAMS[chip][0].space ?? space);
  renderGuide();
}
for (const b of document.querySelectorAll('[data-chip]')) {
  b.addEventListener('click', () => {
    if (b.dataset.chip === chip) return;
    settle();
    useChip(b.dataset.chip);
    history.replaceState(null, '', `/?device=${chip}`);
  });
}
$('speed').value = store.get('speed') ?? 'real';
if (!$('speed').value) $('speed').value = 'real';
$('speed').addEventListener('change', () => store.set('speed', $('speed').value));
addEventListener('pagehide', () => { store.set(`code.${chip}`, code.value); });

if (/iPhone|iPad/.test(navigator.userAgent)) document.querySelector('meta[name=viewport]').content += ', maximum-scale=1'; // stops iOS zooming in on small text
place();
const shared = await readShared();
if (shared !== null) {
  const mine = store.get(`code.${chip}`);
  useChip(chip, shared);
  history.replaceState(null, '', `/?device=${chip}`);
  if (mine && !knownProgram(mine) && mine !== shared) toast('Opened the shared program', { label: 'Back to mine', run: () => setCode(mine) });
} else useChip(chip);
