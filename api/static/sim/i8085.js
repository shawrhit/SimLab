// Intel 8085A: instruction encoder for asm.js, disassembler and CPU.
// Behaviour follows the MCS-80/85 Family User's Manual (January 1983), chapters 2 and 5.
import { AsmError, range } from './asm.js';

const REGS = ['B', 'C', 'D', 'E', 'H', 'L', 'M', 'A'];
const PAIRS = ['B', 'D', 'H', 'SP'];
const PAIR_ALIAS = { BC: 'B', DE: 'D', HL: 'H' };
const CONDITIONS = ['NZ', 'Z', 'NC', 'C', 'PO', 'PE', 'P', 'M'];

const PLAIN = {
  NOP: 0x00, RLC: 0x07, RRC: 0x0f, RAL: 0x17, RAR: 0x1f, RIM: 0x20, DAA: 0x27, CMA: 0x2f, SIM: 0x30, STC: 0x37, CMC: 0x3f,
  HLT: 0x76, RET: 0xc9, XTHL: 0xe3, PCHL: 0xe9, XCHG: 0xeb, DI: 0xf3, SPHL: 0xf9, EI: 0xfb,
  RNZ: 0xc0, RZ: 0xc8, RNC: 0xd0, RC: 0xd8, RPO: 0xe0, RPE: 0xe8, RP: 0xf0, RM: 0xf8,
};
const ALU = { ADD: 0x80, ADC: 0x88, SUB: 0x90, SBB: 0x98, ANA: 0xa0, XRA: 0xa8, ORA: 0xb0, CMP: 0xb8 };
const IMMEDIATE = { ADI: 0xc6, ACI: 0xce, SUI: 0xd6, SBI: 0xde, ANI: 0xe6, XRI: 0xee, ORI: 0xf6, CPI: 0xfe };
const PORT = { OUT: 0xd3, IN: 0xdb };
const ADDRESS = { SHLD: 0x22, LHLD: 0x2a, STA: 0x32, LDA: 0x3a, JMP: 0xc3, CALL: 0xcd };
CONDITIONS.forEach((c, i) => {
  ADDRESS[`J${c}`] = 0xc2 | (i << 3);
  ADDRESS[`C${c}`] = 0xc4 | (i << 3);
});
const PAIR_OPS = {
  LXI: { base: 0x01, pairs: PAIRS }, INX: { base: 0x03, pairs: PAIRS }, DCX: { base: 0x0b, pairs: PAIRS }, DAD: { base: 0x09, pairs: PAIRS },
  STAX: { base: 0x02, pairs: ['B', 'D'] }, LDAX: { base: 0x0a, pairs: ['B', 'D'] },
  PUSH: { base: 0xc5, pairs: ['B', 'D', 'H', 'PSW'] }, POP: { base: 0xc1, pairs: ['B', 'D', 'H', 'PSW'] },
};

const describe = {
  MOV: 'Copies one byte from the second register to the first. M means the memory byte that HL points to.',
  MVI: 'Puts a fixed byte into a register or into memory at HL.',
  LXI: 'Puts a fixed 16-bit number into a register pair.',
  LDA: 'Loads A from a memory address.',
  STA: 'Stores A at a memory address.',
  LHLD: 'Loads L from an address and H from the next one.',
  SHLD: 'Stores L at an address and H at the next one.',
  LDAX: 'Loads A from the address held in BC or DE.',
  STAX: 'Stores A at the address held in BC or DE.',
  XCHG: 'Swaps HL with DE.',
  ADD: 'Adds a register or M to A.',
  ADC: 'Adds a register or M, plus the carry flag, to A.',
  SUB: 'Subtracts a register or M from A.',
  SBB: 'Subtracts a register or M, and the carry flag, from A.',
  ANA: 'ANDs A with a register or M. Clears carry and sets auxiliary carry.',
  XRA: 'XORs A with a register or M. XRA A is a quick way to clear A.',
  ORA: 'ORs A with a register or M. Clears carry and auxiliary carry.',
  CMP: 'Compares A with a register or M and sets the flags. A does not change.',
  ADI: 'Adds a fixed byte to A.',
  ACI: 'Adds a fixed byte, plus the carry flag, to A.',
  SUI: 'Subtracts a fixed byte from A.',
  SBI: 'Subtracts a fixed byte, and the carry flag, from A.',
  ANI: 'ANDs A with a fixed byte, often to keep only some bits.',
  XRI: 'XORs A with a fixed byte, often to flip some bits.',
  ORI: 'ORs A with a fixed byte, often to set some bits.',
  CPI: 'Compares A with a fixed byte and sets the flags. A does not change.',
  INR: 'Adds 1 to a register or M. The carry flag does not change.',
  DCR: 'Subtracts 1 from a register or M. The carry flag does not change.',
  INX: 'Adds 1 to a register pair. No flags change.',
  DCX: 'Subtracts 1 from a register pair. No flags change, so test the pair yourself.',
  DAD: 'Adds a register pair to HL. Only the carry flag changes.',
  DAA: 'Corrects A to two decimal digits after adding BCD numbers.',
  RLC: 'Rotates A left. Bit 7 goes to bit 0 and to carry.',
  RRC: 'Rotates A right. Bit 0 goes to bit 7 and to carry.',
  RAL: 'Rotates A left through carry.',
  RAR: 'Rotates A right through carry.',
  CMA: 'Flips every bit of A. No flags change.',
  STC: 'Sets the carry flag to 1.',
  CMC: 'Flips the carry flag.',
  JMP: 'Jumps to an address.',
  CALL: 'Saves the return address on the stack and jumps to a subroutine.',
  RET: 'Returns from a subroutine to the address on the stack.',
  RST: 'Calls one of eight fixed addresses: RST n goes to n times 8.',
  PCHL: 'Jumps to the address held in HL.',
  PUSH: 'Saves a register pair on the stack.',
  POP: 'Takes a register pair back from the stack.',
  XTHL: 'Swaps HL with the two bytes on top of the stack.',
  SPHL: 'Copies HL into the stack pointer.',
  IN: 'Reads an input port into A.',
  OUT: 'Sends A to an output port.',
  EI: 'Turns interrupts on after the next instruction.',
  DI: 'Turns interrupts off. TRAP still works.',
  RIM: 'Reads the interrupt masks, pending interrupts and serial input into A.',
  SIM: 'Sets the interrupt masks and serial output from A.',
  HLT: 'Stops the processor until an interrupt or reset.',
  NOP: 'Does nothing for 4 clock cycles.',
};
const CONDITION_TEXT = [
  'the last result was not zero', 'the last result was zero', 'carry is 0', 'carry is 1',
  'parity is odd', 'parity is even', 'the sign flag is 0 (plus)', 'the sign flag is 1 (minus)',
];
CONDITIONS.forEach((c, i) => {
  describe[`J${c}`] = `Jumps to an address if ${CONDITION_TEXT[i]}.`;
  describe[`C${c}`] = `Calls a subroutine if ${CONDITION_TEXT[i]}.`;
  describe[`R${c}`] = `Returns from a subroutine if ${CONDITION_TEXT[i]}.`;
});
const mnemonics = Object.keys(describe);
const MNEMONICS = new Set(mnemonics);

