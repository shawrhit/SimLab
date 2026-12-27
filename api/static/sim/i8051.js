// Intel 8051 (MCS-51, 12 clocks per machine cycle): instruction set for assemble() and the chip itself.
//
// Choices worth knowing about:
//  - Internal RAM is 256 bytes, as on the 8052. The upper 128 are reachable only through @R0/@R1 and the stack.
//  - There is no timer 2. Unused special register addresses behave as plain storage.
//  - MOVX with @R0/@R1 takes the high address byte from P2, as the real bus does (P2 is FFH after reset).
//    The side effect on the P0 latch during MOVX is not modelled, so lamps on P0 keep their state.
//  - Each instruction's cycles pass first and its result lands at the end of the last one. So a timer
//    started by SETB TR0 begins counting with the next instruction.
//  - Bytes queued with serialInput() wait until the program has cleared RI, so none are lost.

import { AsmError } from './asm.js';

// ---------------------------------------------------------------- opcode table

// opcode, machine cycles, instruction. Rn stands for 8 opcodes in a row, @Ri for 2, a11 for one per 256-byte page.
const TABLE = `
00 1 NOP|01 2 AJMP a11|02 2 LJMP a16|03 1 RR A|04 1 INC A|05 1 INC dir|06 1 INC @Ri|08 1 INC Rn
10 2 JBC bit,rel|11 2 ACALL a11|12 2 LCALL a16|13 1 RRC A|14 1 DEC A|15 1 DEC dir|16 1 DEC @Ri|18 1 DEC Rn
20 2 JB bit,rel|22 2 RET|23 1 RL A|24 1 ADD A,#8|25 1 ADD A,dir|26 1 ADD A,@Ri|28 1 ADD A,Rn
30 2 JNB bit,rel|32 2 RETI|33 1 RLC A|34 1 ADDC A,#8|35 1 ADDC A,dir|36 1 ADDC A,@Ri|38 1 ADDC A,Rn
40 2 JC rel|42 1 ORL dir,A|43 2 ORL dir,#8|44 1 ORL A,#8|45 1 ORL A,dir|46 1 ORL A,@Ri|48 1 ORL A,Rn
50 2 JNC rel|52 1 ANL dir,A|53 2 ANL dir,#8|54 1 ANL A,#8|55 1 ANL A,dir|56 1 ANL A,@Ri|58 1 ANL A,Rn
60 2 JZ rel|62 1 XRL dir,A|63 2 XRL dir,#8|64 1 XRL A,#8|65 1 XRL A,dir|66 1 XRL A,@Ri|68 1 XRL A,Rn
70 2 JNZ rel|72 2 ORL C,bit|73 2 JMP @A+DPTR|74 1 MOV A,#8|75 2 MOV dir,#8|76 1 MOV @Ri,#8|78 1 MOV Rn,#8
80 2 SJMP rel|82 2 ANL C,bit|83 2 MOVC A,@A+PC|84 4 DIV AB|85 2 MOV dir,dir|86 2 MOV dir,@Ri|88 2 MOV dir,Rn
90 2 MOV DPTR,#16|92 2 MOV bit,C|93 2 MOVC A,@A+DPTR|94 1 SUBB A,#8|95 1 SUBB A,dir|96 1 SUBB A,@Ri|98 1 SUBB A,Rn
A0 2 ORL C,/bit|A2 1 MOV C,bit|A3 2 INC DPTR|A4 4 MUL AB|A6 2 MOV @Ri,dir|A8 2 MOV Rn,dir
B0 2 ANL C,/bit|B2 1 CPL bit|B3 1 CPL C|B4 2 CJNE A,#8,rel|B5 2 CJNE A,dir,rel|B6 2 CJNE @Ri,#8,rel|B8 2 CJNE Rn,#8,rel
C0 2 PUSH dir|C2 1 CLR bit|C3 1 CLR C|C4 1 SWAP A|C5 1 XCH A,dir|C6 1 XCH A,@Ri|C8 1 XCH A,Rn
D0 2 POP dir|D2 1 SETB bit|D3 1 SETB C|D4 1 DA A|D5 2 DJNZ dir,rel|D6 1 XCHD A,@Ri|D8 2 DJNZ Rn,rel
E0 2 MOVX A,@DPTR|E2 2 MOVX A,@Ri|E4 1 CLR A|E5 1 MOV A,dir|E6 1 MOV A,@Ri|E8 1 MOV A,Rn
F0 2 MOVX @DPTR,A|F2 2 MOVX @Ri,A|F4 1 CPL A|F5 1 MOV dir,A|F6 1 MOV @Ri,A|F8 1 MOV Rn,A`;

const SIZE = { '#8': 1, dir: 1, bit: 1, '/bit': 1, rel: 1, a11: 1, '#16': 2, a16: 2 };
const OPS = new Array(256).fill(null); // { code, op, args, size }
const CYCLES = new Uint8Array(256);
const LENGTH = new Uint8Array(256).fill(1);
const FORMS = new Map(); // mnemonic -> its rows, one per operand pattern

for (const row of TABLE.trim().split(/[|\n]/)) {
  const [, hex, cycles, op, , pattern] = /^(\w\w) (\d) (\w+)( (.*))?$/.exec(row);
  const base = parseInt(hex, 16);
  const args = pattern ? pattern.split(',') : [];
  const size = 1 + args.reduce((n, a) => n + (SIZE[a] ?? 0), 0);
  if (!FORMS.has(op)) FORMS.set(op, []);
  FORMS.get(op).push({ base, args, size });
  const [count, stride] = args.includes('Rn') ? [8, 1] : args.includes('@Ri') ? [2, 1] : args.includes('a11') ? [8, 32] : [1, 1];
  for (let i = 0; i < count; i++) {
    const code = base + i * stride;
    OPS[code] = { code, op, size, args: args.map((a) => (a === 'Rn' ? `R${i}` : a === '@Ri' ? `@R${i}` : a)) };
    CYCLES[code] = Number(cycles);
    LENGTH[code] = size;
  }
}

// ---------------------------------------------------------------- built-in names

const SFR = {
  P0: 0x80, SP: 0x81, DPL: 0x82, DPH: 0x83, PCON: 0x87, TCON: 0x88, TMOD: 0x89, TL0: 0x8a, TL1: 0x8b,
  TH0: 0x8c, TH1: 0x8d, P1: 0x90, SCON: 0x98, SBUF: 0x99, P2: 0xa0, IE: 0xa8, P3: 0xb0, IP: 0xb8,
  PSW: 0xd0, ACC: 0xe0, B: 0xf0,
};
const BITS = {
  IT0: 0x88, IE0: 0x89, IT1: 0x8a, IE1: 0x8b, TR0: 0x8c, TF0: 0x8d, TR1: 0x8e, TF1: 0x8f,
  RI: 0x98, TI: 0x99, RB8: 0x9a, TB8: 0x9b, REN: 0x9c, SM2: 0x9d, SM1: 0x9e, SM0: 0x9f,
  EX0: 0xa8, ET0: 0xa9, EX1: 0xaa, ET1: 0xab, ES: 0xac, EA: 0xaf,
  RXD: 0xb0, TXD: 0xb1, INT0: 0xb2, INT1: 0xb3, T0: 0xb4, T1: 0xb5, WR: 0xb6, RD: 0xb7,
  PX0: 0xb8, PT0: 0xb9, PX1: 0xba, PT1: 0xbb, PS: 0xbc,
  P: 0xd0, OV: 0xd2, RS0: 0xd3, RS1: 0xd4, F0: 0xd5, AC: 0xd6, CY: 0xd7,
};
const SFR_NAME = new Map(Object.entries(SFR).map(([k, v]) => [v, k]));
const BIT_NAME = new Map(Object.entries(BITS).map(([k, v]) => [v, k]));

