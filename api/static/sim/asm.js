// Two-pass assembler shared by both chips. Each chip supplies an `isa` object:
//   { name, origin, symbols, encode(mnemonic, operands, ctx) }
// encode() returns { size, emit(ctx) }. Its size may not depend on symbol values,
// because labels further down are still unknown in the first pass.

export class AsmError extends Error {}

const DIRECTIVES = new Set(['ORG', 'END', 'EQU', 'SET', 'DB', 'DW', 'DS', 'BIT', 'DATA']);
const ID = /^[A-Za-z_?][A-Za-z0-9_?]*/;

export function stripComment(line) {
  let quote = '';
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quote) { if (c === quote) quote = ''; }
    // The mark in AF' style names doesn't exist on these chips, so any quote opens text.
    else if (c === "'" || c === '"') quote = c;
    else if (c === ';') return line.slice(0, i);
  }
  return line;
}

export function splitOperands(text) {
  const out = [];
  let depth = 0, quote = '', cur = '';
  for (const c of text) {
    if (quote) { cur += c; if (c === quote) quote = ''; continue; }
    if (c === "'" || c === '"') quote = c;
    if (c === '(') depth++;
    if (c === ')') depth--;
    if (c === ',' && depth === 0) { out.push(cur.trim()); cur = ''; } else cur += c;
  }
  if (cur.trim() || out.length) out.push(cur.trim());
  if (quote) throw new AsmError('This text is missing its closing quote');
  if (out.some((o) => !o)) throw new AsmError('There is an empty value between commas');
  return out;
}

export function parseNumber(word) {
  const w = word.toUpperCase();
  if (/^0X[0-9A-F]+$/.test(w)) return parseInt(w.slice(2), 16);
  if (/^[0-9][0-9A-F]*H$/.test(w)) return parseInt(w, 16);
  if (/^[01]+B$/.test(w)) return parseInt(w, 2);
  if (/^[0-7]+[OQ]$/.test(w)) return parseInt(w, 8);
  if (/^[0-9]+D?$/.test(w)) return parseInt(w, 10);
  return null;
}

const BINARY = [
  { '|': (a, b) => a | b, OR: (a, b) => a | b, '^': (a, b) => a ^ b, XOR: (a, b) => a ^ b },
  { '&': (a, b) => a & b, AND: (a, b) => a & b },
  { '<<': (a, b) => a << b, SHL: (a, b) => a << b, '>>': (a, b) => a >> b, SHR: (a, b) => a >> b },
  { '+': (a, b) => a + b, '-': (a, b) => a - b },
  { '*': (a, b) => a * b, '/': divide, '%': modulo, MOD: modulo },
];
function divide(a, b) { if (!b) throw new AsmError("Can't divide by zero"); return Math.trunc(a / b); }
function modulo(a, b) { if (!b) throw new AsmError("Can't divide by zero"); return a % b; }

function tokenize(text) {
  const out = [];
  let s = text;
  while ((s = s.trimStart())) {
    let m;
    if ((m = /^'([^'])'|^"([^"])"/.exec(s))) out.push({ num: (m[1] ?? m[2]).charCodeAt(0) });
    else if ((m = /^[0-9][0-9A-Za-z]*/.exec(s))) {
      const num = parseNumber(m[0]);
      if (num === null) throw new AsmError(badNumber(m[0]));
      out.push({ num });
    } else if ((m = ID.exec(s))) out.push({ id: m[0].toUpperCase(), raw: m[0] });
    else if ((m = /^(<<|>>|[-+*/%&|^~()$])/.exec(s))) out.push({ op: m[0] });
    else throw new AsmError(`"${s[0]}" isn't expected here`);
    s = s.slice(m[0].length);
  }
  return out;
}

function badNumber(word) {
  if (/^[0-9A-F]+$/i.test(word)) return `"${word}" looks like hex. Add H to the end: ${word.toUpperCase()}H`;
  return `"${word}" isn't a number I can read. Use forms like 25, 19H, 0x19 or 00011001B`;
}

