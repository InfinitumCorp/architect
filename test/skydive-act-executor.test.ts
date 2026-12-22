import { describe, it, expect } from 'vitest';
import { parseLine, type Command } from '../src/skydive/commands.js';
import { Mapping } from '../src/skydive/mapping.js';
import { SessionClock } from '../src/skydive/clock.js';
import { KillSwitch } from '../src/skydive/killswitch.js';
import {
  HeldState, planEvents, releaseAll, describeEvent, SCROLL_PX_PER_LINE, TYPE_CHUNK,
} from '../src/skydive/act/events.js';
import {
  Executor, RecordingBackend, typeRefusal, INPUT_VERBS, type OSEvent, type InputBackend,
} from '../src/skydive/act/executor.js';

function cmd(line: string): Command {
  const p = parseLine(line, { width: 1000, height: 500 });
  if (!p || !('verb' in p)) throw new Error(`parse failed: ${line}`);
  return p;
}

const frame = {
  width: 1000, height: 500,
  display: { displayId: 0, x: 100, y: 50, widthPt: 2000, heightPt: 1000, scale: 2 },
};
const mapping = Mapping.forFrame(frame);

describe('act/events: planEvents', () => {
  it('maps a move to global points, clamped to the screenshot', () => {
    const evs = planEvents(cmd('move 500 250'), mapping, new HeldState());
    expect(evs).toHaveLength(1);
    expect(evs[0].kind).toBe('mouse_move');
    expect(evs[0].x).toBe(1101);
    expect(evs[0].y).toBe(551);
    const clamped = planEvents(cmd('move 0 0'), mapping, new HeldState());
    expect(clamped[0].x).toBe(101);
    expect(clamped[0].y).toBe(51);
  });

  it('requires a frame mapping for pointer commands', () => {
    expect(() => planEvents(cmd('click 10 10'), null, new HeldState())).toThrow(/frame mapping/);
    // non-pointer commands work without one
    expect(planEvents(cmd('wait 50'), null, new HeldState())).toEqual([{ kind: 'sleep', ms: 50 }]);
  });

  it('expands click with count and button into move + down/up pairs', () => {
    const evs = planEvents(cmd('click 500 250 x3 right'), mapping, new HeldState());
    expect(evs.map((e) => e.kind)).toEqual([
      'mouse_move', 'mouse_down', 'mouse_up', 'mouse_down', 'mouse_up', 'mouse_down', 'mouse_up',
    ]);
    expect(evs.slice(1).every((e) => e.button === 'right')).toBe(true);
    expect(evs.filter((e) => e.kind === 'mouse_down').map((e) => e.clickState)).toEqual([1, 2, 3]);
    const dbl = planEvents(cmd('double 100 100'), mapping, new HeldState());
    expect(dbl.filter((e) => e.kind === 'mouse_down')).toHaveLength(2);
  });

  it('plans drag with interpolated steps and sleeps', () => {
    const evs = planEvents(cmd('drag 100 100 500 300'), mapping, new HeldState());
    expect(evs[0].kind).toBe('mouse_move');
    expect(evs[1].kind).toBe('mouse_down');
    expect(evs[2]).toEqual({ kind: 'sleep', ms: 50 });
    expect(evs.filter((e) => e.kind === 'mouse_drag')).toHaveLength(8);
    expect(evs[evs.length - 1].kind).toBe('mouse_up');
    const lastDrag = evs.filter((e) => e.kind === 'mouse_drag').pop()!;
    expect(lastDrag.x).toBeCloseTo(1101, 1);
    expect(lastDrag.y).toBeCloseTo(651, 1);
  });

  it('converts scroll pixel deltas into signed line units with a minimum of one line', () => {
    const evs = planEvents(cmd(`scroll 500 250 0 ${SCROLL_PX_PER_LINE * 3}`), mapping, new HeldState());
    expect(evs[1]).toMatchObject({ kind: 'scroll', dy: -3, dx: 0 });
    const tiny = planEvents(cmd('scroll 500 250 5 -5'), mapping, new HeldState());
    expect(tiny[1]).toMatchObject({ dx: -1, dy: 1 });
  });

  it('chunks type text into TYPE_CHUNK unicode events', () => {
    const text = 'a'.repeat(45);
    const evs = planEvents(cmd(`type "${text}"`), mapping, new HeldState());
    expect(evs.map((e) => e.text!.length)).toEqual([20, 20, 5]);
    expect(evs.every((e) => e.kind === 'unicode')).toBe(true);
    expect(TYPE_CHUNK).toBe(20);
  });

  it('plans press combos with modifier flags accumulating and clearing', () => {
    const evs = planEvents(cmd('press cmd+shift+t'), mapping, new HeldState());
    expect(evs.map((e) => `${e.kind}:${e.key}`)).toEqual([
      'key_down:cmd', 'key_down:shift', 'key_down:t', 'key_up:t', 'key_up:shift', 'key_up:cmd',
    ]);
    expect(evs[0].flags).toBe(0x00100000);
    expect(evs[1].flags).toBe(0x00120000);
    expect(evs[2].flags).toBe(0x00120000);
    expect(evs[5].flags).toBe(0);
  });

  it('holds and releases keys and the mouse, and releaseAll clears everything', () => {
    const held = new HeldState();
    expect(planEvents(cmd('hold shift'), mapping, held)).toHaveLength(1);
    expect(held.keys).toEqual(['shift']);
    expect(planEvents(cmd('hold shift'), mapping, held)).toEqual([]);
    const down = planEvents(cmd('hold mouse right'), mapping, held);
    expect(down[0]).toMatchObject({ kind: 'mouse_down', button: 'right' });
    expect(held.button).toBe('right');
    expect(held.describe()).toBe('shift, mouse:right');
    const up = planEvents(cmd('release mouse'), mapping, held);
    expect(up[0]).toMatchObject({ kind: 'mouse_up', button: 'right' });
    const all = planEvents(cmd('release all'), mapping, held);
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ kind: 'key_up', key: 'shift' });
    expect(held.keys).toEqual([]);
    expect(held.button).toBeNull();
  });

  it('releaseAll releases the mouse first then keys in reverse press order', () => {
    const held = new HeldState();
    held.keys = ['cmd', 'shift'];
    held.button = 'left';
    const evs = releaseAll(held);
    expect(evs.map((e) => e.kind)).toEqual(['mouse_up', 'key_up', 'key_up']);
    expect(evs.map((e) => e.key)).toEqual([undefined, 'shift', 'cmd']);
    expect(held.describe()).toBe('none');
  });

  it('describes events for the CLI log', () => {
    expect(describeEvent({ kind: 'mouse_down', x: 10, y: 20, button: 'left', clickState: 2, flags: 0x20000 }))
      .toBe('mouse_down(10.0,20.0) left n=2 flags=0x20000');
    expect(describeEvent({ kind: 'scroll', x: 1, y: 2, dx: -1, dy: 3 })).toBe('scroll(1.0,2.0 dx=-1 dy=3)');
    expect(describeEvent({ kind: 'unicode', text: 'hi' })).toBe('unicode("hi")');
    expect(describeEvent({ kind: 'sleep', ms: 40 })).toBe('sleep(40ms)');
    expect(describeEvent({ kind: 'key_down', key: 'a', keycode: 0 })).toBe('key_down(a=0x00)');
  });
});

