// One walkthrough for each chip, using the "Start here" program, plus short tips.
// A step with `done` moves on by itself when the student has done it. [F10] shows as a key.
// `phone` replaces the text on small screens, where the layout and the keys are different.

const reg = (c, name) => c.machine.cpu.registers().find((r) => r.name === name).value;
const ran = (c) => c.machine.cpu.instructions;

const steps = ({ flagText, pointer, space, box, counter, call, port }) => [
  {
    title: 'Welcome. This takes about three minutes',
    text: 'The program on the left explains itself. Every line has a note after the semicolon. Read part 1, then press Next.',
    phone: 'The program above explains itself. Every line has a note after the semicolon, and the note for the marked line is shown in full below the code. Read part 1, then press Next.',
    enter: (ui) => ui.openView('program'),
    point: ['#editor'],
  },
  {
    title: 'Registers: press Step three times',
    text: 'Step, or [F10], runs one line. The line under the program says what it just did, and a value that changed turns red. After three steps, A is 08.',
    phone: 'Step runs one line. The text under the program says what it just did, and a value that changed turns red. After three steps, A is 08.',
    point: ['#step', '#registers', '#mini'],
    done: (c) => ran(c) >= 3,
  },
  {
    title: 'Flags: press Step once more',
    text: flagText,
    point: ['#step', '#flags'],
    done: (c) => ran(c) >= 4,
  },
  {
    title: 'Missed it? Press Back',
    text: 'Back, or [F7], undoes the last line, as often as you like. A real kit can\'t do this.',
    phone: 'Back undoes the last line, as often as you like. A real kit can\'t do this.',
    point: ['#back'],
    done: (c) => ran(c) < 4,
  },
  {
    title: `Memory: step until 2A is stored`,
    text: `Part 3 puts 2A in memory box ${box}. ${pointer} says which box. Keep pressing Step and watch box ${box} in the Memory tab.`,
    phone: `Part 3 puts 2A in memory box ${box}. ${pointer} says which box. Keep pressing Step until the text says memory ${box} changed.`,
    enter: (ui) => { ui.openTab('memory'); ui.goToMemory(box, space); },
    point: ['#step', '#memory'],
    done: (c) => c.machine.cpu.read(space, parseInt(box, 16)) === 0x2a,
  },
  {
    title: 'Loops: tell it where to stop',
    text: `Part 4 goes round three times. To skip ahead, click the line number next to ${call}. The red dot is a breakpoint: the program stops there.`,
    phone: `Part 4 goes round three times. To skip ahead, tap the line number next to ${call}. The red dot is a breakpoint: the program stops there.`,
    enter: (ui) => ui.showLine(call),
    done: (c) => c.program.lines.some((l) => c.machine.breakpoints.has(l.line) && c.code.split('\n')[l.line - 1].includes(call)),
  },
  {
    title: 'Press Run',
    text: `It goes round the loop and stops at your red dot. A is now 03, because the loop added 1 three times. ${counter} counted down to 00.`,
    point: ['#run'],
    done: (c) => !c.running && c.machine.breakpoints.has(c.machine.line),
  },
  {
    title: 'Subroutines: press Over',
    text: 'DOUBLE is a small piece of code further down. Step would walk into it. Over runs all of it and comes back, with A doubled to 06.',
    point: ['#over'],
    done: (c) => !c.running && reg(c, 'A') === 6,
  },
  {
    title: 'Ports: press Run to finish',
    text: `The last part sends A to the LEDs. 6 in binary is 00000110, so watch LEDs 2 and 1.`,
    point: ['#run', '.bits'],
    enter: (ui) => { ui.openTab('board'); ui.openView('tools'); },
    done: (c) => !c.running && port(c) === 6,
  },
  {
    title: 'That was every basic idea',
    text: 'LEDs 2 and 1 are on. Now change something: make the 5 in part 1 a 7 and run it again. Not sure what a name means? Click it, like A or CY. More programs are under Lab programs.',
    phone: 'LEDs 2 and 1 are on. Now change something: make the 5 in part 1 a 7 and run it again. Not sure what a name means? Tap it in the Chip view. More programs are under Programs.',
  },
];

export const WALKTHROUGH = {
  8085: steps({
    flagText: 'Part 2 takes 8 away from 8. The result is 0, so the zero flag Z turns on. Programs use flags to make decisions.',
    pointer: 'HL', space: 'mem', box: '2050', counter: 'C', call: 'CALL DOUBLE', port: (c) => c.machine.cpu.outputs[1],
  }),
  8051: steps({
    flagText: 'Part 2 makes a result that is too big for one byte. A goes back to 00 and the carry flag CY turns on. Programs use flags to make decisions.',
    pointer: 'R0', space: 'iram', box: '30', counter: 'R2', call: 'ACALL DOUBLE', port: (c) => c.machine.cpu.latch(1),
  }),
};