export function evaluate(text, lookup, pc) {
  const t = tokenize(text);
  let i = 0;
  const opOf = (tok) => tok && (tok.op ?? tok.id);
  const unary = () => {
    const tok = t[i++];
    if (!tok) throw new AsmError('A value is missing');
    if (tok.num !== undefined) return tok.num;
    if (tok.op === '$') return pc;
    if (tok.op === '-') return -unary();
    if (tok.op === '+') return unary();
    if (tok.op === '~' || tok.id === 'NOT') return ~unary();
    if (tok.id === 'HIGH') return (unary() >> 8) & 0xff;
    if (tok.id === 'LOW') return unary() & 0xff;
    if (tok.op === '(') {
      const v = level(0);
      if (t[i++]?.op !== ')') throw new AsmError('A closing bracket is missing');
      return v;
    }
    if (tok.id) return lookup(tok.id, tok.raw);
    throw new AsmError(`"${tok.op}" isn't expected here`);
  };
  const level = (n) => {
    if (n === BINARY.length) return unary();
    let v = level(n + 1);
    while (i < t.length && Object.hasOwn(BINARY[n], opOf(t[i]))) v = BINARY[n][opOf(t[i++])](v, level(n + 1));
    return v;
  };
  const v = level(0);
  if (i < t.length) throw new AsmError(`"${t[i].raw ?? t[i].op ?? t[i].num}" isn't expected here`);
  return v;
}

function dataItems(op, operands) {
  return operands.map((o) => {
    const m = /^'([^']*)'$|^"([^"]*)"$/.exec(o);
    const text = m && (m[1] ?? m[2]);
    if (op === 'DB' && m && text.length !== 1) return [...text].map((c) => c.charCodeAt(0));
    return o;
  }).flat();
}