const DESCRIBE = {
  NOP: 'Does nothing for one machine cycle.',
  MOV: 'Copies a value into a register, a memory byte or a bit.',
  MOVC: 'Reads a byte from program memory into A, used for lookup tables.',
  MOVX: 'Copies a byte between A and external memory.',
  PUSH: 'Saves a direct byte on top of the stack.',
  POP: 'Takes the top byte off the stack into a direct address.',
  XCH: 'Swaps A with another byte.',
  XCHD: 'Swaps only the low four bits of A with those of a byte in internal RAM.',
  ADD: 'Adds a value to A.',
  ADDC: 'Adds a value and the carry flag to A.',
  SUBB: 'Subtracts a value and the carry flag from A.',
  INC: 'Adds 1 without changing the carry flag.',
  DEC: 'Subtracts 1 without changing the carry flag.',
  MUL: 'Multiplies A by B, leaving the low byte in A and the high byte in B.',
  DIV: 'Divides A by B, leaving the result in A and the remainder in B.',
  DA: 'Corrects A after adding two BCD numbers.',
  ANL: 'ANDs two values bit by bit, or ANDs the carry flag with a bit.',
  ORL: 'ORs two values bit by bit, or ORs the carry flag with a bit.',
  XRL: 'XORs two values bit by bit.',
  CLR: 'Sets A, the carry flag or a bit to 0.',
  SETB: 'Sets the carry flag or a bit to 1.',
  CPL: 'Inverts A, the carry flag or a bit.',
  RL: 'Rotates A one place left.',
  RLC: 'Rotates A one place left through the carry flag.',
  RR: 'Rotates A one place right.',
  RRC: 'Rotates A one place right through the carry flag.',
  SWAP: 'Swaps the high and low four bits of A.',
  AJMP: 'Jumps to an address in the same 2 KB block.',
  LJMP: 'Jumps to any address in program memory.',
  SJMP: 'Jumps to a label up to about 127 bytes away.',
  JMP: 'Jumps to a label, or to the address A + DPTR.',
  JZ: 'Jumps if A is 0.',
  JNZ: 'Jumps if A is not 0.',
  JC: 'Jumps if the carry flag is 1.',
  JNC: 'Jumps if the carry flag is 0.',
  JB: 'Jumps if a bit is 1.',
  JNB: 'Jumps if a bit is 0.',
  JBC: 'Jumps if a bit is 1, and clears that bit.',
  CJNE: 'Compares two values and jumps if they are different.',
  DJNZ: 'Subtracts 1 and jumps if the result is not 0, used for loops.',
  ACALL: 'Calls a subroutine in the same 2 KB block.',
  LCALL: 'Calls a subroutine anywhere in program memory.',
  CALL: 'Calls a subroutine. Assembled as LCALL.',
  RET: 'Returns from a subroutine.',
  RETI: 'Returns from an interrupt routine.',
};
const MNEMONICS = Object.keys(DESCRIBE);

const FROM_8085 = {
  MVI: 'MOV with #, for example MOV R2,#25H', LXI: 'MOV DPTR,#2000H',
  LDA: 'MOV DPTR,#address and then MOVX A,@DPTR', STA: 'MOV DPTR,#address and then MOVX @DPTR,A',
  LDAX: 'MOVX A,@DPTR', STAX: 'MOVX @DPTR,A', LHLD: 'MOVX A,@DPTR twice, with INC DPTR between',
  SHLD: 'MOVX @DPTR,A twice, with INC DPTR between', XCHG: 'XCH A,R2 for one byte at a time',
  HLT: 'SJMP $ to stop at the end of a program', IN: 'MOV A,P1 to read a port', OUT: 'MOV P1,A to write a port',
  ADI: 'ADD A,#25H', ACI: 'ADDC A,#25H', ADC: 'ADDC, for example ADDC A,R2',
  SUB: 'CLR C and then SUBB A,R2', SUI: 'CLR C and then SUBB A,#25H', SBB: 'SUBB, for example SUBB A,R2', SBI: 'SUBB A,#25H',
  ANA: 'ANL A,R2', ANI: 'ANL A,#25H', ORA: 'ORL A,R2', ORI: 'ORL A,#25H', XRA: 'XRL A,R2', XRI: 'XRL A,#25H',
  CMP: 'CJNE, for example CJNE A,30H,LABEL', CPI: 'CJNE A,#25H,LABEL',
  INR: 'INC, for example INC R2', DCR: 'DEC, for example DEC R2', INX: 'INC DPTR',
  DCX: 'DEC DPL, since the 8051 has no 16-bit decrement', DAD: 'ADD on the low bytes and then ADDC on the high bytes',
  DAA: 'DA A', CMA: 'CPL A', CMC: 'CPL C', STC: 'SETB C', RAL: 'RLC A', RAR: 'RRC A',
  EI: 'SETB EA', DI: 'CLR EA', RIM: 'MOV A,IE', SIM: 'MOV IE,#81H', RST: 'LCALL with an address',
  PCHL: 'JMP @A+DPTR', SPHL: 'MOV SP,#value', XTHL: 'POP and PUSH',
  JP: 'JNB ACC.7,LABEL', JM: 'JB ACC.7,LABEL', JPE: 'JNB P,LABEL', JPO: 'JB P,LABEL',
};
for (const c of ['CNZ', 'CZ', 'CNC', 'CC', 'CPO', 'CPE', 'CP', 'CM']) FROM_8085[c] = 'a conditional jump around an LCALL';
for (const c of ['RNZ', 'RZ', 'RNC', 'RC', 'RPO', 'RPE', 'RP', 'RM']) FROM_8085[c] = 'a conditional jump around a RET';

// ---------------------------------------------------------------- assembler side

const SAMPLE = {
  '#8': '#25H', '#16': '#1234H', dir: '30H', bit: 'P1.0', '/bit': '/P1.0', rel: 'LABEL', a11: 'LABEL', a16: 'LABEL', Rn: 'R2', '@Ri': '@R0',
};
const sample = (op, form) => `${op} ${form.args.map((a) => SAMPLE[a] ?? a).join(',')}`.trim();
const listOf = (items) => (items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} or ${items.at(-1)}`);
const hexText = (v, w) => {
  const s = v.toString(16).toUpperCase().padStart(w, '0');
  return `${/^[A-F]/.test(s) ? '0' : ''}${s}H`;
};

const REGISTER = /^(A|AB|C|DPTR|PC|R[0-7]|@R[01]|@DPTR|@A\+DPTR|@A\+PC)$/;

// What kind of operand is this? Anything that isn't a register or # is an address of some sort.
function classify(text) {
  const t = text.replace(/\s+/g, '').toUpperCase();
  if (REGISTER.test(t)) return t;
  if (t === '@DPTR+A') return '@A+DPTR';
  if (t === '@PC+A') return '@A+PC';
  if (t[0] === '#' || t[0] === '/' || t[0] === '@') return t[0];
  return 'addr';
}

function fits(pattern, kind) {
  switch (pattern) {
    case 'Rn': return /^R[0-7]$/.test(kind);
    case '@Ri': return /^@R[01]$/.test(kind);
    case '#8': case '#16': return kind === '#';
    case '/bit': return kind === '/';
    case 'dir': case 'bit': case 'rel': case 'a11': case 'a16': return kind === 'addr';
    default: return pattern === kind;
  }
}

function distance(a, b) {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let diag = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const up = row[j];
      row[j] = Math.min(up + 1, row[j - 1] + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1));
      diag = up;
    }
  }
  return row[b.length];
}

function unknownInstruction(op, operands) {
  const after = operands[0]?.split(/\s/)[0].toUpperCase();
  if (MNEMONICS.includes(after)) return `If ${op} is a label, put a colon after it: ${op}: ${after}`;
  if (Object.hasOwn(FROM_8085, op)) return `${op} is an 8085 instruction. On the 8051 use ${FROM_8085[op]}`;
  let best = '', score = 3;
  for (const m of MNEMONICS) {
    const d = distance(op, m);
    if (d < score && d < Math.max(op.length, m.length) - 1) { best = m; score = d; }
  }
  return `"${op}" isn't an 8051 instruction.${best ? ` Did you mean ${best}?` : ' Check the spelling, or add a colon after it if it is a label'}`;
}