// 8051 instructions that students mix up with these, and what to write here instead.
const FROM_8051 = {
  SJMP: 'JMP', AJMP: 'JMP', LJMP: 'JMP', ACALL: 'CALL', LCALL: 'CALL', RETI: 'EI and then RET', INC: 'INR or INX', DEC: 'DCR or DCX',
  ADDC: 'ADC or ACI', SUBB: 'SBB or SBI', ANL: 'ANA or ANI', ORL: 'ORA or ORI', XRL: 'XRA or XRI', CPL: 'CMA or CMC', DA: 'DAA',
  CLR: 'MVI A,0 to clear A', SETB: 'STC to set carry', RL: 'RLC', RR: 'RRC', CJNE: 'CPI and then JNZ', DJNZ: 'DCR and then JNZ',
  MOVX: 'LDAX, STAX, or MOV with M', MOVC: 'LDAX, or MOV with M', XCH: 'XCHG, which swaps HL with DE', XCHD: '', SWAP: 'RLC four times',
  MUL: 'a loop of ADD', DIV: 'a loop of SUB', JB: 'ANI and then JNZ', JNB: 'ANI and then JZ', JBC: '',
};
const UNDOCUMENTED = new Set(['DSUB', 'ARHL', 'RDEL', 'LDHI', 'LDSI', 'RSTV', 'SHLX', 'LHLX', 'JNK', 'JK', 'JNUI', 'JUI']);

function distance(a, b) {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  let before = row;
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) {
      next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) next[j] = Math.min(next[j], before[j - 2] + 1);
    }
    before = row;
    row = next;
  }
  return row[b.length];
}

function unknown(op, operands) {
  if (Object.hasOwn(FROM_8051, op)) {
    const use = FROM_8051[op];
    return `${op} is an 8051 instruction. The 8085 doesn't have it${use ? `; use ${use}` : ''}`;
  }
  if (UNDOCUMENTED.has(op)) return `${op} is an undocumented 8085 instruction, and SimLab only supports the documented ones`;
  if (op === 'LD') return "LD is a Z80 instruction. On the 8085 use MOV, MVI, LXI, LDA or STA";
  const first = operands[0]?.split(/\s/)[0].toUpperCase();
  if (MNEMONICS.has(first)) return `"${op}" isn't an instruction. If it's a label, put a colon after it: ${op}:`;
  let best = '', score = op.length > 3 ? 3 : 2;
  for (const m of mnemonics) {
    const d = distance(op, m);
    if (d < score) { score = d; best = m; }
  }
  return `"${op}" isn't an 8085 instruction${best ? `. Did you mean ${best}?` : ''}`;
}

const clean = (text) => text.replace(/\s+/g, '').toUpperCase();
const isRegister = (name) => REGS.includes(name) || PAIRS.includes(name) || name === 'PSW' || Object.hasOwn(PAIR_ALIAS, name);

function need(op, operands, count, example) {
  if (operands.length === count) return;
  if (!count) throw new AsmError(`${op} is written on its own, with nothing after it`);
  throw new AsmError(`${op} needs ${count === 1 ? 'one value' : 'two values with a comma between them'}, for example ${example}`);
}

