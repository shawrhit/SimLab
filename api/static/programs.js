// Lab programs. The first one for each chip explains the basics and is used by the walkthrough.
// `check` says what must be true when it stops; the tests run every program.

export const PROGRAMS = {
  8085: [
    {
      title: 'Start here', note: 'Every basic idea, explained',
      check: { mem: { 0x2050: 0x2a }, port: 6 }, look: '2050',
      code: `; START HERE: the main ideas, one by one.
; Text after a semicolon is a note
; for you. The chip never sees it.
        ORG  2000H       ; the program starts at address 2000H

; 1. Registers are small boxes inside
;    the chip. Most hold one byte.
        MVI  A, 5        ; put 5 in A
        MVI  B, 3        ; put 3 in B
        ADD  B           ; A = A + B, so A is now 8

; 2. Flags are on/off notes about
;    the last result.
        SUI  8           ; A = 8 - 8 = 0, so the zero flag Z turns on

; 3. Memory is a long row of boxes.
;    Each one has a number, its address.
        LXI  H, 2050H    ; HL holds the number of the box we want
        MVI  M, 2AH      ; put 2AH in it. M means "where HL points"

; 4. A loop does something again
;    until a flag says stop.
        MVI  C, 3        ; go round three times
AGAIN:  INR  A           ; add 1 to A
        DCR  C           ; one round less to go
        JNZ  AGAIN       ; C is not zero yet? Jump back to AGAIN

; 5. A subroutine is a piece of code
;    with a name. CALL runs it.
        LXI  SP, 27FFH   ; the stack remembers where to come back to
        CALL DOUBLE      ; run DOUBLE, then carry on with the next line

; 6. Ports connect the chip to things
;    outside, like LEDs.
        OUT  01H         ; send A to the LEDs. 6 is 00000110
        HLT              ; stop

DOUBLE: ADD  A           ; A = A + A
        RET              ; go back to the line after CALL`,
    },
    {
      title: 'Add five numbers', note: 'Loops and pointers',
      check: { mem: { 0x2060: 0x47 } }, look: '2050',
      code: `; Add five numbers and store the sum at 2060H
        ORG  2000H
        LXI  H, LIST     ; HL points at the first number
        MVI  C, 5        ; five numbers to add
        XRA  A           ; start with a sum of 0
NEXT:   ADD  M           ; add the number HL points at
        INX  H           ; move to the next number
        DCR  C           ; one less to go
        JNZ  NEXT        ; repeat until C is 0
        STA  2060H       ; store the sum
        HLT

        ORG  2050H
LIST:   DB   12H, 08H, 1FH, 04H, 0AH`,
    },
    {
      title: 'Largest in a list', note: 'Comparing with CMP',
      check: { mem: { 0x2060: 0x9c } }, look: '2050',
      code: `; Find the largest of six numbers
        ORG  2000H
        LXI  H, LIST
        MVI  C, 6
        XRA  A           ; largest so far
NEXT:   CMP  M           ; compare A with the number
        JNC  SKIP        ; no borrow: A is already as large
        MOV  A, M        ; found a larger one
SKIP:   INX  H
        DCR  C
        JNZ  NEXT
        STA  2060H
        HLT

        ORG  2050H
LIST:   DB   34H, 9CH, 12H, 7FH, 05H, 60H`,
    },
    {
      title: 'Multiply by adding', note: '16-bit results with DAD',
      check: { mem: { 0x2052: 0xe8, 0x2053: 0x03 } }, look: '2050',
      code: `; Multiply two bytes. The 8085 has no multiply instruction,
; so add the first number again and again.
        ORG  2000H
        LDA  2050H
        MOV  E, A
        MVI  D, 0        ; DE = first number
        LDA  2051H
        MOV  C, A        ; C = how many times to add it
        LXI  H, 0        ; HL = result
        ORA  A
        JZ   DONE        ; times zero is zero
AGAIN:  DAD  D
        DCR  C
        JNZ  AGAIN
DONE:   SHLD 2052H       ; low byte first, then high byte
        HLT

        ORG  2050H
        DB   125, 8      ; 125 x 8 = 1000 = 03E8H`,
    },
    {
      title: 'Sort a list', note: 'Bubble sort, nested loops',
      check: { mem: { 0x2050: 0x05, 0x2051: 0x12, 0x2052: 0x34, 0x2053: 0x60, 0x2054: 0x9c } }, look: '2050',
      code: `; Sort five numbers, smallest first
        ORG  2000H
        MVI  D, 4        ; passes
PASS:   LXI  H, LIST
        MVI  C, 4        ; pairs in each pass
PAIR:   MOV  A, M
        INX  H
        CMP  M
        JC   SKIP        ; already in order
        JZ   SKIP
        MOV  B, M        ; swap the pair
        MOV  M, A
        DCX  H
        MOV  M, B
        INX  H
SKIP:   DCR  C
        JNZ  PAIR
        DCR  D
        JNZ  PASS
        HLT

        ORG  2050H
LIST:   DB   34H, 9CH, 12H, 05H, 60H`,
    },
    {
      title: 'Count in decimal', note: 'BCD, DAA and a subroutine', tab: 'board', endless: true,
      code: `; Count 00 to 99 in decimal on the LEDs at port 01H
        ORG  2000H
        LXI  SP, 27FFH
        XRA  A
COUNT:  OUT  01H
        CALL DELAY
        ADI  1
        DAA              ; keep it decimal: 09 becomes 10
        JMP  COUNT

DELAY:  PUSH PSW         ; keep A and the flags safe
        LXI  B, 8000H
WAIT:   DCX  B
        MOV  A, B
        ORA  C           ; DCX sets no flags, so test BC by hand
        JNZ  WAIT
        POP  PSW
        RET`,
    },
    {
      title: 'Switches to LEDs', note: 'IN and OUT', tab: 'board', endless: true,
      code: `; Copy the switches at port 00H to the LEDs at port 01H.
; Run it, then flip the switches in the Board tab.
        ORG  2000H
LOOP:   IN   00H
        OUT  01H
        JMP  LOOP`,
    },
    {
      title: 'Count button presses', note: 'The RST 7.5 interrupt', tab: 'interrupts', endless: true,
      code: `; Each RST 7.5 press adds one to B and shows it on the LEDs.
; Run it, then press RST 7.5 in the Interrupts tab.
        ORG  003CH       ; RST 7.5 always lands here
        JMP  PRESSED

        ORG  2000H
        LXI  SP, 27FFH
        MVI  B, 0
        MVI  A, 0BH      ; unmask RST 7.5 only
        SIM
        EI
IDLE:   HLT              ; sleep until an interrupt
        JMP  IDLE

PRESSED: INR B
        MOV  A, B
        OUT  01H
        EI
        RET`,
    },
  ],
  8051: [
    {
      title: 'Start here', note: 'Every basic idea, explained',
      check: { iram: { 0x30: 0x2a }, port: 6 }, look: '30', space: 'iram',
      code: `; START HERE: the main ideas, one by one.
; Text after a semicolon is a note
; for you. The chip never sees it.
        ORG  0000H       ; the 8051 always starts at address 0

; 1. Registers are small boxes inside
;    the chip. Most hold one byte.
        MOV  A, #5       ; put 5 in A. The # means "this number"
        MOV  R1, #3      ; put 3 in R1
        ADD  A, R1       ; A = A + R1, so A is now 8

; 2. Flags are on/off notes about
;    the last result.
        ADD  A, #0F8H    ; too big for one byte: A is 0 and carry CY is on

; 3. Memory is a long row of boxes.
;    Each one has a number, its address.
        MOV  R0, #30H    ; R0 holds the number of the box we want
        MOV  @R0, #2AH   ; put 2AH in it. @R0 means "where R0 points"

; 4. A loop does something again
;    until a counter runs out.
        MOV  R2, #3      ; go round three times
AGAIN:  INC  A           ; add 1 to A
        DJNZ R2, AGAIN   ; take 1 from R2. Not zero yet? Back to AGAIN

; 5. A subroutine is a piece of code
;    with a name. ACALL runs it.
        ACALL DOUBLE     ; run DOUBLE, then carry on with the next line

; 6. Ports connect the chip to things
;    outside, like LEDs.
        MOV  P1, A       ; send A to the LEDs. 6 is 00000110
DONE:   SJMP DONE        ; the 8051 has no stop, so stay on this line

DOUBLE: ADD  A, ACC      ; A = A + A
        RET              ; go back to the line after ACALL`,
    },
    {
      title: 'Add five numbers', note: 'Loops and pointers',
      check: { iram: { 0x40: 0x47 } }, look: '0040', space: 'iram',
      code: `; Add five numbers and store the sum at 40H in internal RAM
        ORG  0000H
        MOV  DPTR, #LIST ; DPTR points at the first number
        MOV  R2, #5      ; five numbers to add
        MOV  R3, #0      ; start with a sum of 0
NEXT:   CLR  A
        MOVC A, @A+DPTR  ; read a number from program memory
        ADD  A, R3       ; add the sum so far
        MOV  R3, A       ; keep the new sum
        INC  DPTR        ; move to the next number
        DJNZ R2, NEXT    ; repeat until R2 is 0
        MOV  40H, R3     ; store the sum
DONE:   SJMP DONE        ; stay here, the program is finished

        ORG  0050H
LIST:   DB   12H, 08H, 1FH, 04H, 0AH`,
    },
    {
      title: 'Largest in a list', note: 'Comparing with CJNE',
      check: { iram: { 0x40: 0x9c } }, look: '0030', space: 'iram',
      code: `; Find the largest of four numbers in internal RAM
        ORG  0000H
        MOV  30H, #34H
        MOV  31H, #9CH
        MOV  32H, #12H
        MOV  33H, #7FH
        MOV  R0, #30H    ; R0 points at the list
        MOV  R2, #4
        MOV  40H, #0     ; largest so far
NEXT:   MOV  A, @R0
        CJNE A, 40H, DIFF
        SJMP SKIP        ; equal
DIFF:   JC   SKIP        ; carry set: A is smaller
        MOV  40H, A      ; found a larger one
SKIP:   INC  R0
        DJNZ R2, NEXT
DONE:   SJMP DONE`,
    },
    {
      title: 'Multiply and divide', note: 'MUL, DIV and the B register',
      check: { iram: { 0x30: 0xe8, 0x31: 0x03, 0x32: 15, 0x33: 5 } }, look: '0030', space: 'iram',
      code: `; 125 x 8, then 125 / 8
        ORG  0000H
        MOV  A, #125
        MOV  B, #8
        MUL  AB          ; B:A = 1000 = 03E8H
        MOV  30H, A      ; low byte
        MOV  31H, B      ; high byte
        MOV  A, #125
        MOV  B, #8
        DIV  AB          ; A = 15, B = remainder 5
        MOV  32H, A
        MOV  33H, B
DONE:   SJMP DONE`,
    },
    {
      title: 'Running light', note: 'Ports, RL and delays', tab: 'board', endless: true,
      code: `; Move one lit LED along port 1
        ORG  0000H
        MOV  A, #01H
LOOP:   MOV  P1, A
        ACALL DELAY
        RL   A
        SJMP LOOP

DELAY:  MOV  R7, #200    ; about 0.1 s at 11.0592 MHz
OUTER:  MOV  R6, #230
INNER:  DJNZ R6, INNER
        DJNZ R7, OUTER
        RET`,
    },
    {
      title: 'Seven-segment counter', note: 'Lookup tables with MOVC', tab: 'board', endless: true,
      code: `; Count 0 to 9 on the digit at port 2
        ORG  0000H
        MOV  DPTR, #DIGITS
START:  MOV  R1, #0
SHOW:   MOV  A, R1
        MOVC A, @A+DPTR  ; look up the segments for this digit
        MOV  P2, A
        ACALL DELAY
        INC  R1
        CJNE R1, #10, SHOW
        SJMP START

DELAY:  MOV  R5, #4
D1:     MOV  R7, #200
D2:     MOV  R6, #230
D3:     DJNZ R6, D3
        DJNZ R7, D2
        DJNZ R5, D1
        RET

DIGITS: DB   3FH, 06H, 5BH, 4FH, 66H, 6DH, 7DH, 07H, 7FH, 6FH`,
    },
    {
      title: 'Blink with a timer', note: 'Timer 0 interrupt', tab: 'board', endless: true,
      code: `; Timer 0 interrupts every 50 ms. Ten of those flip the LEDs.
        ORG  0000H
        LJMP MAIN

        ORG  000BH       ; timer 0 interrupt lands here
        LJMP TICK

MAIN:   MOV  TMOD, #01H  ; timer 0 in 16-bit mode
        MOV  TH0, #4CH
        MOV  TL0, #00H
        MOV  R4, #10
        SETB ET0         ; allow the timer 0 interrupt
        SETB EA          ; allow interrupts at all
        SETB TR0         ; start the timer
WAIT:   SJMP WAIT        ; everything else happens in TICK

TICK:   MOV  TH0, #4CH   ; load the timer for another 50 ms
        MOV  TL0, #00H
        DJNZ R4, LEAVE
        MOV  R4, #10
        XRL  P1, #0FFH   ; flip all eight LEDs
LEAVE:  RETI`,
    },
    {
      title: 'Say hello', note: 'The serial port', tab: 'board',
      check: { serial: 'Hello from 8051' },
      code: `; Send text over the serial port at 9600 baud
        ORG  0000H
        MOV  TMOD, #20H  ; timer 1 sets the speed
        MOV  TH1, #0FDH  ; 9600 baud at 11.0592 MHz
        MOV  SCON, #50H
        SETB TR1
        MOV  DPTR, #TEXT
NEXT:   CLR  A
        MOVC A, @A+DPTR
        JZ   DONE        ; a zero marks the end
        MOV  SBUF, A
SENDING: JNB TI, SENDING ; wait until the byte has gone out
        CLR  TI
        INC  DPTR
        SJMP NEXT
DONE:   SJMP DONE

TEXT:   DB   "Hello from 8051", 0`,
    },
  ],
};