// The operands are the right number but this combination doesn't exist. Explain the usual slips first.
function wrongForm(op, operands, kinds, forms) {
  const has = (k) => kinds.includes(k);
  const isReg = (k) => /^R[0-7]$/.test(k);
  const badIndirect = kinds.findIndex((k) => k === '@');
  if (badIndirect >= 0) {
    if (/^@\s*R[2-7]$/i.test(operands[badIndirect])) return `Only R0 and R1 can point to memory, so ${operands[badIndirect]} doesn't exist. Use @R0 or @R1`;
    return `"${operands[badIndirect]}" isn't a valid pointer. Use @R0, @R1 or @DPTR`;
  }
  if (op === 'PUSH' || op === 'POP') {
    if (kinds[0] === 'A') return `Write ${op} ACC. ${op} needs the address name of the accumulator`;
    if (isReg(kinds[0])) return `${op} can't take a register name. Use its address instead: ${op} 0${kinds[0][1]}H is ${kinds[0]} in bank 0`;
    if (kinds[0] === 'DPTR') return `${op} moves one byte at a time. Use ${op} DPL and ${op} DPH`;
    if (kinds[0] === 'C') return `Write ${op} PSW to ${op === 'PUSH' ? 'save' : 'restore'} the flags`;
  }
  if (op === 'MOV') {
    if (has('@A+DPTR') || has('@A+PC')) return `Use MOVC to read program memory: MOVC A,${has('@A+PC') ? '@A+PC' : '@A+DPTR'}`;
    if (has('@DPTR')) return `Use MOVX to reach external memory: MOVX ${kinds[0] === '@DPTR' ? '@DPTR,A' : 'A,@DPTR'}`;
    if (kinds[0] === '#') return "A number can't be the destination. Put the place to store it first, for example MOV A,#25H";
    if (kinds[0] === 'DPTR' && kinds[1] === 'addr') return `Put # in front to load a value: MOV DPTR,#${operands[1]}`;
    if (has('DPTR')) return 'DPTR can only be loaded with a constant: MOV DPTR,#1234H. For single bytes use DPL and DPH';
    if (kinds.every((k) => isReg(k) || /^@R/.test(k))) return `The 8051 can't copy ${kinds[1]} straight to ${kinds[0]}. Go through A: MOV A,${kinds[1]} and then MOV ${kinds[0]},A`;
    if (has('C')) return 'C can only be copied to or from a single bit, for example MOV P1.0,C';
    if (has('PC')) return "PC can't be copied. Use a jump or a call to change it";
    if (kinds[0] === 'A' && kinds[1] === 'A') return 'MOV A,A does nothing and the 8051 has no such instruction';
  }
  if (op === 'MOVX') return 'MOVX only copies between A and @DPTR, @R0 or @R1, for example MOVX A,@DPTR';
  if (op === 'MOVC') return 'MOVC has two forms: MOVC A,@A+DPTR and MOVC A,@A+PC';
  if (op === 'DEC' && kinds[0] === 'DPTR') return 'The 8051 has INC DPTR but no DEC DPTR. Change DPL and DPH instead';
  if (/^(ADD|ADDC|SUBB|XCH|XCHD)$/.test(op) && kinds[0] !== 'A') return `${op} always works on A, so write A first: ${sample(op, forms[0])}`;
  if (/^(SETB|CLR|CPL)$/.test(op) && !has('#')) return `${op} works on ${op === 'SETB' ? 'C or one bit' : 'A, C or one bit'}, not on ${operands[0]}. For a whole byte use MOV`;
  if (/^J(N?B|BC)$/.test(op) && kinds[0] === 'C') return op === 'JBC' ? 'JBC needs a bit address such as CY' : `Use ${op === 'JB' ? 'JC' : 'JNC'} LABEL to test the carry flag`;
  if (op === 'CJNE' && kinds[1] === 'addr' && kinds[0] !== 'A') return `${operands[0]} can only be compared with a constant: CJNE ${operands[0]},#25H,LABEL`;
  if (forms.every((f) => f.args.length === 1 && /^(rel|a11|a16)$/.test(f.args[0]))) return `${op} needs a label or an address, not "${operands[0]}"`;
  const accIn = operands.findIndex((o) => /^ACC$/i.test(o));
  if (accIn >= 0 && forms.some((f) => f.args.every((a, i) => fits(a, i === accIn ? 'A' : kinds[i])))) return `Write A instead of ACC here: ${op} ${operands.map((o, i) => (i === accIn ? 'A' : o)).join(',')}`;
  return `${op} can't be used with ${operands.join(',')}. It can look like ${listOf(forms.slice(0, 6).map((f) => sample(op, f)))}`;
}

function valueOf(text, ctx) {
  try { return ctx.value(text); } catch (e) {
    if (e instanceof AsmError && /^[DEHLM]$/i.test(text)) {
      throw new AsmError(`The 8051 has no register ${text.toUpperCase()}, that is an 8085 name. Use R0 to R7${/^m$/i.test(text) ? ', or @R0 and @DPTR to point to memory' : ''}`);
    }
    throw e;
  }
}