function register(op, text) {
  const name = clean(text);
  const i = REGS.indexOf(name);
  if (i >= 0) return i;
  if (/^@?R[0-7]$/.test(name)) throw new AsmError(`${text} is an 8051 register. The 8085 has A, B, C, D, E, H, L and M`);
  if (/^[[(](HL?|M)[\])]$/.test(name)) throw new AsmError('Write M for the memory byte that HL points to');
  if (isRegister(name)) {
    const hint = { INR: ` Use INX ${PAIR_ALIAS[name] ?? name} for a pair`, DCR: ` Use DCX ${PAIR_ALIAS[name] ?? name} for a pair`, ADD: ' Use DAD to add a pair to HL' }[op];
    throw new AsmError(`${op} works on one 8-bit register, and ${name} isn't one.${name === 'PSW' ? '' : hint ?? ' Use A, B, C, D, E, H, L or M'}`);
  }
  if (Object.hasOwn(ALU, op) && /^#?[0-9'"]/.test(name)) {
    const twin = Object.keys(IMMEDIATE)[Object.keys(ALU).indexOf(op)];
    throw new AsmError(`${op} needs a register. To use a number, write ${twin} ${text.replace('#', '')}`);
  }
  throw new AsmError(`"${text}" isn't a register. Use A, B, C, D, E, H, L or M`);
}

function pair(op, text, allowed) {
  const name = clean(text);
  const i = allowed.indexOf(PAIR_ALIAS[name] ?? name);
  if (i >= 0) return i;
  const list = `${allowed.slice(0, -1).join(', ')} or ${allowed.at(-1)}`;
  const second = { C: 'B', E: 'D', L: 'H' }[name];
  let hint = '';
  if ((op === 'PUSH' || op === 'POP') && name === 'A') hint = `. To save A and the flags, write ${op} PSW`;
  else if (op === 'INX' && REGS.includes(name)) hint = `. For one register, write INR ${name}`;
  else if (op === 'DCX' && REGS.includes(name)) hint = `. For one register, write DCR ${name}`;
  else if (second && allowed.includes(second)) hint = `. ${name} is the second half of the ${second}${name} pair, so write ${op} ${second}`;
  else if (op === 'LDAX' && ['H', 'HL', 'M'].includes(name)) hint = '. For HL, write MOV A,M';
  else if (op === 'STAX' && ['H', 'HL', 'M'].includes(name)) hint = '. For HL, write MOV M,A';
  throw new AsmError(`${op} can't use "${text}". It works with ${list}${hint}`);
}

function number(op, text, hint = '') {
  if (text.startsWith('#')) throw new AsmError(`The 8085 doesn't use # before numbers. Write ${text.slice(1).trim()}`);
  const name = clean(text);
  if (isRegister(name)) throw new AsmError(`${op} needs a number or a label here, not the register ${name}${hint}`);
  return text;
}

const one = (byte) => ({ size: 1, emit: () => [byte] });
const withByte = (byte, text) => ({ size: 2, emit: (c) => [byte, c.byte(text)] });
const withWord = (byte, text) => ({ size: 3, emit(c) { const w = c.word(text); return [byte, w & 0xff, w >> 8]; } });

