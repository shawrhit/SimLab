// Runs a chip for the page: loading, stepping, stepping back, breakpoints and
// noticing when a program has finished. Knows nothing about the DOM.

const MAX_CHECKPOINTS = 4000;
const MAX_RECORDS = 400000;
const JUMP = /^(SJMP|LJMP|AJMP|JMP)\b/;

export class Machine {
  constructor(Cpu) {
    this.Cpu = Cpu;
    this.breakpoints = new Set();
    this.edits = new Map(); // "space:addr" -> value typed in by the user, kept across resets
    this.program = null;
    this.reset();
  }

  load(program) {
    this.program = program;
    this.reset();
  }

  reset() {
    const old = this.cpu;
    this.cpu = new this.Cpu({});
    if (old?.inputs) this.cpu.inputs.set(old.inputs); // switches stay where the user left them
    if (old?.pins) this.cpu.pins.set(old.pins);
    this.known = new Uint8Array(0x10000);
    this.lineAt = new Map();
    this.addrOf = new Map();
    this.serial = '';
    this.history = [];
    this.records = 0;
    this.cpu.onSerial = (b) => { if (!this.replaying) this.serial = (this.serial + String.fromCharCode(b)).slice(-4000); };
    if (this.program) {
      this.cpu.load(this.program);
      this.known.set(this.program.used);
      for (const l of this.program.lines) {
        this.lineAt.set(l.addr, l.line);
        if (!this.addrOf.has(l.line)) this.addrOf.set(l.line, l.addr);
      }
    }
    for (const [key, value] of this.edits) {
      const [space, addr] = key.split(':');
      this.cpu.write(space, +addr, value);
      if (space === this.codeSpace) this.known[+addr] = 1;
    }
    this.mark();
  }

  get codeSpace() { return this.cpu.spaces[0].id; }
  get line() { return this.lineAt.get(this.cpu.pc); }
  get canStepBack() { return this.history.length > 0; }

  // Remember the registers, so the page can show what changed since.
  mark() {
    this.before = new Map([...this.cpu.registers(), ...this.cpu.flags()].map((r) => [r.name, r.value]));
    this.written = [];
    this.lastWrites = [];
  }

  open(kind) {
    const cp = { kind, snap: this.cpu.snapshot(), record: [], steps: 0, serial: this.serial };
    this.history.push(cp);
    this.cpu.record = cp.record;
    return cp;
  }

  close(cp) {
    this.cpu.record = null;
    if (!cp.steps && cp.kind === 'run') { this.history.pop(); return; }
    this.records += cp.record.length;
    while (this.history.length > 1 && (this.history.length > MAX_CHECKPOINTS || this.records > MAX_RECORDS)) {
      this.records -= this.history.shift().record.length;
    }
  }

  step() {
    const stop = this.blocked();
    if (stop) return stop;
    this.mark();
    const cp = this.open('run');
    const { pc } = this.cpu;
    const { event } = this.cpu.step();
    cp.steps = 1;
    this.lastWrites = cp.record.slice(0, 4);
    this.written = cp.record.map((r) => [r[0], r[1]]);
    this.close(cp);
    return this.outcome(event, pc) ?? { reason: 'step' };
  }

  // Something that means the next instruction shouldn't run at all.
  blocked() {
    const { cpu } = this;
    if (cpu.halted) return this.canWake() ? null : { reason: 'finished' };
    if (!this.known[cpu.pc]) return { reason: 'outside', pc: cpu.pc };
    return null;
  }

  // The first instruction byte the program has changed, usually by a stack that grew too far.
  overwritten() {
    for (const l of this.program?.lines ?? []) {
      if (l.data) continue;
      for (let i = 0; i < l.bytes.length; i++) if (!this.edits.has(`${this.codeSpace}:${l.addr + i}`) && this.cpu.read(this.codeSpace, l.addr + i) !== l.bytes[i]) return l;
    }
    return null;
  }

  canWake() { return !!this.cpu.interruptState().canWake; }

  outcome(event, pc) {
    if (event?.error) return { reason: 'error', message: event.error };
    if (this.parked(pc)) return { reason: 'parked', line: this.lineAt.get(pc) };
    if (event === 'halt' && !this.canWake()) return { reason: 'finished' };
    return null;
  }

  // Jumping to itself forever, which is how most 8051 programs end.
  parked(pc) {
    return this.cpu.pc === pc && !this.canWake() && !this.cpu.sending?.() && JUMP.test(this.cpu.disassemble(pc).text);
  }

  stepOverTarget() {
    const { cpu } = this;
    if (cpu.halted || !cpu.isCall(cpu.pc)) return null;
    return { pc: (cpu.pc + cpu.instructionLength(cpu.pc)) & 0xffff, sp: this.sp() };
  }

  sp() { return this.cpu.registers().find((r) => r.name === 'SP').value; }

  // Runs until a limit is hit. Returns null when there is more to do.
  run({ steps = Infinity, cycles = Infinity, ms = 12, until = null, first = false }) {
    const { cpu } = this;
    const cp = this.open('run');
    const end = performance.now() + ms;
    const cycleEnd = cpu.cycles + cycles;
    let n = 0;
    let stop = null;
    while (n < steps && cpu.cycles < cycleEnd) {
      const { pc } = cpu;
      if ((stop = this.blocked())) break;
      if (!(first && n === 0) && this.breakpoints.size && !cpu.halted && this.breakpoints.has(this.lineAt.get(pc))) {
        stop = { reason: 'breakpoint', line: this.lineAt.get(pc) };
        break;
      }
      const { event } = cpu.step();
      n++;
      if ((event || cpu.pc === pc) && (stop = this.outcome(event, pc))) break;
      if (until && cpu.pc === until.pc && this.sp() === until.sp) { stop = { reason: 'step' }; break; }
      if ((n & 1023) === 0 && (performance.now() > end || cp.record.length > MAX_RECORDS / 4)) break;
    }
    cp.steps = n;
    this.close(cp);
    return stop;
  }

  // Go back one instruction: return to the last checkpoint and replay all but the last step.
  stepBack() {
    const cp = this.history.pop();
    if (!cp) return false;
    this.records -= cp.record.length;
    this.rewind(cp);
    if (cp.steps > 1) {
      this.replaying = true;
      const again = this.open('run');
      for (let i = 0; i < cp.steps - 1; i++) this.cpu.step();
      again.steps = cp.steps - 1;
      this.close(again);
      this.replaying = false;
    }
    this.mark();
    return true;
  }

  rewind(cp) {
    this.cpu.record = null;
    for (let i = cp.record.length - 1; i >= 0; i--) this.cpu.write(...cp.record[i]);
    this.cpu.restore(cp.snap);
    this.serial = cp.serial;
  }

  // Any change made by the user while the program is loaded. Step back undoes it too.
  change(fn) {
    const cp = this.open('edit');
    fn(this.cpu);
    this.close(cp);
  }

  poke(space, addr, value) {
    const cp = this.open('edit');
    cp.record.push([space, addr, this.cpu.read(space, addr)]);
    this.cpu.write(space, addr, value);
    this.edits.set(`${space}:${addr}`, value);
    if (space === this.codeSpace) this.known[addr] = 1;
    this.close(cp);
  }
}