const DOTTED = /^([^'"]*)\.\s*([^.'"]+)$/;

function parseBit(raw, ctx) {
  const text = raw.trim();
  const name = text.toUpperCase();
  const dot = DOTTED.exec(text);
  if (dot) {
    const base = dot[1].trim();
    if (!base || !/^[\w?$()+\-*/ ]+$/.test(base)) throw new AsmError(`"${text}" isn't a bit. Write it like P1.0 or 20H.0`);
    if (/^A$/i.test(base)) throw new AsmError(`Write ACC.${dot[2]} for a bit of the accumulator`);
    if (/^(R[0-7]|DPTR|C)$/i.test(base)) throw new AsmError(`The bits of ${base.toUpperCase()} can't be used one by one. Copy it to A and use ACC.${dot[2]}`);
    const byte = valueOf(base, ctx), bit = valueOf(dot[2], ctx);
    if (bit < 0 || bit > 7) throw new AsmError(`Bits are numbered 0 to 7, so ${text} doesn't exist`);
    if (byte >= 0x20 && byte <= 0x2f) return (byte - 0x20) * 8 + bit;
    if (byte >= 0x80 && byte <= 0xff && byte % 8 === 0) return byte + bit;
    throw new AsmError(`The bits of ${base} can't be used one by one. That works for 20H to 2FH and for registers such as P1, ACC, PSW and TCON. Use ANL or ORL on the whole byte`);
  }
  if (name === 'ACC') throw new AsmError('ACC is a whole byte. Write A for the whole accumulator, or name one bit such as ACC.0');
  if (Object.hasOwn(SFR, name)) {
    const addr = SFR[name];
    throw new AsmError(addr % 8 ? `${name} is a whole byte and its bits can't be used one by one. Use MOV, ANL or ORL on ${name}` : `${name} is a whole byte. Name one bit, for example ${name}.0`);
  }
  if (/^A$/i.test(text)) throw new AsmError('A is a whole byte. Name one bit, for example ACC.0');
  const v = valueOf(text, ctx);
  if (v < 0 || v > 0xff) throw new AsmError(`${text} isn't a bit address. Bit addresses go from 0 to FFH`);
  return v;
}

function parseDirect(text, ctx) {
  if (DOTTED.test(text)) throw new AsmError(`${text} is a single bit, but a whole byte is needed here. Use SETB, CLR, or MOV C,${text}`);
  if (Object.hasOwn(BITS, text.toUpperCase())) throw new AsmError(`${text} is a single bit, but a whole byte is needed here. Use SETB, CLR, JB or MOV C,${text}`);
  const v = valueOf(text, ctx);
  if (v < 0 || v > 0xff) throw new AsmError(`${text} is outside internal memory (0 to FFH). For external memory use MOV DPTR,#${text} and MOVX`);
  return v;
}

function immediate(raw, ctx, wide) {
  const text = raw.trim().slice(1).trim();
  if (!text) throw new AsmError('A value is missing after #');
  if (Object.hasOwn(BITS, text.toUpperCase())) throw new AsmError(`${text} is the name of a bit, not a number.${/^F0$/i.test(text) ? ' For the hex number write #0F0H' : ''}`);
  return wide ? ctx.word(text) : ctx.byte(text);
}

function operandBytes(pattern, text, op, ctx) {
  switch (pattern) {
    case '#8': return [immediate(text, ctx, false)];
    case '#16': { const v = immediate(text, ctx, true); return [v >> 8, v & 0xff]; }
    case 'dir': return [parseDirect(text, ctx)];
    case 'bit': return [parseBit(text, ctx)];
    case '/bit': return [parseBit(text.trim().slice(1), ctx)];
    case 'a16': { const v = ctx.word(text); return [v >> 8, v & 0xff]; }
    case 'rel': {
      const d = ((ctx.word(text) - ctx.next) << 16) >> 16;
      if (d < -128 || d > 127) {
        throw new AsmError(`${text} is too far away: ${Math.abs(d)} bytes ${d < 0 ? 'back' : 'ahead'}, and ${op} reaches 128 back or 127 ahead. ${op === 'SJMP' ? 'Use LJMP instead' : `Let ${op} jump to a nearby LJMP ${text}`}`);
      }
      return [d & 0xff];
    }
    default: return [];
  }
}

function encode(name, operands, ctx) {
  let op = name;
  if (op === 'CALL') op = 'LCALL';
  if (op === 'JMP' && operands.length === 1 && !operands[0].startsWith('@')) op = 'LJMP';
  const forms = FORMS.get(op);
  if (!forms) throw new AsmError(unknownInstruction(op, operands));
  const kinds = operands.map(classify);
  const counted = forms.filter((f) => f.args.length === operands.length);
  if (!counted.length) {
    if ((op === 'MUL' || op === 'DIV') && kinds.join() === 'A,addr') throw new AsmError(`Write ${op} AB, without a comma`);
    const counts = [...new Set(forms.map((f) => f.args.length))];
    const needs = counts[0] === 0 ? 'takes no operands' : `needs ${listOf(counts)} ${counts.at(-1) === 1 ? 'operand' : 'operands'}`;
    throw new AsmError(`${name} ${needs}, but this line has ${operands.length}. Write it like ${sample(op, forms[0])}`);
  }
  const form = counted.find((f) => f.args.every((a, i) => fits(a, kinds[i])));
  if (!form) throw new AsmError(wrongForm(op, operands, kinds, counted));

  let code = form.base;
  form.args.forEach((a, i) => { if (a === 'Rn' || a === '@Ri') code += Number(kinds[i].at(-1)); });
  return {
    size: form.size,
    emit(c) {
      if (form.args[0] === 'a11') {
        const target = c.word(operands[0]);
        if ((target ^ c.next) & 0xf800) throw new AsmError(`${operands[0]} is in a different 2 KB block, which ${op} can't reach. Use ${op === 'AJMP' ? 'LJMP' : 'LCALL'} instead`);
        return [code | ((target >> 3) & 0xe0), target & 0xff];
      }
      const parts = form.args.map((a, i) => operandBytes(a, operands[i], op, c));
      if (code === 0x85) parts.reverse(); // MOV direct,direct stores the source first
      return [code, ...parts.flat()];
    },
  };
}

export const isa = {
  name: '8051',
  origin: 0,
  symbols: { ...SFR, ...BITS },
  reserved: new Set([
    ...MNEMONICS, 'A', 'AB', 'C', 'DPTR', 'PC', 'R0', 'R1', 'R2', 'R3', 'R4', 'R5', 'R6', 'R7',
    'HIGH', 'LOW', 'NOT', 'AND', 'OR', 'XOR', 'SHL', 'SHR', 'MOD',
  ]),
  bigEndianWords: true,
  mnemonics: MNEMONICS,
  describe: DESCRIBE,
  bit: parseBit,
  encode,
};

// ---------------------------------------------------------------- the chip

const ODD = new Uint8Array(256);
for (let i = 1; i < 256; i++) ODD[i] = ODD[i >> 1] ^ (i & 1);

const SOURCES = [
  { name: 'INT0', label: 'External 0', vector: 0x03 },
  { name: 'TF0', label: 'Timer 0', vector: 0x0b },
  { name: 'INT1', label: 'External 1', vector: 0x13 },
  { name: 'TF1', label: 'Timer 1', vector: 0x1b },
  { name: 'SERIAL', label: 'Serial port', vector: 0x23 },
];
const [P0, SP, DPL, DPH, PCON, TCON, TMOD, TL0, TL1, P1, SCON, SBUF, P2, IE, P3, IP, PSW, ACC, B] = [
  0x80, 0x81, 0x82, 0x83, 0x87, 0x88, 0x89, 0x8a, 0x8b, 0x90, 0x98, 0x99, 0xa0, 0xa8, 0xb0, 0xb8, 0xd0, 0xe0, 0xf0];
const isPort = (addr) => (addr & 0xcf) === 0x80; // 80H, 90H, A0H, B0H

export class Cpu {
  constructor({ clockHz = 11059200 } = {}) {
    this.clockHz = clockHz;
    this.clocksPerCycle = 12;
    this.code = new Uint8Array(0x10000);
    this.programmed = new Uint8Array(0x10000); // 1 where a program byte was loaded
    this.iram = new Uint8Array(256);
    this.xram = new Uint8Array(0x10000);
    this.sfr = new Uint8Array(256); // indexed by address, only 80H-FFH used
    this.pins = new Uint8Array(4).fill(0xff); // what the outside world drives onto P0-P3
    this.spaces = [
      { id: 'code', label: 'Program memory', size: 0x10000, base: 0 },
      { id: 'iram', label: 'Internal RAM', size: 256, base: 0 },
      { id: 'sfr', label: 'Special registers', size: 128, base: 0x80 },
      { id: 'xram', label: 'External memory', size: 0x10000, base: 0 },
    ];
    this.record = null;
    this.onPort = null;
    this.onSerial = null;
    this.entry = 0;
    this.result = { cycles: 0, event: null };
    this.reset();
  }

  // Memory contents survive a reset, as they do on the chip.
  reset() {
    const s = this.sfr;
    s.fill(0);
    s[SP] = 7;
    s[P0] = s[P1] = s[P2] = s[P3] = 0xff;
    this.pc = this.entry;
    this.cycles = 0;
    this.instructions = 0;
    this.halted = false;
    this.lastP3 = this.pins[3]; // P3 at the previous sample, for edge detection
    this.sampled = 0; // interrupt requests seen one cycle before the end of the last step
    this.hold = false; // RETI or IE/IP access: one more instruction before any interrupt
    this.serving = [0, 0]; // source number + 1 in service at low and high priority
    this.txByte = 0;
    this.txNinth = 0;
    this.txBits = 0; // bit times until TI
    this.txClock = 0;
    this.rxHalf = 0; // half bit times into the byte being received, 0 when idle
    this.rxClock = 0;
    this.rxQueue = [];
  }

  load(asm) {
    this.code.set(asm.image);
    this.programmed.set(asm.used);
    // The chip always starts at 0. Only a program with no instruction there starts at its first one.
    this.entry = asm.lines.some((l) => l.addr === 0 && !l.data) ? 0 : asm.entry;
    this.reset();
  }

  clearMemory() {
    this.iram.fill(0);
    this.xram.fill(0);
  }

  // ---- outside world

  latch(port) { return this.sfr[0x80 + port * 16]; }

  serialInput(byte, ninth = 1) { this.rxQueue.push((byte & 0xff) | (ninth ? 0x100 : 0)); }

  get idle() { return (this.sfr[PCON] & 3) === 1; }

  get poweredDown() { return (this.sfr[PCON] & 2) !== 0; }

  interruptState() {
    const s = this.sfr, req = this.requests(), p3 = s[P3] & this.pins[3];
    const enabled = (s[IE] & 0x80) !== 0;
    return {
      enabled,
      canWake: enabled && (s[IE] & 0x1f) !== 0 && !this.poweredDown,
      sources: SOURCES.map((src, i) => {
        const external = i === 0 || i === 2; // INT0 is P3.2 and IT0 is TCON.0, INT1 is P3.3 and IT1 is TCON.2
        return {
          ...src,
          active: external && !(p3 & (i ? 8 : 4)),
          allowed: ((s[IE] >> i) & 1) === 1,
          pending: ((req >> i) & 1) === 1,
          trigger: !external ? 'internal' : (s[TCON] >> i) & 1 ? 'edge' : 'level',
          priority: (s[IP] >> i) & 1,
          inService: this.serving.includes(i + 1),
        };
      }),
    };
  }

  // ---- debugger access, free of side effects

  read(space, addr) {
    switch (space) {
      case 'code': return this.code[addr & 0xffff];
      case 'iram': return this.iram[addr & 0xff];
      case 'xram': return this.xram[addr & 0xffff];
      case 'sfr': return addr === PSW ? this.psw() : this.sfr[addr | 0x80];
      default: throw new RangeError(`No memory called ${space}`);
    }
  }

  write(space, addr, value) {
    const v = value & 0xff;
    switch (space) {
      case 'code': this.code[addr & 0xffff] = v; this.programmed[addr & 0xffff] = 1; break;
      case 'iram': this.iram[addr & 0xff] = v; break;
      case 'xram': this.xram[addr & 0xffff] = v; break;
      case 'sfr': this.sfr[addr | 0x80] = v; break;
      default: throw new RangeError(`No memory called ${space}`);
    }
  }

  psw() { return (this.sfr[PSW] & 0xfe) | ODD[this.sfr[ACC]]; }

  registers() {
    const s = this.sfr, bank = s[PSW] & 0x18;
    const list = [
      { name: 'A', value: s[ACC], bits: 8, group: 'Accumulator' },
      { name: 'B', value: s[B], bits: 8, group: 'Accumulator' },
    ];
    for (let i = 0; i < 8; i++) list.push({ name: `R${i}`, value: this.iram[bank + i], bits: 8, group: `Bank ${bank >> 3}` });
    list.push(
      { name: 'DPTR', value: (s[DPH] << 8) | s[DPL], bits: 16, group: 'Pointers' },
      { name: 'SP', value: s[SP], bits: 8, group: 'Pointers' },
      { name: 'PC', value: this.pc, bits: 16, group: 'Pointers' },
      { name: 'PSW', value: this.psw(), bits: 8, group: 'Status' },
    );
    return list;
  }

  setRegister(name, value) {
    const n = name.toUpperCase(), s = this.sfr;
    if (/^R[0-7]$/.test(n)) this.iram[(s[PSW] & 0x18) + Number(n[1])] = value;
    else if (n === 'PC') this.pc = value & 0xffff;
    else if (n === 'DPTR') { s[DPH] = value >> 8; s[DPL] = value; }
    else if (n === 'A') s[ACC] = value;
    else if (Object.hasOwn(SFR, n)) s[SFR[n]] = value;
    else throw new RangeError(`No register called ${name}`);
  }

  flags() {
    const p = this.psw();
    return [
      { name: 'CY', label: 'Carry', value: p >> 7 },
      { name: 'AC', label: 'Half carry', value: (p >> 6) & 1 },
      { name: 'F0', label: 'User flag', value: (p >> 5) & 1 },
      { name: 'RS1', label: 'Bank select 1', value: (p >> 4) & 1 },
      { name: 'RS0', label: 'Bank select 0', value: (p >> 3) & 1 },
      { name: 'OV', label: 'Overflow', value: (p >> 2) & 1 },
      { name: 'P', label: 'Odd parity of A', value: p & 1 },
    ];
  }

  // P always follows A, so setting it has no effect.
  setFlag(name, value) {
    const bit = { CY: 7, AC: 6, F0: 5, RS1: 4, RS0: 3, OV: 2, P: 0 }[name.toUpperCase()];
    if (bit === undefined) throw new RangeError(`No flag called ${name}`);
    this.sfr[PSW] = (this.sfr[PSW] & ~(1 << bit)) | (value ? 1 << bit : 0);
  }

  // Everything except iram, xram and code. Special registers are in here, so they never appear in `record`.
  snapshot() {
    return {
      pc: this.pc, cycles: this.cycles, instructions: this.instructions, halted: this.halted,
      sfr: this.sfr.slice(0x80), pins: this.pins.slice(), lastP3: this.lastP3,
      sampled: this.sampled, hold: this.hold, serving: this.serving.slice(),
      txByte: this.txByte, txNinth: this.txNinth, txBits: this.txBits, txClock: this.txClock,
      rxHalf: this.rxHalf, rxClock: this.rxClock, rxQueue: this.rxQueue.slice(),
    };
  }

  restore(snap) {
    const { sfr, pins, serving, rxQueue, ...rest } = snap;
    Object.assign(this, rest);
    this.sfr.set(sfr, 0x80);
    this.pins.set(pins);
    this.serving = serving.slice();
    this.rxQueue = rxQueue.slice();
  }

  // ---- code inspection

  isCall(addr) {
    const op = this.code[addr & 0xffff];
    return op === 0x12 || (op & 0x1f) === 0x11;
  }

  instructionLength(addr) { return LENGTH[this.code[addr & 0xffff]]; }

  disassemble(addr) {
    const at = (i) => this.code[(addr + i) & 0xffff];
    const code = at(0), row = OPS[code];
    if (!row) return { text: `DB ${hexText(code, 2)}`, length: 1 };
    const next = addr + row.size;
    const dirName = (v) => SFR_NAME.get(v) ?? hexText(v, 2);
    const bitName = (v) => {
      if (v < 0x80) return `${hexText(0x20 + (v >> 3), 2)}.${v & 7}`;
      if (BIT_NAME.has(v) && (v & 0xf8) !== P3) return BIT_NAME.get(v);
      return SFR_NAME.has(v & 0xf8) ? `${SFR_NAME.get(v & 0xf8)}.${v & 7}` : hexText(v, 2);
    };
    let i = 1;
    const args = row.args.map((a) => {
      switch (a) {
        case '#8': return `#${hexText(at(i++), 2)}`;
        case '#16': i += 2; return `#${hexText((at(i - 2) << 8) | at(i - 1), 4)}`;
        case 'a16': i += 2; return hexText((at(i - 2) << 8) | at(i - 1), 4);
        case 'a11': return hexText((next & 0xf800) | ((code & 0xe0) << 3) | at(i++), 4);
        case 'rel': return hexText((next + ((at(i++) << 24) >> 24)) & 0xffff, 4);
        case 'dir': return dirName(at(i++));
        case 'bit': return bitName(at(i++));
        case '/bit': return `/${bitName(at(i++))}`;
        default: return a;
      }
    });
    if (code === 0x85) args.reverse();
    return { text: `${row.op} ${args.join(',')}`.trim(), length: row.size };
  }

  // ---- running

  step() {
    const r = this.result, s = this.sfr;
    r.event = null;
    this.halted = false;

    if (s[PCON] & 2) { // power-down stops the oscillator, only a reset helps
      r.cycles = 1;
      this.cycles += 1;
      this.halted = true;
      r.event = 'halt';
      return r;
    }

    if (this.hold) this.hold = false;
    else if (this.sampled && (s[IE] & 0x80)) {
      const src = this.nextInterrupt();
      if (src >= 0) {
        this.enterInterrupt(src);
        r.event = 'interrupt';
        r.cycles = 2;
        return r;
      }
    }

    if (s[PCON] & 1) {
      this.spend(1);
      r.cycles = 1;
      this.halted = true;
      if (!this.canWake()) r.event = 'halt'; // nothing left that could wake it
      return r;
    }

    const pc = this.pc, op = this.code[pc];
    if (op === 0xa5 || !this.programmed[pc]) {
      r.cycles = 0;
      r.event = { error: this.fetchError(pc) };
      return r;
    }
    const cycles = CYCLES[op];
    this.spend(cycles);
    this.execute(op, pc);
    this.instructions += 1;
    r.cycles = cycles;
    if (s[PCON] & 3) this.halted = true;
    // A jump to itself is how 8051 programs stop. It counts as the end once nothing can interrupt it.
    if (this.pc === pc && (op === 0x80 || op === 0x02 || (op & 0x1f) === 1) && !this.canWake() && !this.sending()) {
      this.halted = true;
      r.event = 'halt';
    }
    return r;
  }

  fetchError(pc) {
    const at = hexText(pc, 4);
    if (this.programmed[pc]) return `The byte A5H at ${at} isn't an 8051 instruction. The program may have run into data`;
    const src = SOURCES.find((x) => x.vector === pc);
    if (src && this.serving.includes(SOURCES.indexOf(src) + 1)) return `The ${src.label} interrupt jumped to ${at}, but there is no routine there. Add ORG ${hexText(pc, 2)} with your interrupt routine`;
    return `The program ran to ${at}, where there are no instructions. End the main program with SJMP $ and each subroutine with RET`;
  }

  // Let time pass, noting the interrupt requests present one cycle before the end.
  spend(n) {
    this.cycles += n;
    if (n > 1) this.tick(n - 1);
    this.sampled = this.requests();
    this.tick(1);
  }

  requests() {
    const t = this.sfr[TCON];
    return ((t >> 1) & 1) | ((t >> 4) & 2) | ((t >> 1) & 4) | ((t >> 4) & 8) | (this.sfr[SCON] & 3 ? 16 : 0);
  }

  nextInterrupt() {
    const s = this.sfr;
    if (this.serving[1]) return -1;
    let p = this.sampled & this.requests() & s[IE] & 0x1f;
    if (p & s[IP]) p &= s[IP];
    else if (this.serving[0]) return -1;
    return p ? 31 - Math.clz32(p & -p) : -1;
  }

  canWake() {
    const s = this.sfr;
    if (!(s[IE] & 0x80) || this.serving[1]) return false;
    return (s[IE] & 0x1f & (this.serving[0] ? s[IP] : 0xff)) !== 0;
  }

  enterInterrupt(src) {
    const s = this.sfr;
    s[PCON] &= ~1;
    // Hardware clears the timer flags, and the external flags only when edge-triggered.
    if (src === 1) s[TCON] &= ~0x20;
    else if (src === 3) s[TCON] &= ~0x80;
    else if (src === 0 && (s[TCON] & 1)) s[TCON] &= ~2;
    else if (src === 2 && (s[TCON] & 4)) s[TCON] &= ~8;
    this.serving[(s[IP] >> src) & 1] = src + 1;
    this.spend(2);
    this.push(this.pc & 0xff);
    this.push(this.pc >> 8);
    this.pc = SOURCES[src].vector;
  }

  // ---- timers, external interrupt pins and serial port

  tick(n) {
    const s = this.sfr;
    const p3 = s[P3] & this.pins[3];
    const fell = this.lastP3 & ~p3;
    this.lastP3 = p3;
    let tcon = s[TCON];
    if (tcon & 1) { if (fell & 4) tcon |= 2; } else tcon = p3 & 4 ? tcon & ~2 : tcon | 2;
    if (tcon & 4) { if (fell & 8) tcon |= 8; } else tcon = p3 & 8 ? tcon & ~8 : tcon | 8;

    let baud = 0;
    const tmod = s[TMOD], m0 = tmod & 3;
    if ((tcon & 0x50) || m0 === 3) {
      if ((tcon & 0x10) && (!(tmod & 8) || (p3 & 4))) {
        const count = tmod & 4 ? (fell >> 4) & 1 : n;
        if (count && this.advance(TL0, m0, count)) tcon |= 0x20;
      }
      if (m0 === 3) {
        // TH0 becomes a separate timer that borrows TR1 and TF1. Timer 1 runs on its own, without a flag.
        if (tcon & 0x40) {
          const v = s[0x8c] + n;
          s[0x8c] = v;
          if (v > 0xff) tcon |= 0x80;
        }
        baud = this.advance(TL1, (tmod >> 4) & 3, tmod & 0x40 ? (fell >> 5) & 1 : n);
      } else if ((tcon & 0x40) && (!(tmod & 0x80) || (p3 & 8))) {
        baud = this.advance(TL1, (tmod >> 4) & 3, tmod & 0x40 ? (fell >> 5) & 1 : n);
        if (baud) tcon |= 0x80;
      }
    }
    s[TCON] = tcon;
    if (baud || this.txBits || this.rxHalf || this.rxQueue.length) this.serial(n, baud);
  }

  // Adds count to a timer and returns how many times it overflowed. TH sits 2 above TL.
  advance(tl, mode, count) {
    const s = this.sfr, th = tl + 2;
    if (mode === 1) {
      const v = ((s[th] << 8) | s[tl]) + count;
      s[tl] = v;
      s[th] = v >> 8;
      return v >> 16;
    }
    if (mode === 2) {
      let v = s[tl] + count, over = 0;
      while (v > 0xff) { v += s[th] - 0x100; over++; }
      s[tl] = v;
      return over;
    }
    if (mode === 0) {
      const v = ((s[th] << 5) | (s[tl] & 0x1f)) + count;
      s[tl] = (s[tl] & 0xe0) | (v & 0x1f);
      s[th] = v >> 5;
      return v >> 13;
    }
    if (tl === TL1) return 0; // timer 1 holds its count in mode 3
    const v = s[tl] + count;
    s[tl] = v;
    return v >> 8;
  }

  sending() {
    if (!this.txBits) return false;
    if (!(this.sfr[SCON] & 0x40)) return true;
    // Modes 1 and 3 get their bit clock from timer 1. Without it the byte never leaves.
    const tmod = this.sfr[TMOD];
    return (tmod & 0x30) !== 0x30 && ((this.sfr[TCON] & 0x40) !== 0 || (tmod & 3) === 3);
  }

  serial(n, baud) {
    const s = this.sfr, mode = s[SCON] >> 6, double = s[PCON] >> 7;
    // Clock units that arrived, and how many make one bit.
    let units, bit;
    if (mode === 0) { units = n * 2; bit = 2; }
    else if (mode === 2) { units = (n * 12) << double; bit = 64; }
    else { units = baud << double; bit = 32; }

    // In modes 1 and 3 the divider runs all the time, so a byte starts on its next rollover.
    this.txClock += units;
    while (this.txClock >= bit) {
      this.txClock -= bit;
      if (this.txBits && --this.txBits === 0) {
        s[SCON] |= 2;
        if (this.onSerial) this.onSerial(this.txByte, this.txNinth);
      }
    }

    if (!(s[SCON] & 0x10)) { this.rxHalf = 0; return; }
    if (!this.rxHalf) {
      if (!this.rxQueue.length || (s[SCON] & 1)) return;
      this.rxHalf = 1;
      this.rxClock = 0;
      return;
    }
    this.rxClock += units;
    while (this.rxHalf && this.rxClock >= bit / 2) {
      this.rxClock -= bit / 2;
      this.rxHalf++;
      // RI comes in the middle of the last bit, 9.5 bits in. Mode 0 has 8 bits and one cycle of delay.
      if (this.rxHalf === (mode === 0 ? 17 : 20)) this.receive(mode);
      if (this.rxHalf > (mode === 0 ? 16 : mode === 1 ? 20 : 22)) this.rxHalf = 0;
    }
  }

  receive(mode) {
    const s = this.sfr;
    if (!this.rxQueue.length) return;
    const frame = this.rxQueue.shift();
    const ninth = mode === 1 ? 1 : frame >> 8;
    if ((s[SCON] & 1) || (mode && (s[SCON] & 0x20) && !ninth)) return; // SM2 skips frames without the ninth bit
    s[SBUF] = frame;
    if (mode) s[SCON] = (s[SCON] & ~4) | (ninth << 2);
    s[SCON] |= 1;
  }

  // ---- memory as instructions see it

  setRam(addr, v) {
    if (this.record !== null) this.record.push(['iram', addr, this.iram[addr]]);
    this.iram[addr] = v;
  }

  setXram(addr, v) {
    if (this.record !== null) this.record.push(['xram', addr, this.xram[addr]]);
    this.xram[addr] = v;
  }

  push(v) {
    const sp = (this.sfr[SP] + 1) & 0xff;
    this.sfr[SP] = sp;
    this.setRam(sp, v);
  }

  pop() {
    const sp = this.sfr[SP]--;
    return this.iram[sp];
  }

  // Ports give pins and latch combined. Instructions that change a port in place use getLatch.
  getDirect(addr) {
    if (addr < 0x80) return this.iram[addr];
    if (isPort(addr)) return this.sfr[addr] & this.pins[(addr >> 4) & 3];
    return this.getLatch(addr);
  }

  getLatch(addr) {
    if (addr < 0x80) return this.iram[addr];
    if (addr === PSW) return this.psw();
    if (addr === IE || addr === IP) this.hold = true;
    return this.sfr[addr];
  }

  setDirect(addr, v) {
    if (addr < 0x80) { this.setRam(addr, v); return; }
    if (addr === SBUF) { // writing sends, reading gives the last byte received
      const mode = this.sfr[SCON] >> 6;
      this.txByte = v;
      this.txNinth = mode < 2 ? 1 : (this.sfr[SCON] >> 3) & 1;
      this.txBits = [9, 10, 11, 11][mode];
      if (!(mode & 1)) this.txClock = 0;
      return;
    }
    if (addr === IE || addr === IP) this.hold = true;
    const old = this.sfr[addr];
    this.sfr[addr] = v;
    if (this.onPort !== null && old !== v && isPort(addr)) this.onPort((addr >> 4) & 3, v);
  }

  getBit(bit, latch = false) {
    const addr = bit < 0x80 ? 0x20 + (bit >> 3) : bit & 0xf8;
    return ((latch ? this.getLatch(addr) : this.getDirect(addr)) >> (bit & 7)) & 1;
  }

  setBit(bit, v) {
    const addr = bit < 0x80 ? 0x20 + (bit >> 3) : bit & 0xf8;
    const mask = 1 << (bit & 7), old = this.getLatch(addr);
    this.setDirect(addr, v ? old | mask : old & ~mask);
  }

  // ---- arithmetic

  add(b, c) {
    const s = this.sfr, a = s[ACC], sum = a + b + c;
    s[ACC] = sum;
    s[PSW] = (s[PSW] & 0x3b) | (sum > 0xff ? 0x80 : 0) | ((a & 15) + (b & 15) + c > 15 ? 0x40 : 0)
      | ((~(a ^ b) & (a ^ sum) & 0x80) >> 5);
  }

  subb(b) {
    const s = this.sfr, a = s[ACC], c = s[PSW] >> 7, d = a - b - c;
    s[ACC] = d;
    s[PSW] = (s[PSW] & 0x3b) | (d < 0 ? 0x80 : 0) | ((a & 15) - (b & 15) - c < 0 ? 0x40 : 0)
      | (((a ^ b) & (a ^ d) & 0x80) >> 5);
  }

  carry(on) { this.sfr[PSW] = (this.sfr[PSW] & 0x7f) | (on ? 0x80 : 0); }

  decimalAdjust() {
    const s = this.sfr;
    let v = s[ACC], cy = s[PSW] >> 7;
    if ((v & 15) > 9 || (s[PSW] & 0x40)) v += 6;
    if (v > 0xff) cy = 1;
    if (cy || (v & 0xf0) > 0x90) v += 0x60;
    if (v > 0xff) cy = 1;
    s[ACC] = v;
    this.carry(cy);
  }

  execute(op, pc) {
    const s = this.sfr, m = this.iram, code = this.code;
    const b1 = code[(pc + 1) & 0xffff], b2 = code[(pc + 2) & 0xffff];
    const next = (pc + LENGTH[op]) & 0xffff;
    const rn = (s[PSW] & 0x18) | (op & 7); // address of Rn
    const ri = m[(s[PSW] & 0x18) | (op & 1)]; // value of R0 or R1
    this.pc = next;

    // The low half of the opcode chooses the operand, so most groups share one line per operand kind.
    switch (op) {
      case 0x00: break;
      case 0x02: this.pc = (b1 << 8) | b2; break;
      case 0x12: this.push(next & 0xff); this.push(next >> 8); this.pc = (b1 << 8) | b2; break;
      case 0x01: case 0x21: case 0x41: case 0x61: case 0x81: case 0xa1: case 0xc1: case 0xe1:
        this.pc = (next & 0xf800) | ((op & 0xe0) << 3) | b1; break;
      case 0x11: case 0x31: case 0x51: case 0x71: case 0x91: case 0xb1: case 0xd1: case 0xf1:
        this.push(next & 0xff); this.push(next >> 8);
        this.pc = (next & 0xf800) | ((op & 0xe0) << 3) | b1; break;
      case 0x32: // RETI also ends the interrupt level
        if (this.serving[1]) this.serving[1] = 0; else this.serving[0] = 0;
        this.hold = true;
      // falls through
      case 0x22: { const hi = this.pop(); this.pc = (hi << 8) | this.pop(); break; }

      case 0x03: s[ACC] = (s[ACC] >> 1) | (s[ACC] << 7); break;
      case 0x13: { const a = s[ACC]; s[ACC] = (a >> 1) | (s[PSW] & 0x80); this.carry(a & 1); break; }
      case 0x23: s[ACC] = (s[ACC] << 1) | (s[ACC] >> 7); break;
      case 0x33: { const a = s[ACC]; s[ACC] = (a << 1) | (s[PSW] >> 7); this.carry(a & 0x80); break; }
      case 0xc4: s[ACC] = (s[ACC] << 4) | (s[ACC] >> 4); break;
      case 0xd4: this.decimalAdjust(); break;
      case 0xe4: s[ACC] = 0; break;
      case 0xf4: s[ACC] = ~s[ACC]; break;

      case 0x04: s[ACC]++; break;
      case 0x05: this.setDirect(b1, (this.getLatch(b1) + 1) & 0xff); break;
      case 0x06: case 0x07: this.setRam(ri, m[ri] + 1); break;
      case 0x08: case 0x09: case 0x0a: case 0x0b: case 0x0c: case 0x0d: case 0x0e: case 0x0f: this.setRam(rn, m[rn] + 1); break;
      case 0x14: s[ACC]--; break;
      case 0x15: this.setDirect(b1, (this.getLatch(b1) - 1) & 0xff); break;
      case 0x16: case 0x17: this.setRam(ri, m[ri] - 1); break;
      case 0x18: case 0x19: case 0x1a: case 0x1b: case 0x1c: case 0x1d: case 0x1e: case 0x1f: this.setRam(rn, m[rn] - 1); break;
      case 0xa3: if (++s[DPL] > 0xff) s[DPH]++; break;

      case 0x24: this.add(b1, 0); break;
      case 0x25: this.add(this.getDirect(b1), 0); break;
      case 0x26: case 0x27: this.add(m[ri], 0); break;
      case 0x28: case 0x29: case 0x2a: case 0x2b: case 0x2c: case 0x2d: case 0x2e: case 0x2f: this.add(m[rn], 0); break;
      case 0x34: this.add(b1, s[PSW] >> 7); break;
      case 0x35: this.add(this.getDirect(b1), s[PSW] >> 7); break;
      case 0x36: case 0x37: this.add(m[ri], s[PSW] >> 7); break;
      case 0x38: case 0x39: case 0x3a: case 0x3b: case 0x3c: case 0x3d: case 0x3e: case 0x3f: this.add(m[rn], s[PSW] >> 7); break;
      case 0x94: this.subb(b1); break;
      case 0x95: this.subb(this.getDirect(b1)); break;
      case 0x96: case 0x97: this.subb(m[ri]); break;
      case 0x98: case 0x99: case 0x9a: case 0x9b: case 0x9c: case 0x9d: case 0x9e: case 0x9f: this.subb(m[rn]); break;
      case 0xa4: {
        const v = s[ACC] * s[B];
        s[ACC] = v;
        s[B] = v >> 8;
        s[PSW] = (s[PSW] & 0x7b) | (v > 0xff ? 4 : 0);
        break;
      }
      case 0x84: {
        const a = s[ACC], b = s[B];
        s[PSW] = (s[PSW] & 0x7b) | (b ? 0 : 4); // A and B are undefined after dividing by 0, left alone here
        if (b) { s[ACC] = a / b; s[B] = a % b; }
        break;
      }

      case 0x42: this.setDirect(b1, this.getLatch(b1) | s[ACC]); break;
      case 0x43: this.setDirect(b1, this.getLatch(b1) | b2); break;
      case 0x44: s[ACC] |= b1; break;
      case 0x45: s[ACC] |= this.getDirect(b1); break;
      case 0x46: case 0x47: s[ACC] |= m[ri]; break;
      case 0x48: case 0x49: case 0x4a: case 0x4b: case 0x4c: case 0x4d: case 0x4e: case 0x4f: s[ACC] |= m[rn]; break;
      case 0x52: this.setDirect(b1, this.getLatch(b1) & s[ACC]); break;
      case 0x53: this.setDirect(b1, this.getLatch(b1) & b2); break;
      case 0x54: s[ACC] &= b1; break;
      case 0x55: s[ACC] &= this.getDirect(b1); break;
      case 0x56: case 0x57: s[ACC] &= m[ri]; break;
      case 0x58: case 0x59: case 0x5a: case 0x5b: case 0x5c: case 0x5d: case 0x5e: case 0x5f: s[ACC] &= m[rn]; break;
      case 0x62: this.setDirect(b1, this.getLatch(b1) ^ s[ACC]); break;
      case 0x63: this.setDirect(b1, this.getLatch(b1) ^ b2); break;
      case 0x64: s[ACC] ^= b1; break;
      case 0x65: s[ACC] ^= this.getDirect(b1); break;
      case 0x66: case 0x67: s[ACC] ^= m[ri]; break;
      case 0x68: case 0x69: case 0x6a: case 0x6b: case 0x6c: case 0x6d: case 0x6e: case 0x6f: s[ACC] ^= m[rn]; break;

      case 0x74: s[ACC] = b1; break;
      case 0x75: this.setDirect(b1, b2); break;
      case 0x76: case 0x77: this.setRam(ri, b1); break;
      case 0x78: case 0x79: case 0x7a: case 0x7b: case 0x7c: case 0x7d: case 0x7e: case 0x7f: this.setRam(rn, b1); break;
      case 0x85: this.setDirect(b2, this.getDirect(b1)); break;
      case 0x86: case 0x87: this.setDirect(b1, m[ri]); break;
      case 0x88: case 0x89: case 0x8a: case 0x8b: case 0x8c: case 0x8d: case 0x8e: case 0x8f: this.setDirect(b1, m[rn]); break;
      case 0xa6: case 0xa7: this.setRam(ri, this.getDirect(b1)); break;
      case 0xa8: case 0xa9: case 0xaa: case 0xab: case 0xac: case 0xad: case 0xae: case 0xaf: this.setRam(rn, this.getDirect(b1)); break;
      case 0xe5: s[ACC] = this.getDirect(b1); break;
      case 0xe6: case 0xe7: s[ACC] = m[ri]; break;
      case 0xe8: case 0xe9: case 0xea: case 0xeb: case 0xec: case 0xed: case 0xee: case 0xef: s[ACC] = m[rn]; break;
      case 0xf5: this.setDirect(b1, s[ACC]); break;
      case 0xf6: case 0xf7: this.setRam(ri, s[ACC]); break;
      case 0xf8: case 0xf9: case 0xfa: case 0xfb: case 0xfc: case 0xfd: case 0xfe: case 0xff: this.setRam(rn, s[ACC]); break;
      case 0x90: s[DPH] = b1; s[DPL] = b2; break;
      case 0x83: s[ACC] = code[(next + s[ACC]) & 0xffff]; break;
      case 0x93: s[ACC] = code[(((s[DPH] << 8) | s[DPL]) + s[ACC]) & 0xffff]; break;
      case 0xe0: s[ACC] = this.xram[(s[DPH] << 8) | s[DPL]]; break;
      case 0xe2: case 0xe3: s[ACC] = this.xram[(s[P2] << 8) | ri]; break;
      case 0xf0: this.setXram((s[DPH] << 8) | s[DPL], s[ACC]); break;
      case 0xf2: case 0xf3: this.setXram((s[P2] << 8) | ri, s[ACC]); break;
      case 0xc0: this.sfr[SP]++; this.setRam(s[SP], this.getDirect(b1)); break;
      case 0xd0: this.setDirect(b1, this.pop()); break;
      case 0xc5: { const v = this.getDirect(b1); this.setDirect(b1, s[ACC]); s[ACC] = v; break; }
      case 0xc6: case 0xc7: { const v = m[ri]; this.setRam(ri, s[ACC]); s[ACC] = v; break; }
      case 0xc8: case 0xc9: case 0xca: case 0xcb: case 0xcc: case 0xcd: case 0xce: case 0xcf: { const v = m[rn]; this.setRam(rn, s[ACC]); s[ACC] = v; break; }
      case 0xd6: case 0xd7: { const v = m[ri], a = s[ACC]; this.setRam(ri, (v & 0xf0) | (a & 15)); s[ACC] = (a & 0xf0) | (v & 15); break; }

      case 0x72: if (this.getBit(b1)) this.carry(1); break;
      case 0xa0: if (!this.getBit(b1)) this.carry(1); break;
      case 0x82: if (!this.getBit(b1)) this.carry(0); break;
      case 0xb0: if (this.getBit(b1)) this.carry(0); break;
      case 0x92: this.setBit(b1, s[PSW] >> 7); break;
      case 0xa2: this.carry(this.getBit(b1)); break;
      case 0xb2: this.setBit(b1, !this.getBit(b1, true)); break;
      case 0xc2: this.setBit(b1, 0); break;
      case 0xd2: this.setBit(b1, 1); break;
      case 0xb3: s[PSW] ^= 0x80; break;
      case 0xc3: this.carry(0); break;
      case 0xd3: this.carry(1); break;

      case 0x10: if (this.getBit(b1, true)) { this.setBit(b1, 0); this.jump(b2); } break;
      case 0x20: if (this.getBit(b1)) this.jump(b2); break;
      case 0x30: if (!this.getBit(b1)) this.jump(b2); break;
      case 0x40: if (s[PSW] & 0x80) this.jump(b1); break;
      case 0x50: if (!(s[PSW] & 0x80)) this.jump(b1); break;
      case 0x60: if (!s[ACC]) this.jump(b1); break;
      case 0x70: if (s[ACC]) this.jump(b1); break;
      case 0x80: this.jump(b1); break;
      case 0x73: this.pc = (((s[DPH] << 8) | s[DPL]) + s[ACC]) & 0xffff; break;
      case 0xb4: this.compare(s[ACC], b1, b2); break;
      case 0xb5: this.compare(s[ACC], this.getDirect(b1), b2); break;
      case 0xb6: case 0xb7: this.compare(m[ri], b1, b2); break;
      case 0xb8: case 0xb9: case 0xba: case 0xbb: case 0xbc: case 0xbd: case 0xbe: case 0xbf: this.compare(m[rn], b1, b2); break;
      case 0xd5: { const v = (this.getLatch(b1) - 1) & 0xff; this.setDirect(b1, v); if (v) this.jump(b2); break; }
      case 0xd8: case 0xd9: case 0xda: case 0xdb: case 0xdc: case 0xdd: case 0xde: case 0xdf: {
        const v = (m[rn] - 1) & 0xff;
        this.setRam(rn, v);
        if (v) this.jump(b1);
        break;
      }
    }
  }

  jump(rel) { this.pc = (this.pc + ((rel << 24) >> 24)) & 0xffff; }

  compare(a, b, rel) {
    this.carry(a < b);
    if (a !== b) this.jump(rel);
  }
}