// What each register and flag is for
const PC = 'The program counter. It holds the address of the next instruction.';
const CY = 'Turns on when an addition is too big for one byte, or when a subtraction has to borrow.';
export const ABOUT = {
  8085: {
    A: 'The accumulator, the main register. Almost all arithmetic and logic happens here, and the result stays here.',
    B: 'A general register. Together with C it makes the 16-bit pair BC.',
    C: 'A general register, often used to count loops. Together with B it makes the pair BC.',
    D: 'A general register. Together with E it makes the 16-bit pair DE.',
    E: 'A general register. Together with D it makes the pair DE.',
    H: 'The high half of HL. HL usually holds a memory address.',
    L: 'The low half of HL. HL usually holds a memory address.',
    M: 'Not a real register. M is the memory byte that HL points at, so it changes when HL changes.',
    SP: 'The stack pointer. It holds the address of the last value put on the stack by PUSH or CALL.',
    PC,
    S: 'Copies bit 7 of the result. If you treat the number as signed, on means negative.',
    Z: 'Turns on when the result is exactly 0. JZ and JNZ look at it.',
    AC: 'Turns on when there is a carry from the lower four bits to the upper four. DAA uses it for decimal numbers.',
    P: 'Turns on when the result has an even number of ones.',
    CY,
  },
  8051: {
    A: 'The accumulator, the main register. Almost all arithmetic happens here, and the result stays here.',
    B: 'Used by MUL and DIV together with A. The rest of the time it is spare.',
    ...Object.fromEntries([2, 3, 4, 5, 6, 7].map((n) => [`R${n}`, 'A general register. It is really a byte of internal RAM, and RS1 and RS0 choose which bank it is in.'])),
    R0: 'A general register that can also point at memory. @R0 means the internal RAM byte whose address is in R0.',
    R1: 'A general register that can also point at memory. @R1 means the internal RAM byte whose address is in R1.',
    DPTR: 'The data pointer. It holds a 16-bit address for reading program memory or external memory.',
    SP: 'The stack pointer. It holds the address of the last byte put on the stack. It starts at 07.',
    PC,
    PSW: 'The program status word: all the flags below packed into one byte.',
    CY,
    AC: 'Turns on when there is a carry from the lower four bits to the upper four. DA A uses it for decimal numbers.',
    F0: 'A spare flag. The chip never changes it, so your program can use it for anything.',
    RS1: 'Chooses the register bank together with RS0. There are four banks of R0 to R7.',
    RS0: 'Chooses the register bank together with RS1. There are four banks of R0 to R7.',
    OV: 'Turns on when a signed result doesn\'t fit in one byte. Also set by MUL when the result is over FFH.',
    P: 'Follows A all the time. It is on when A holds an odd number of ones.',
  },
};

const shared = [
  'Write H after hex numbers. 10 is ten, 10H is sixteen. A hex number that starts with a letter needs a 0 in front, like 0FFH.',
  'Click a line number to stop the program there. Run then goes straight to the part you care about.',
  'Click the name of any register or flag to see what it is for.',
  'Hold Step or Back to keep going without clicking again and again.',
  'You can type over any register, flag or memory cell to try a what-if. Back undoes that too.',
  'Runs too fast to follow? Set the speed to 2 steps a second and watch.',
  'Step goes into a subroutine. Over, or [F9], runs the whole subroutine and stops after it.',
  'Your program is saved in this browser as you type. Use File to keep a copy, or Share to send it to someone.',
  'Every line can start with a label. Use names that say what happens there, like NEXT or DONE.',
];

export const TIPS = {
  8085: [
    ...shared,
    'MOV A, M reads memory at the address in HL. That cell has a thin outline in the Memory tab.',
    'INX and DCX change no flags. To check if BC reached zero, use MOV A, B and then ORA C.',
    'DCR and INR leave the carry flag alone, so you can use them inside a multi-byte addition.',
    'CMP subtracts without keeping the result. Carry set means A was smaller, and zero set means they were equal.',
    'Load SP with LXI SP before you use CALL or PUSH on a real kit. Its value after power-on is not defined.',
    'LXI H, 2050H is stored as 21 50 20. The 8085 always puts the low byte first.',
  ],
  8051: [
    ...shared,
    'The # matters. MOV A, #30H loads the number 30H, but MOV A, 30H loads what is stored at address 30H.',
    'R0 to R7 are really RAM at 00 to 07. RS1 and RS0 switch them to another bank of eight.',
    'An 8051 has no halt instruction. End your program with a line that jumps to itself, like DONE: SJMP DONE.',
    'The stack starts at 08H, which is also register bank 1. Move SP to 2FH or higher if you use both.',
    'Port pins read as 1 until something pulls them low. Write 1 to a pin before you use it as an input.',
    'The parity flag follows A all the time. It is 1 when A holds an odd number of ones.',
  ],
};