describe('act/executor: Executor', () => {
  const clock = () => new SessionClock(() => 10, () => 1000);

  it('typeRefusal gives the exact limit message', () => {
    expect(typeRefusal(5, 5)).toBeNull();
    expect(typeRefusal(6, 5)).toContain('type of 6 characters refused');
    expect(typeRefusal(6, 5)).toContain('Nothing was typed');
  });

  it('plans input in dry-run without injecting and stamps postedT', async () => {
    const backend = new RecordingBackend();
    const ex = new Executor({ backend, clock: clock() });
    const res = await ex.execute(cmd('click 500 250'), frame);
    expect(res.error).toBeNull();
    expect(res.injected).toBe(false);
    expect(res.postedT).toBe(0);
    expect(res.events.length).toBe(3);
    expect(backend.posted.length).toBe(3);
    expect(ex.held.keys).toEqual([]);
  });

  it('refuses element commands, and open/copy in live mode', async () => {
    const ex = new Executor({ backend: new RecordingBackend(), clock: clock() });
    const el = await ex.execute({ verb: 'el_press', args: {}, raw: 'press #1', index: 0 }, frame);
    expect(el.error).toMatch(/element table/);
    const live = new Executor({ backend: new RecordingBackend(), clock: clock(), live: true });
    expect((await live.execute(cmd('open "Notes"'), frame)).error).toMatch(/Freefall app client/);
    expect((await live.execute(cmd('copy 10 10 40 40'), frame)).error).toMatch(/Freefall app client/);
  });

  it('backstops a type line over the backend limit without posting anything', async () => {
    const backend = new RecordingBackend(4);
    const ex = new Executor({ backend, clock: clock() });
    const res = await ex.execute(cmd('type "hello"'), frame);
    expect(res.error).toContain('at most 4 characters');
    expect(backend.posted).toEqual([]);
  });

  it('posts unicode chunks in live mode and reports injected', async () => {
    const backend = new RecordingBackend();
    const ex = new Executor({ backend, clock: clock(), live: true, sleep: async () => {} });
    const res = await ex.execute(cmd('type "hello world"'), frame);
    expect(res.error).toBeNull();
    expect(res.injected).toBe(true);
    expect(backend.posted).toEqual([{ kind: 'unicode', text: 'hello world', flags: 0 }]);
  });

  it('stops typing when the user typed something (live)', async () => {
    const backend = new RecordingBackend();
    const ex = new Executor({ backend, clock: clock(), live: true, sleep: async () => {} });
    let n = 0;
    ex.userEventCount = () => n;
    const origPost = backend.post.bind(backend);
    backend.post = (ev: OSEvent) => {
      origPost(ev);
      n++;
    };
    const res = await ex.execute(cmd(`type "${'a'.repeat(45)}"`), frame);
    expect(res.error).toBe('typing interrupted by user input');
    expect(res.events).toHaveLength(1); // unsent tail omitted
    expect(res.injected).toBe(false);
  });

  it('stops posting at the kill switch and releases held input', async () => {
    const backend = new RecordingBackend();
    const killswitch = new KillSwitch();
    const ex = new Executor({ backend, clock: clock(), killswitch });
    // Hold cmd first, then press a key with the switch flipping during posting.
    await ex.execute(cmd('hold cmd'), frame);
    expect(ex.held.keys).toEqual(['cmd']);
    killswitch.trigger('test');
    const res = await ex.execute(cmd('press t'), frame);
    expect(res.error).toBe('stopped by kill switch');
    expect(backend.posted.some((e) => e.kind === 'key_up' && e.key === 'cmd')).toBe(true);
    expect(ex.held.keys).toEqual([]);
  });

  it('releaseAll drags a held mouse button back to where it went down', async () => {
    const backend = new RecordingBackend();
    const ex = new Executor({ backend, clock: clock() });
    await ex.execute(cmd('move 100 100'), frame);
    await ex.execute(cmd('hold mouse'), frame);
    const pressed = ex.pressedAt!;
    expect(pressed).toEqual(ex.pointer);
    await ex.execute(cmd('move 700 300'), frame);
    expect(ex.pointer).not.toEqual(pressed);
    backend.posted.length = 0;
    const evs = ex.releaseAll();
    expect(evs[0].kind).toBe('mouse_drag');
    expect(evs[0].x).toBe(pressed[0]);
    expect(evs[0].y).toBe(pressed[1]);
    expect(evs.map((e) => e.kind)).toEqual(['mouse_drag', 'mouse_up']);
    expect(evs[1].x).toBe(evs[0].x);
    expect(evs[1].y).toBe(evs[0].y);
    expect(ex.held.button).toBeNull();
  });

  it('releases input when posting throws', async () => {
    const posted: OSEvent[] = [];
    const backend: InputBackend = {
      post(ev) {
        posted.push(ev);
        if (ev.kind === 'key_down' && ev.key === 't') throw new Error('boom');
      },
    };
    const ex = new Executor({ backend, clock: clock() });
    await ex.execute(cmd('hold cmd'), frame);
    posted.length = 0;
    await expect(ex.execute(cmd('press t'), frame)).rejects.toThrow('boom');
    expect(posted.some((e) => e.kind === 'key_up' && e.key === 'cmd')).toBe(true);
    expect(ex.held.keys).toEqual([]);
  });

  it('INPUT_VERBS covers input only', () => {
    expect(INPUT_VERBS.has('type')).toBe(true);
    expect(INPUT_VERBS.has('done')).toBe(false);
  });
});
