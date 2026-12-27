# SimLab

An 8085 and 8051 trainer kit that lives in your browser. Write assembly, step through it, and see every register, flag and memory cell change. You can also step backwards, which no real kit will let you do.

**[simlab.shaws.systems](https://simlab.shaws.systems/)**

![SimLab paused in a program that adds five numbers](_static/interface.png)

Made for the night before a lab exam, when the kit is locked in a room somewhere and the program still doesn't work.

## What it does

- **Goes both ways.** Step, step back, step over a CALL, or run to a breakpoint.
- **Acts like the chip.** Real machine code, real flags, real timing. Interrupts work, and so do the 8051's timers and serial port.
- **Tells you what's wrong.** `SJMP is an 8051 instruction. The 8085 doesn't have it; use JMP`
- **Has things to blink.** LEDs, switches and a seven-segment digit on the ports.
- **Gets you started.** A sample program that explains itself, a three-minute walkthrough, and fourteen lab programs.
- **Works on a phone.** Code, registers and the step buttons fit on one screen.
- **Shares by link.** The program is inside the link, so there's no account and nothing is stored.

There's an AI helper too, for when you're really stuck. It gets things wrong sometimes. The simulator is the one to believe.

## Run it

```bash
pip install -r requirements.txt
python wsgi.py          # http://localhost:8080
```

The AI helper needs a free [Groq](https://console.groq.com) key in `GROQ_API_KEY`. Everything else works without one.

## Where things are

```
api/static/sim/     the assembler, both chips and the debugger
api/static/         the page, lab programs and walkthrough
api/index.py        a small Flask server for the page and the AI helper
```

No framework and no build step. The chips are plain JavaScript and never touch the page, so you can use them on their own.

Found a flag that's wrong? [Open an issue](https://github.com/shawrhit/SimLab/issues) with the program and what the real chip does.

## Thanks

It started as a fork of [devanshshukla99/8051-Simulator](https://github.com/devanshshukla99/8051-Simulator). The engine and page have been rewritten since, but that's where it began. MIT licensed.

<img src="https://raw.githubusercontent.com/shawrhit/shawrhit/main/koi/koi.gif" width="100%" alt="A pixel-art koi, redrawn every night from my GitHub activity">

*That's my [git-koi](https://github.com/yalongwastaken/git-koi). It grows when I commit.*