function encode(op, operands) {
  op = op.toUpperCase();
  if (Object.hasOwn(PLAIN, op)) {
    need(op, operands, 0);
    return one(PLAIN[op]);
  }
  if (op === 'MOV') {
    need(op, operands, 2, 'MOV A,B');
    const target = clean(operands[0]), source = clean(operands[1]);
    if (target.length === 2 && isRegister(target) && isRegister(source)) {
      throw new AsmError('MOV copies one 8-bit register. Copy a pair one register at a time, for example MOV H,D and then MOV L,E');
    }
    const d = register(op, operands[0]);
    if (!isRegister(source) && !/^[[(]|^@?R[0-7]$/.test(source)) {
      const value = operands[1].replace('#', '');
      throw new AsmError(`MOV copies between registers. To load a number, write MVI ${REGS[d]},${value}. To load from an address, write LDA ${value}`);
    }
    const s = register(op, operands[1]);
    if (d === 6 && s === 6) throw new AsmError("MOV M,M doesn't exist. Copy through a register: MOV A,M and then MOV M,A");
    return one(0x40 | (d << 3) | s);
  }
  if (op === 'MVI') {
    need(op, operands, 2, 'MVI A,25H');
    const d = register(op, operands[0]);
    return withByte(0x06 | (d << 3), number(op, operands[1], `. To copy a register, write MOV ${REGS[d]},${clean(operands[1])}`));
  }
  if (Object.hasOwn(ALU, op)) {
    need(op, operands, 1, `${op} B`);
    return one(ALU[op] | register(op, operands[0]));
  }
  if (Object.hasOwn(IMMEDIATE, op)) {
    need(op, operands, 1, `${op} 25H`);
    const twin = Object.keys(ALU)[Object.keys(IMMEDIATE).indexOf(op)];
    return withByte(IMMEDIATE[op], number(op, operands[0], `. For a register, write ${twin} ${clean(operands[0])}`));
  }
  if (op === 'INR' || op === 'DCR') {
    need(op, operands, 1, `${op} B`);
    return one((op === 'INR' ? 0x04 : 0x05) | (register(op, operands[0]) << 3));
  }
  if (Object.hasOwn(PAIR_OPS, op)) {
    const { base, pairs } = PAIR_OPS[op];
    need(op, operands, op === 'LXI' ? 2 : 1, op === 'LXI' ? 'LXI H,2050H' : `${op} ${pairs[1]}`);
    const byte = base | (pair(op, operands[0], pairs) << 4);
    return op === 'LXI' ? withWord(byte, number(op, operands[1])) : one(byte);
  }
  if (Object.hasOwn(ADDRESS, op)) {
    need(op, operands, 1, op[0] === 'J' || op[0] === 'C' ? `${op} LOOP` : `${op} 2050H`);
    return withWord(ADDRESS[op], number(op, operands[0]));
  }
  if (Object.hasOwn(PORT, op)) {
    need(op, operands, 1, `${op} 01H`);
    return withByte(PORT[op], number(op, operands[0], '. It always uses A, so give only the port number'));
  }
  if (op === 'RST') {
    need(op, operands, 1, 'RST 1');
    if (/^[567]\.5$/.test(clean(operands[0]))) {
      throw new AsmError(`RST ${operands[0]} is an interrupt pin, not an instruction. The instruction takes a whole number from 0 to 7`);
    }
    const text = number(op, operands[0]);
    return { size: 1, emit: (c) => [0xc7 | (range(c.value(text), 0, 7, text, 'RST, which takes 0 to 7') << 3)] };
  }
  throw new AsmError(unknown(op, operands));
}

export const isa = {
  name: 'Intel 8085',
  origin: 0x2000,
  symbols: {},
  reserved: new Set([...mnemonics, ...REGS, ...Object.keys(PAIR_ALIAS), 'SP', 'PSW']),
  codeLimit: 0x10000,
  bigEndianWords: false,
  mnemonics,
  describe,
  encode,
};

// Disassembly table: the text up to the number, and the length. Undocumented opcodes stay empty.
const TEXT = new Array(256).fill('');
const LENGTH = new Uint8Array(256).fill(1);
const put = (byte, text, length = 1) => { TEXT[byte] = text; LENGTH[byte] = length; };
for (const [m, b] of Object.entries(PLAIN)) put(b, m);
for (const [m, b] of Object.entries(ALU)) REGS.forEach((r, i) => put(b | i, `${m} ${r}`));
for (const [m, b] of Object.entries(IMMEDIATE)) put(b, `${m} `, 2);
for (const [m, b] of Object.entries(PORT)) put(b, `${m} `, 2);
for (const [m, b] of Object.entries(ADDRESS)) put(b, `${m} `, 3);
for (const [m, { base, pairs }] of Object.entries(PAIR_OPS)) {
  pairs.forEach((p, i) => (m === 'LXI' ? put(base | (i << 4), `LXI ${p},`, 3) : put(base | (i << 4), `${m} ${p}`)));
}
REGS.forEach((r, i) => {
  put(0x04 | (i << 3), `INR ${r}`);
  put(0x05 | (i << 3), `DCR ${r}`);
  put(0x06 | (i << 3), `MVI ${r},`, 2);
  put(0xc7 | (i << 3), `RST ${i}`);
  REGS.forEach((s, k) => { if (i !== 6 || k !== 6) put(0x40 | (i << 3) | k, `MOV ${r},${s}`); });
});

const hex = (n, digits) => {
  const h = n.toString(16).toUpperCase().padStart(digits, '0');
  return `${h[0] > '9' ? '0' : ''}${h}H`;
};

// Register file positions match the 3-bit codes in the opcodes. Position 6 (M) is never used.
const B = 0, C = 1, D = 2, E = 3, H = 4, L = 5, A = 7;
const FS = 0x80, FZ = 0x40, FAC = 0x10, FP = 0x04, FCY = 0x01;
const FLAGS = { S: FS, Z: FZ, AC: FAC, P: FP, CY: FCY };
const ALL_FLAGS = FS | FZ | FAC | FP | FCY;

const SZP = new Uint8Array(256);
for (let i = 0; i < 256; i++) {
  let ones = 0;
  for (let b = i; b; b >>= 1) ones += b & 1;
  SZP[i] = (i & 0x80) | (i ? 0 : FZ) | (ones & 1 ? 0 : FP);
}
const CONDITION_FLAG = [FZ, FCY, FP, FS];

// One bit per interrupt input. Shifted right by one, the middle three line up with the SIM and RIM masks.
const INTR = 1, RST55 = 2, RST65 = 4, RST75 = 8, TRAP = 16;
const PINS = { TRAP, 'RST7.5': RST75, 'RST6.5': RST65, 'RST5.5': RST55, INTR };

// In priority order. TRAP also needs its pin to stay high, but only a new edge asks again.
const SOURCES = [
  { name: 'TRAP', label: 'TRAP', bit: TRAP, vector: 0x24, trigger: 'edge' },
  { name: 'RST7.5', label: 'RST 7.5', bit: RST75, vector: 0x3c, trigger: 'edge' },
  { name: 'RST6.5', label: 'RST 6.5', bit: RST65, vector: 0x34, trigger: 'level' },
  { name: 'RST5.5', label: 'RST 5.5', bit: RST55, vector: 0x2c, trigger: 'level' },
  { name: 'INTR', label: 'INTR', bit: INTR, vector: 0, trigger: 'level' },
];

function pin(name) {
  let key = String(name).replace(/\s+/g, '').toUpperCase();
  if (/^[567]\.5$/.test(key)) key = `RST${key}`;
  if (!Object.hasOwn(PINS, key)) throw new RangeError(`Unknown interrupt: ${name}`);
  return PINS[key];
}

export class Cpu {
  constructor({ clockHz = 3072000 } = {}) {
    this.clockHz = clockHz;
    this.mem = new Uint8Array(0x10000);
    this.spaces = [{ id: 'mem', label: 'Memory', size: 0x10000 }];
    this.record = null;
    this.entry = 0;
    // Wires coming from outside keep their level through a reset.
    this.inputs = new Uint8Array(256);
    this.sid = 0;
    this.lines = 0;
    this.intrVector = 7;
    this.outputs = new Uint8Array(256);
    this.onOut = null;
    this.r = new Uint8Array(8);
    this.result = { cycles: 0, event: null };
    this.reset();
  }

  reset() {
    this.r.fill(0);
    this.f = 0;
    this.pc = 0;
    // Undefined on a real chip. This value lets PUSH and CALL work without LXI SP.
    this.sp = 0xffff;
    this.cycles = 0;
    this.instructions = 0;
    this.halted = false;
    this.ie = 0;
    this.eiDelay = 0;
    this.masks = 7;
    // Reset clears the RST 7.5 and TRAP latches. The other inputs follow their pins.
    this.requests = this.lines & (INTR | RST55 | RST65);
    // -1, or the interrupt enable flag that the first RIM after a TRAP must report.
    this.trapIe = -1;
    this.sod = 0;
    this.outputs.fill(0);
  }

  load({ image, entry }) {
    this.mem.set(image);
    this.reset();
    this.entry = entry;
    this.pc = entry;
  }

  // Interrupt pins

  raise(name) {
    const bit = pin(name);
    // TRAP and RST 7.5 need a rising edge, so holding the pin high asks only once.
    if (!(this.lines & bit)) this.requests |= bit;
    this.lines |= bit;
  }

  lower(name) {
    const bit = pin(name);
    this.lines &= ~bit;
    if (bit !== RST75) this.requests &= ~bit;
  }

  interruptState() {
    const bits = (v) => ({ TRAP: !!(v & TRAP), 'RST7.5': !!(v & RST75), 'RST6.5': !!(v & RST65), 'RST5.5': !!(v & RST55), INTR: !!(v & INTR) });
    return {
      enabled: !!this.ie,
      // INTR has no mask, so the enable flag alone decides. TRAP works either way and isn't counted.
      canWake: !!this.ie,
      sources: SOURCES.map(({ name, label, bit, vector, trigger }) => ({
        name,
        label,
        vector: bit === INTR ? (this.intrVector & 7) << 3 : vector,
        active: !!(this.lines & bit),
        allowed: !((this.masks << 1) & bit),
        pending: !!(this.requests & bit),
        trigger,
      })),
      masks: { 'RST7.5': !!(this.masks & 4), 'RST6.5': !!(this.masks & 2), 'RST5.5': !!(this.masks & 1) },
      pending: bits(this.requests),
      lines: bits(this.lines),
      intrVector: this.intrVector,
    };
  }

  // Takes the highest priority interrupt that is allowed now. Returns false if there is none.
  accept(delayed) {
    let bit, vector;
    if (this.requests & TRAP) {
      bit = TRAP;
      vector = 0x24;
      this.trapIe = this.ie;
    } else {
      const ready = this.ie && !delayed ? this.requests & ~(this.masks << 1) : 0;
      if (!ready) return false;
      if (ready & RST75) { bit = RST75; vector = 0x3c; }
      else if (ready & RST65) { bit = RST65; vector = 0x34; }
      else if (ready & RST55) { bit = RST55; vector = 0x2c; }
      else { bit = INTR; vector = (this.intrVector & 7) << 3; }
      this.trapIe = -1;
    }
    if (bit & (TRAP | RST75)) this.requests &= ~bit;
    this.ie = 0;
    this.halted = false;
    this.push(this.pc);
    this.pc = vector;
    return true;
  }

  // Memory and arithmetic helpers

  store(addr, value) {
    if (this.record !== null) this.record.push(['mem', addr, this.mem[addr]]);
    this.mem[addr] = value;
  }

  push(word) {
    this.store((this.sp - 1) & 0xffff, word >> 8);
    this.sp = (this.sp - 2) & 0xffff;
    this.store(this.sp, word & 0xff);
  }

  pop() {
    const word = this.mem[this.sp] | (this.mem[(this.sp + 1) & 0xffff] << 8);
    this.sp = (this.sp + 2) & 0xffff;
    return word;
  }

  add(v, carry) {
    const a = this.r[A], sum = a + v + carry;
    this.f = SZP[sum & 0xff] | ((a ^ v ^ sum) & FAC) | (sum >> 8);
    this.r[A] = sum;
  }

  // The chip adds the complement, so AC is 1 when the low digit did not need a borrow.
  sub(v, borrow) {
    const a = this.r[A], diff = a - v - borrow;
    this.f = SZP[diff & 0xff] | (~(a ^ v ^ diff) & FAC) | (diff < 0 ? FCY : 0);
    return diff & 0xff;
  }

  alu(kind, v) {
    const r = this.r;
    switch (kind) {
      case 0: this.add(v, 0); break;
      case 1: this.add(v, this.f & FCY); break;
      case 2: r[A] = this.sub(v, 0); break;
      case 3: r[A] = this.sub(v, this.f & FCY); break;
      case 4: r[A] &= v; this.f = SZP[r[A]] | FAC; break;
      case 5: r[A] ^= v; this.f = SZP[r[A]]; break;
      case 6: r[A] |= v; this.f = SZP[r[A]]; break;
      default: this.sub(v, 0);
    }
  }

  inr(v) {
    v = (v + 1) & 0xff;
    this.f = (this.f & FCY) | SZP[v] | ((v & 0x0f) === 0 ? FAC : 0);
    return v;
  }

  dcr(v) {
    v = (v - 1) & 0xff;
    this.f = (this.f & FCY) | SZP[v] | ((v & 0x0f) === 0x0f ? 0 : FAC);
    return v;
  }

  daa() {
    const a = this.r[A];
    let fix = 0, carry = this.f & FCY;
    if ((a & 0x0f) > 9 || this.f & FAC) fix = 0x06;
    if (a > 0x99 || carry) { fix |= 0x60; carry = FCY; }
    const sum = a + fix;
    this.f = SZP[sum & 0xff] | ((a ^ fix ^ sum) & FAC) | carry;
    this.r[A] = sum;
  }

  dad(v) {
    const sum = ((this.r[H] << 8) | this.r[L]) + v;
    this.f = (this.f & ~FCY) | (sum >> 16);
    this.r[H] = sum >> 8;
    this.r[L] = sum;
  }

  // Conditions come in pairs: even codes want the flag clear, odd codes want it set.
  test(op) {
    return ((this.f & CONDITION_FLAG[(op >> 4) & 3]) !== 0) === ((op & 8) !== 0);
  }

  // Runs one instruction. The returned object is reused by the next call.
  step() {
    const out = this.result;
    out.event = null;
    const delayed = this.eiDelay;
    this.eiDelay = 0;
    if (this.requests !== 0 && this.accept(delayed)) {
      out.cycles = 12;
      out.event = 'interrupt';
      this.cycles += 12;
      return out;
    }
    if (this.halted) {
      out.cycles = 1;
      this.cycles += 1;
      return out;
    }

    const mem = this.mem, r = this.r, at = this.pc, op = mem[at];
    let t = 4;
    this.pc = (at + 1) & 0xffff;

    if (op >= 0x40 && op < 0x80) {
      if (op === 0x76) {
        t = 5;
        this.halted = true;
        out.event = 'halt';
      } else if ((op & 7) === 6) {
        r[(op >> 3) & 7] = mem[(r[H] << 8) | r[L]];
        t = 7;
      } else if ((op & 0x38) === 0x30) {
        this.store((r[H] << 8) | r[L], r[op & 7]);
        t = 7;
      } else r[(op >> 3) & 7] = r[op & 7];
    } else if (op >= 0x80 && op < 0xc0) {
      if ((op & 7) === 6) {
        this.alu((op >> 3) & 7, mem[(r[H] << 8) | r[L]]);
        t = 7;
      } else this.alu((op >> 3) & 7, r[op & 7]);
    } else {
      switch (op) {
        case 0x00: break;

        case 0x01: case 0x11: case 0x21: {
          const p = (op >> 3) & 6;
          r[p + 1] = this.fetch();
          r[p] = this.fetch();
          t = 10;
          break;
        }
        case 0x31: this.sp = this.fetchWord(); t = 10; break;

        case 0x02: case 0x12: { const p = (op >> 3) & 6; this.store((r[p] << 8) | r[p + 1], r[A]); t = 7; break; }
        case 0x0a: case 0x1a: { const p = (op >> 3) & 6; r[A] = mem[(r[p] << 8) | r[p + 1]]; t = 7; break; }

        case 0x03: case 0x13: case 0x23: { const p = (op >> 3) & 6; r[p + 1]++; if (r[p + 1] === 0) r[p]++; t = 6; break; }
        case 0x33: this.sp = (this.sp + 1) & 0xffff; t = 6; break;
        case 0x0b: case 0x1b: case 0x2b: { const p = (op >> 3) & 6; if (r[p + 1] === 0) r[p]--; r[p + 1]--; t = 6; break; }
        case 0x3b: this.sp = (this.sp - 1) & 0xffff; t = 6; break;

        case 0x09: case 0x19: case 0x29: { const p = (op >> 3) & 6; this.dad((r[p] << 8) | r[p + 1]); t = 10; break; }
        case 0x39: this.dad(this.sp); t = 10; break;

        case 0x04: case 0x0c: case 0x14: case 0x1c: case 0x24: case 0x2c: case 0x3c: { const n = op >> 3; r[n] = this.inr(r[n]); break; }
        case 0x34: { const m = (r[H] << 8) | r[L]; this.store(m, this.inr(mem[m])); t = 10; break; }
        case 0x05: case 0x0d: case 0x15: case 0x1d: case 0x25: case 0x2d: case 0x3d: { const n = op >> 3; r[n] = this.dcr(r[n]); break; }
        case 0x35: { const m = (r[H] << 8) | r[L]; this.store(m, this.dcr(mem[m])); t = 10; break; }

        case 0x06: case 0x0e: case 0x16: case 0x1e: case 0x26: case 0x2e: case 0x3e: r[op >> 3] = this.fetch(); t = 7; break;
        case 0x36: this.store((r[H] << 8) | r[L], this.fetch()); t = 10; break;

        case 0x07: { const c = r[A] >> 7; r[A] = (r[A] << 1) | c; this.f = (this.f & ~FCY) | c; break; }
        case 0x0f: { const c = r[A] & 1; r[A] = (r[A] >> 1) | (c << 7); this.f = (this.f & ~FCY) | c; break; }
        case 0x17: { const c = r[A] >> 7; r[A] = (r[A] << 1) | (this.f & FCY); this.f = (this.f & ~FCY) | c; break; }
        case 0x1f: { const c = r[A] & 1; r[A] = (r[A] >> 1) | ((this.f & FCY) << 7); this.f = (this.f & ~FCY) | c; break; }

        case 0x20: {
          const ie = this.trapIe < 0 ? this.ie : this.trapIe;
          this.trapIe = -1;
          r[A] = (this.sid ? 0x80 : 0) | ((this.requests & (RST75 | RST65 | RST55)) << 3) | (ie << 3) | this.masks;
          break;
        }
        case 0x30: {
          const a = r[A];
          if (a & 0x08) this.masks = a & 7;
          if (a & 0x10) this.requests &= ~RST75;
          if (a & 0x40) this.sod = a >> 7;
          break;
        }

        case 0x22: { const a = this.fetchWord(); this.store(a, r[L]); this.store((a + 1) & 0xffff, r[H]); t = 16; break; }
        case 0x2a: { const a = this.fetchWord(); r[L] = mem[a]; r[H] = mem[(a + 1) & 0xffff]; t = 16; break; }
        case 0x32: this.store(this.fetchWord(), r[A]); t = 13; break;
        case 0x3a: r[A] = mem[this.fetchWord()]; t = 13; break;

        case 0x27: this.daa(); break;
        case 0x2f: r[A] = ~r[A]; break;
        case 0x37: this.f |= FCY; break;
        case 0x3f: this.f ^= FCY; break;

        case 0xc0: case 0xc8: case 0xd0: case 0xd8: case 0xe0: case 0xe8: case 0xf0: case 0xf8:
          if (this.test(op)) { this.pc = this.pop(); t = 12; } else t = 6;
          break;
        case 0xc9: this.pc = this.pop(); t = 10; break;

        case 0xc2: case 0xca: case 0xd2: case 0xda: case 0xe2: case 0xea: case 0xf2: case 0xfa:
          if (this.test(op)) { this.pc = this.fetchWord(); t = 10; } else { this.pc = (at + 3) & 0xffff; t = 7; }
          break;
        case 0xc3: this.pc = this.fetchWord(); t = 10; break;

        case 0xc4: case 0xcc: case 0xd4: case 0xdc: case 0xe4: case 0xec: case 0xf4: case 0xfc:
          if (this.test(op)) { this.call(); t = 18; } else { this.pc = (at + 3) & 0xffff; t = 9; }
          break;
        case 0xcd: this.call(); t = 18; break;

        case 0xc7: case 0xcf: case 0xd7: case 0xdf: case 0xe7: case 0xef: case 0xf7: case 0xff:
          this.push(this.pc);
          this.pc = op & 0x38;
          t = 12;
          break;

        case 0xc1: case 0xd1: case 0xe1: { const w = this.pop(), p = (op >> 3) & 6; r[p] = w >> 8; r[p + 1] = w; t = 10; break; }
        case 0xf1: { const w = this.pop(); r[A] = w >> 8; this.f = w & ALL_FLAGS; t = 10; break; }
        case 0xc5: case 0xd5: case 0xe5: { const p = (op >> 3) & 6; this.push((r[p] << 8) | r[p + 1]); t = 12; break; }
        // Intel leaves bits 5, 3 and 1 of the pushed flags undefined. They are always 0 here.
        case 0xf5: this.push((r[A] << 8) | this.f); t = 12; break;

        case 0xc6: case 0xce: case 0xd6: case 0xde: case 0xe6: case 0xee: case 0xf6: case 0xfe:
          this.alu((op >> 3) & 7, this.fetch());
          t = 7;
          break;

        case 0xd3: {
          const port = this.fetch();
          this.outputs[port] = r[A];
          if (this.onOut) this.onOut(port, r[A]);
          t = 10;
          break;
        }
        case 0xdb: r[A] = this.inputs[this.fetch()]; t = 10; break;

        case 0xe3: {
          const hi = (this.sp + 1) & 0xffff, l = mem[this.sp], h = mem[hi];
          this.store(hi, r[H]);
          this.store(this.sp, r[L]);
          r[H] = h;
          r[L] = l;
          t = 16;
          break;
        }
        case 0xe9: this.pc = (r[H] << 8) | r[L]; t = 6; break;
        case 0xf9: this.sp = (r[H] << 8) | r[L]; t = 6; break;
        case 0xeb: {
          const d = r[D], e = r[E];
          r[D] = r[H]; r[E] = r[L]; r[H] = d; r[L] = e;
          break;
        }

        case 0xf3: this.ie = 0; break;
        case 0xfb: this.ie = 1; this.eiDelay = 1; break;

        default:
          // The program stays on the bad byte, with nothing changed.
          this.pc = at;
          this.eiDelay = delayed;
          out.cycles = 0;
          out.event = { error: `The byte ${hex(op, 2)} at address ${hex(at, 4)} isn't a documented 8085 instruction. The program may have run past its end; check for a missing HLT, RET or JMP`, address: at, byte: op };
          return out;
      }
    }

    this.cycles += t;
    this.instructions++;
    out.cycles = t;
    return out;
  }

  fetch() {
    const v = this.mem[this.pc];
    this.pc = (this.pc + 1) & 0xffff;
    return v;
  }

  fetchWord() {
    const low = this.fetch();
    return low | (this.fetch() << 8);
  }

  call() {
    const target = this.fetchWord();
    this.push(this.pc);
    this.pc = target;
  }

  // Debugger access

  read(space, addr) { return this.mem[addr & 0xffff]; }

  write(space, addr, value) { this.mem[addr & 0xffff] = value; }

  registers() {
    const r = this.r;
    const byte = (name, i) => ({ name, value: r[i], bits: 8, group: 'General' });
    return [
      byte('A', A), byte('B', B), byte('C', C), byte('D', D), byte('E', E), byte('H', H), byte('L', L),
      { name: 'SP', value: this.sp, bits: 16, group: 'Pointers' },
      { name: 'PC', value: this.pc, bits: 16, group: 'Pointers' },
    ];
  }

  flags() {
    const f = this.f;
    return [
      { name: 'S', label: 'Sign', value: f >> 7 },
      { name: 'Z', label: 'Zero', value: (f >> 6) & 1 },
      { name: 'AC', label: 'Auxiliary carry', value: (f >> 4) & 1 },
      { name: 'P', label: 'Parity', value: (f >> 2) & 1 },
      { name: 'CY', label: 'Carry', value: f & 1 },
    ];
  }

  setRegister(name, value) {
    const key = clean(name);
    // Moving PC by hand also wakes a halted processor, so the new place can run.
    if (key === 'PC') { this.pc = value & 0xffff; this.halted = false; return; }
    if (key === 'SP') { this.sp = value & 0xffff; return; }
    if (key === 'PSW') { this.r[A] = value >> 8; this.f = value & ALL_FLAGS; return; }
    if (Object.hasOwn(PAIR_ALIAS, key)) {
      const p = REGS.indexOf(key[0]);
      this.r[p] = value >> 8;
      this.r[p + 1] = value;
      return;
    }
    const i = REGS.indexOf(key);
    if (i < 0 || i === 6) throw new RangeError(`Unknown register: ${name}`);
    this.r[i] = value;
  }

  setFlag(name, value) {
    const bit = FLAGS[clean(name)];
    if (!bit) throw new RangeError(`Unknown flag: ${name}`);
    this.f = value ? this.f | bit : this.f & ~bit;
  }

  snapshot() {
    return {
      r: this.r.slice(), f: this.f, pc: this.pc, sp: this.sp, cycles: this.cycles, instructions: this.instructions, halted: this.halted,
      ie: this.ie, eiDelay: this.eiDelay, masks: this.masks, requests: this.requests, lines: this.lines, trapIe: this.trapIe,
      intrVector: this.intrVector, sid: this.sid, sod: this.sod, inputs: this.inputs.slice(), outputs: this.outputs.slice(),
    };
  }

  restore(snapshot) {
    const { r, inputs, outputs, ...rest } = snapshot;
    this.r.set(r);
    this.inputs.set(inputs);
    this.outputs.set(outputs);
    Object.assign(this, rest);
  }

  isCall(addr) {
    const op = this.mem[addr & 0xffff];
    return op === 0xcd || (op & 0xc7) === 0xc4 || (op & 0xc7) === 0xc7;
  }

  instructionLength(addr) { return LENGTH[this.mem[addr & 0xffff]]; }

  disassemble(addr) {
    const op = this.mem[addr & 0xffff], length = LENGTH[op];
    const low = this.mem[(addr + 1) & 0xffff];
    let text = TEXT[op] || `DB ${hex(op, 2)}`;
    if (length === 2) text += hex(low, 2);
    if (length === 3) text += hex(low | (this.mem[(addr + 2) & 0xffff] << 8), 4);
    return { text, length };
  }
}