export function assemble(source, isa) {
  const errors = [];
  const warnings = [];
  const symbols = new Map(Object.entries(isa.symbols ?? {}));
  const builtIn = new Set(symbols.keys());
  const rows = [];
  const image = new Uint8Array(0x10000);
  const used = new Uint8Array(0x10000);
  let pc = isa.origin ?? 0;
  let ended = false;
  let startAt = null;

  const lookup = (id, raw) => {
    if (symbols.has(id)) return symbols.get(id);
    // Strictly a hex number starts with a digit, but FFH is common in lab sheets.
    if (/^[0-9A-F]+H$/.test(id)) return parseInt(id, 16);
    throw new AsmError(`"${raw}" isn't defined. Check the spelling, or add a line that starts with ${raw}:`);
  };
  const attempt = (line, fn) => {
    try { return fn(); } catch (e) {
      if (!(e instanceof AsmError)) throw e;
      errors.push({ line, message: e.message });
      return undefined;
    }
  };
  const define = (name, value, again = false) => {
    const id = name.toUpperCase();
    if (builtIn.has(id) || isa.reserved?.has(id)) throw new AsmError(`"${name}" is a built-in name, so it can't be used here`);
    if (symbols.has(id) && !again) throw new AsmError(`"${name}" is already defined above`);
    symbols.set(id, value);
  };
  const context = (at, size) => ({
    pc: at,
    next: (at + size) & 0xffff,
    value: (text) => evaluate(text, lookup, at),
    byte(text) { return range(evaluate(text, lookup, at), -128, 0xff, text, 'one byte (0 to FFH)') & 0xff; },
    word(text) { return range(evaluate(text, lookup, at), -32768, 0xffff, text, 'two bytes (0 to FFFFH)') & 0xffff; },
  });

  source.split(/\r?\n/).forEach((rawLine, n) => {
    const line = n + 1;
    if (ended) return;
    attempt(line, () => {
      let text = stripComment(rawLine).trim();
      let m;
      while ((m = /^([A-Za-z_?][A-Za-z0-9_?]*)\s*:/.exec(text))) {
        const label = m[1];
        text = text.slice(m[0].length).trim();
        define(label, pc);
      }
      if (!text) return;
      m = /^([A-Za-z_?][A-Za-z0-9_?]*)\s+(EQU|SET|BIT|DATA)\s+(.+)$/i.exec(text) ?? /^([A-Za-z_?][A-Za-z0-9_?]*)\s*(=)\s*(.+)$/.exec(text);
      if (m) {
        const kind = m[2].toUpperCase();
        if (isa.reserved?.has(m[3].trim().toUpperCase())) throw new AsmError(`${kind} names a number or an address, so it can't be used for ${m[3].trim()}`);
        const isBit = kind === 'BIT' || /^[A-Za-z0-9]+\.[0-7]$/.test(m[3].trim());
        const value = isBit && isa.bit ? isa.bit(m[3], context(pc, 0)) : evaluate(m[3], lookup, pc);
        define(m[1], value, kind === 'SET');
        return;
      }
      m = /^[.#]?([A-Za-z]+)\b\s*(.*)$/s.exec(text);
      if (!m) throw new AsmError(`"${text}" isn't an instruction`);
      const op = m[1].toUpperCase();
      const operands = splitOperands(m[2]);
      for (const o of operands) {
        const d = /^#?(\d{4}|0\d+)$/.exec(o)?.[1];
        if (d && +d) warnings.push({ line, message: `${d} is read as decimal, which is ${(+d).toString(16).toUpperCase().padStart(4, '0')}H. Write ${d}H if you meant hex` });
      }
      if (op === 'END') { ended = true; startAt = operands[0] ? { line, text: operands[0] } : null; return; }
      if (op === 'ORG') {
        if (operands.length !== 1) throw new AsmError('ORG needs one address, for example ORG 2000H');
        pc = context(pc, 0).word(operands[0]);
        return;
      }
      if (op === 'DS') {
        if (!operands.length) throw new AsmError('DS needs a size, for example DS 10');
        pc += range(evaluate(operands[0], lookup, pc), 0, 0xffff, operands[0], 'a size from 0 to FFFFH');
        return;
      }
      let piece;
      if (op === 'DB' || op === 'DW') {
        const items = dataItems(op, operands);
        if (!items.length) throw new AsmError(`${op} needs at least one value`);
        const size = items.length * (op === 'DW' ? 2 : 1);
        piece = {
          size,
          data: true,
          emit: (c) => items.flatMap((it) => {
            if (typeof it === 'number') return [it];
            if (op === 'DB') return [c.byte(it)];
            const w = c.word(it);
            return isa.bigEndianWords ? [w >> 8, w & 0xff] : [w & 0xff, w >> 8];
          }),
        };
      } else if (DIRECTIVES.has(op)) throw new AsmError(`${op} needs a name in front, for example COUNT ${op} 5`);
      else piece = isa.encode(op, operands, context(pc, 0));
      if (pc + piece.size > (isa.codeLimit ?? 0x10000)) throw new AsmError('The program runs past the end of memory');
      rows.push({ line, addr: pc, op, piece });
      pc += piece.size;
    });
  });

  const lines = [];
  for (const { line, addr, op, piece } of rows) {
    attempt(line, () => {
      const bytes = piece.emit(context(addr, piece.size));
      if (bytes.length !== piece.size) throw new Error(`${op}: size ${piece.size} but ${bytes.length} bytes`);
      bytes.forEach((b, k) => {
        if (used[addr + k]) throw new AsmError(`Address ${(addr + k).toString(16).toUpperCase()}H is already used by an earlier line. Check your ORG lines`);
        image[addr + k] = b;
        used[addr + k] = 1;
      });
      lines.push({ line, addr, bytes, op, data: !!piece.data });
    });
  }
  const first = lines.find((l) => !l.data);
  if (!errors.length && !first) errors.push({ line: 1, message: 'There are no instructions to run yet' });
  const start = startAt && attempt(startAt.line, () => context(0, 0).word(startAt.text));
  const own = new Map([...symbols].filter(([k]) => !builtIn.has(k)));
  errors.sort((a, b) => a.line - b.line);
  return { ok: !errors.length, errors, warnings, image, used, lines, symbols: own, entry: start ?? entryPoint(lines) };
}

// Where to start: address 0 if there is code, because that's where a reset goes.
// Otherwise the first instruction that isn't in the interrupt vectors below 40H.
function entryPoint(lines) {
  const real = lines.filter((l) => !l.data);
  return (real.find((l) => l.addr === 0) ?? real.find((l) => l.addr >= 0x40) ?? real[0])?.addr ?? 0;
}

export function range(v, lo, hi, text, what) {
  if (v < lo || v > hi) throw new AsmError(`${text} doesn't fit in ${what}`);
  return v;
}

// Intel HEX, the format most programmers and trainer kits accept.
export function toIntelHex({ image, used }) {
  const h = (n, w = 2) => n.toString(16).toUpperCase().padStart(w, '0');
  const out = [];
  for (let a = 0; a < 0x10000;) {
    if (!used[a]) { a++; continue; }
    const rec = [];
    const start = a;
    while (a < 0x10000 && used[a] && rec.length < 16) rec.push(image[a++]);
    const all = [rec.length, start >> 8, start & 0xff, 0, ...rec];
    out.push(`:${all.map((b) => h(b)).join('')}${h(-all.reduce((x, y) => x + y, 0) & 0xff)}`);
  }
  return [...out, ':00000001FF', ''].join('\n');
}
