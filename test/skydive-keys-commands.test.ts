import { describe, it, expect } from 'vitest';
import {
  normalizeKey, parseCombo, flagsFor, MODIFIERS, KEY_CODES,
  parseLine, parseAll, LineParser, isCommand, gridToPx, modelSpace, linkError, NORM1000, quote,
  describeCommand, elementDescribe,
} from '../src/skydive/index.js';

describe('skydive keys', () => {
  it('normalizes aliases and combos', () => {
    expect(normalizeKey('Enter', 'linux')).toBe('return');
    expect(normalizeKey('ctrl')).toBe('control');
    expect(normalizeKey('Delete', 'win32')).toBe('forwarddelete');
    expect(normalizeKey('delete', 'darwin')).toBe('delete');
    expect(normalizeKey('nonsense')).toBeNull();
    expect(parseCombo('cmd+shift+t')).toEqual(['cmd', 'shift', 't']);
    expect(parseCombo('cmd++')).toEqual(['cmd', '+']);
    expect(parseCombo('+')).toBeNull();
    expect(parseCombo('cmd+bogus')).toBeNull();
    expect(KEY_CODES.return).toBe(36);
    expect(MODIFIERS.has('cmd')).toBe(true);
    expect(flagsFor(['cmd', 'shift', 'a'])).toBe(0x00100000 | 0x00020000);
  });
});

describe('skydive open links', () => {
  it('rejects http hosts with empty labels but allows a trailing dot', () => {
    for (const bad of ['http://a..b', 'https://.example.com', 'http://a..b/x']) {
      expect(linkError(bad)).toMatch(/open_invalid_url/);
    }
    expect(linkError('https://example.com.')).toBeNull();
    expect(linkError('http://[::1]:80/')).toBeNull();
    expect(linkError('http://127.0.0.1/')).toBeNull();
  });
  it('rejects hosts that are only dots or end in multiple dots', () => {
    for (const bad of ['http://./', 'http://../', 'http://a../', 'https://a.b../x']) {
      expect(linkError(bad)).toMatch(/open_invalid_url/);
    }
    expect(linkError('http://a.b./')).toBeNull();
  });
  it('rejects host labels that start or end with a hyphen', () => {
    for (const bad of ['http://-a.com/', 'http://a-.com/', 'https://a.-b.com/']) {
      expect(linkError(bad)).toMatch(/open_invalid_url/);
    }
    expect(linkError('http://a-b.com/')).toBeNull();
  });
  it('rejects mailto domain labels that start or end with a hyphen', () => {
    for (const bad of ['mailto:a@-b.com', 'mailto:a@b-.com', 'mailto:a@b.-c.com', 'mailto:a@b.c-']) {
      expect(linkError(bad)).toMatch(/open_invalid_url/);
    }
    expect(linkError('mailto:a@b-c.com')).toBeNull();
  });
  it('rejects mailto local parts with leading, trailing or doubled dots', () => {
    for (const bad of ['mailto:.a@b.com', 'mailto:a.@b.com', 'mailto:a..b@b.com']) {
      expect(linkError(bad)).toMatch(/open_invalid_url/);
    }
    expect(linkError('mailto:a.b@b.com')).toBeNull();
  });
  it('rejects hosts with over-long labels or names', () => {
    const l64 = 'a'.repeat(64);
    for (const bad of [`https://${l64}.com`, `mailto:a@${l64}.com`, `https://${Array(5).fill('a'.repeat(60)).join('.')}`]) {
      expect(linkError(bad)).toMatch(/open_invalid_url/);
    }
    expect(linkError(`https://${'a'.repeat(63)}.com`)).toBeNull();
  });
  it('rejects mailto local parts over 64 chars', () => {
    expect(linkError(`mailto:${'a'.repeat(65)}@b.com`)).toMatch(/open_invalid_url/);
    expect(linkError(`mailto:${'a'.repeat(64)}@b.com`)).toBeNull();
  });
  it('rejects mailto addresses over 254 chars', () => {
    const dom = `${'b'.repeat(60)}.${'c'.repeat(60)}.${'d'.repeat(60)}.com`;
    expect(linkError(`mailto:${'a'.repeat(64)}@${dom}`)).toBeNull();
    expect(linkError(`mailto:${'a'.repeat(64)}@${dom}.${'e'.repeat(10)}.${'f'.repeat(10)}.${'g'.repeat(10)}`)).toMatch(/open_invalid_url/);
  });
  it('rejects mailto local parts with parentheses or brackets', () => {
    for (const bad of ['mailto:a(b)@c.com', 'mailto:a[b]@c.com', 'mailto:a)@c.com']) {
      expect(linkError(bad)).toMatch(/open_invalid_url/);
    }
    expect(linkError('mailto:a+b@c.com')).toBeNull();
  });
  it('rejects mailto domains with underscores', () => {
    expect(linkError('mailto:a@b_c.com')).toMatch(/open_invalid_url/);
    expect(linkError('mailto:a_b@c.com')).toBeNull();
  });
  it('rejects mailto addresses with empty domain labels', () => {
    for (const bad of ['mailto:a@.', 'mailto:a@b..c', 'mailto:a@b.', 'mailto:a@.b']) {
      expect(linkError(bad)).toMatch(/open_invalid_url/);
    }
    expect(linkError('mailto:a@b.co.uk')).toBeNull();
    expect(linkError('mailto:a@localhost')).toBeNull();
  });
  it('allows http(s) and plain names, refuses other schemes and bad urls', () => {
    expect(linkError('Safari')).toBeNull();
    expect(linkError('https://example.com/a')).toBeNull();
    expect(linkError('javascript:alert(1)')).toMatch(/open_scheme_refused/);
    expect(linkError('file:///etc/passwd')).toMatch(/open_scheme_refused/);
    expect(linkError('https://exa mple.com')).toMatch(/open_invalid_url/);
    expect(linkError('https://user@evil.com')).toMatch(/open_invalid_url/);
    expect(linkError('http://host:0/')).toMatch(/open_invalid_url/);
    expect(linkError('mailto:a@b.co?subject=hi&body=yo')).toBeNull();
    expect(linkError('mailto:a@b.co?cc=x@y.z')).toMatch(/open_invalid_url/);
    // authority is derived from the scheme, not the first `//` anywhere in the string
    expect(linkError('https:example.com/a?x=//y@z')).toBeNull();
    expect(linkError('https:user@evil.com')).toMatch(/open_invalid_url/);
    expect(linkError('https://example.com/a?next=//u@h')).toBeNull();
  });

  it('handles scheme case, ports, IPv6, and mailto smuggling edge cases', () => {
    expect(linkError('HTTPS://Example.com')).toBeNull();
    expect(linkError('MAILTO:a@b.co')).toBeNull();
    expect(linkError('http://[::1]:80/x')).toBeNull();
    expect(linkError('https://a.com:/x')).toMatch(/open_invalid_url/);
    expect(linkError('http://')).toMatch(/open_invalid_url/);
    expect(linkError('https:///')).toMatch(/open_invalid_url/);
    expect(linkError('C:\\Users\\x')).toMatch(/open_scheme_refused/);
    expect(linkError('mailto:a@b.co?bcc=x@y.z')).toMatch(/open_invalid_url/);
    expect(linkError('mailto:a@b.co?subject')).toMatch(/open_invalid_url/);
    expect(linkError('mailto:a@b.co#frag')).toMatch(/open_invalid_url/);
    expect(linkError('mailto://a@b.co')).toMatch(/open_invalid_url/);
    expect(linkError('https://a.com/%zz')).toMatch(/open_invalid_url/);
    expect(linkError('http://host:00/')).toMatch(/open_invalid_url/);
    expect(linkError('https://host:65536')).toMatch(/open_invalid_url/);
    expect(linkError('http://@host')).toMatch(/open_invalid_url/);
    expect(linkError('http://:80')).toMatch(/open_invalid_url/);
    expect(linkError('mailto:')).toMatch(/open_invalid_url/);
    expect(linkError('mailto:a@b.co?subject=x&&body=y')).toMatch(/open_invalid_url/);
    expect(linkError('http://host\u200b')).toMatch(/open_invalid_url/);
  });

  it('rejects malformed ports, doubled mailto @, bad escapes and control chars; trims input', () => {
    expect(linkError('http://a.com:0000/')).toMatch(/open_invalid_url/);
    expect(linkError('http://a.com:+80/')).toMatch(/open_invalid_url/);
    expect(linkError('https://a.com:80:80')).toMatch(/open_invalid_url/);
    expect(linkError('http://[::1')).toMatch(/open_invalid_url/);
    expect(linkError('https://a.com\u0000')).toMatch(/open_invalid_url/);
    expect(linkError('mailto:a@@b.co')).toMatch(/open_invalid_url/);
    expect(linkError('mailto:a@b.co?subject=%zz')).toMatch(/open_invalid_url/);
    expect(linkError('  https://a.com  ')).toBeNull();
    expect(linkError('mailto:a@b.co?subject=x=y')).toBeNull();
  });

  it('rejects mailto percent-escapes that are not valid UTF-8', () => {
    for (const bad of ['mailto:a@b.co?subject=%ff', 'mailto:a@b.co?body=%C0%80', 'mailto:a@b.co?subject=%E2%82']) {
      expect(linkError(bad)).toMatch(/open_invalid_url/);
    }
    expect(linkError('mailto:a@b.co?subject=%E2%82%AC')).toBeNull();
  });
  it('rejects percent-encoded CRLF header injection in mailto and accepts uppercase field keys', () => {
    expect(linkError('mailto:a@b.co?subject=hi%0d%0aBcc:x@y.z')).toMatch(/open_invalid_url/);
    expect(linkError('mailto:a@b.co?body=%0A')).toMatch(/open_invalid_url/);
    expect(linkError('https://a.com/%00')).toMatch(/open_invalid_url/);
    expect(linkError('mailto:a@b.co?SUBJECT=Hi&Body=yo')).toBeNull();
    expect(linkError('mailto:a@b.co?subject=hi%20there')).toBeNull();
  });
});

describe('skydive command grammar', () => {
  const ok = (line: string, o = {}) => {
    const p = parseLine(line, o);
    expect(p && isCommand(p)).toBe(true);
    return p as any;
  };
  it('parses pointer commands leniently', () => {
    expect(ok('click 10 20').args).toEqual({ x: 10, y: 20, button: 'left', count: 1 });
    expect(ok('- click(10, 20)').args.x).toBe(10);
    expect(ok('1. right_click 5 6').args.button).toBe('right');
    expect(ok('click 1 2 x2').args.count).toBe(2);
    expect(ok('double 3 4').verb).toBe('double');
    expect(ok('drag 1 2 3 4').args).toEqual({ x1: 1, y1: 2, x2: 3, y2: 4 });
    expect(ok('scroll 5 5 0 -300').args.dy).toBe(-300);
    expect(ok('`move 7 8`').verb).toBe('move');
  });
  it('rejects out of bounds and malformed lines', () => {
    const r = parseLine('click 5000 20', { width: 100, height: 100 }) as any;
    expect(r.reason).toMatch(/outside screenshot/);
    expect((parseLine('click 1 2 bogus') as any).reason).toMatch(/unknown click option/);
    expect((parseLine('drag 1 2') as any).reason).toMatch(/drag needs/);
    expect((parseLine('wait 99999') as any).reason).toMatch(/wait must be/);
    expect((parseLine('type "abc') as any).reason).toMatch(/unterminated/);
    expect((parseLine('press nonsense+x') as any).reason).toMatch(/unknown key/);
  });
  it('treats prose as prose', () => {
    expect(parseLine('Click on the thing please')).toBeNull();
    expect(parseLine('Type the query into the box')).toBeNull();
    expect(parseLine('')).toBeNull();
    expect(parseLine('// click 1 2')).toBeNull();
  });
  it('parses strings, keys, holds, tasks and open', () => {
    expect(ok('type "hello \\"world\\"\\n"').args.text).toBe('hello "world"\n');
    expect(ok('press cmd+shift+t').args.keys).toEqual(['cmd', 'shift', 't']);
    expect(ok('hold shift').args).toEqual({ key: 'shift', modifier: true });
    expect(ok('hold mouse right').args.button).toBe('right');
    expect(ok('release all').args.key).toBe('all');
    expect(ok('wait 250').args.ms).toBe(250);
    expect(ok('task add "Buy milk"').args).toEqual({ op: 'add', text: 'Buy milk' });
    expect(ok('task done 3').args).toEqual({ op: 'done', id: 3 });
    expect(ok('open "Safari"').args.text).toBe('Safari');
    expect((parseLine('open "javascript:x"') as any).reason).toMatch(/open_scheme_refused/);
    expect(ok('done "all finished"').args.text).toBe('all finished');
    expect(ok('point 10 20 "here"').verb).toBe('point_at');
    expect(ok('copy 0 0 20 20').args.w).toBe(20);
    expect((parseLine('copy 0 0 2 2') as any).reason).toMatch(/at least/);
  });
  it('element lines need the table the model was shown', () => {
    const table = { get: (n: number) => (n === 3 ? { role: 'AXButton', title: 'Send', enabled: true } : n === 4 ? { role: 'AXButton', title: 'X', enabled: false } : undefined), table: 't1' };
    expect((parseLine('press #3') as any).reason).toMatch(/no element table/);
    const c = parseLine('press #3', { elements: table }) as any;
    expect(c.verb).toBe('el_press');
    expect(c.args.table).toBe('t1');
    expect(describeCommand(c)).toBe('press #3 (button "Send")');
    expect((parseLine('press #9', { elements: table }) as any).reason).toMatch(/no element #9/);
    expect((parseLine('press #4', { elements: table }) as any).reason).toMatch(/disabled/);
    expect((parseLine('type #3 "hi"', { elements: table }) as any).args.text).toBe('hi');
    expect((parseLine('type #3 hi', { elements: table }) as any).reason).toMatch(/quoted text/);
    expect(elementDescribe({ role: 'AXTextField', ancestor: 'Form' })).toBe('textfield in "Form"');
    expect(quote('a"b')).toBe('"a\\"b"');
  });
  it('rejects malformed mailto query strings and header injection', () => {
    for (const u of ['mailto:a@b.com?&subject=x', 'mailto:a@b.com?subject=x&', 'mailto:a@b.com?=x', 'mailto:a@b.com?subject', 'mailto:a@b.com?subject=x%0D%0ABcc:c@d.com']) {
      expect(linkError(u)).toMatch(/open_invalid_url/);
    }
    expect(linkError('mailto:a@b.com?subject=a=b')).toBeNull();
    expect(linkError('mailto:a@b.com?')).toMatch(/open_invalid_url/);
  });
  it('rejects mailto links that repeat a header field', () => {
    expect(linkError('mailto:a@b.com?subject=x&subject=y')).toMatch(/open_invalid_url/);
    expect(linkError('mailto:a@b.com?subject=x&body=y')).toBeNull();
    expect(linkError('mailto:a@b.com?Subject=x&SUBJECT=y')).toMatch(/open_invalid_url/);
    expect(linkError('mailto:a@b.com?body=x&body=y')).toMatch(/open_invalid_url/);
  });
  it('rejects mailto links whose top-level label is all-numeric', () => {
    expect(linkError('mailto:a@1.2.3.4')).toMatch(/open_invalid_url/);
    expect(linkError('mailto:a@123')).toMatch(/open_invalid_url/);
    expect(linkError('mailto:a@x1.com')).toBeNull();
    expect(linkError('mailto:a@1x.com')).toBeNull();
  });

  it('counts mailto local part length in octets, not characters', () => {
    expect(linkError(`mailto:${'a'.repeat(64)}@x.com`)).toBeNull();
    expect(linkError(`mailto:${'é'.repeat(33)}@x.com`)).toMatch(/open_invalid_url/);
    expect(linkError(`mailto:${'é'.repeat(32)}@x.com`)).toBeNull();
  });
  it('validates mailto hosts, nested schemes and NUL escapes', () => {
    for (const bad of ['mailto:MAILTO:a@b.co', 'mailto:a@b_c.co', 'mailto:a@.co', 'mailto:a@b..co', 'mailto:a@b.co.', 'mailto: a@b.co', 'mailto:a@b.co?subject=%00']) {
      expect(linkError(bad), bad).toMatch(/open_invalid_url/);
    }
    expect(linkError('MAILTO:a@b.co?Subject=x')).toBeNull();
  });
  it('rejects mailto bidi overrides, encoded local-part spaces and unicode noncharacters', () => {
    for (const bad of ['mailto:a@b.co?subject=%E2%80%AE', 'mailto:a%20b@c.com', 'mailto:a@b.co?body=%EF%BF%BE', 'mailto:a@b.co?subject=%0A', 'mailto:a@[1.2.3.4]']) {
      expect(linkError(bad), bad).toMatch(/open_invalid_url/);
    }
    expect(linkError('mailto:a@b.co?subject=a%20b')).toBeNull();
  });
  it('rejects empty mailto header fields, accepts empty values and trims surrounding whitespace', () => {
    for (const bad of ['mailto:a@b.co?&subject=x', 'mailto:a@b.co?subject=x&', 'mailto:a@b.co?subject=x&&body=y', 'mailto:a@b.co?=x']) {
      expect(linkError(bad), bad).toMatch(/open_invalid_url/);
    }
    for (const ok of ['mailto:a@b.co?subject=', 'mailto:a@b.co?subject=&body=', '  mailto:a@b.co?subject=x  ']) {
      expect(linkError(ok), ok).toBeNull();
    }
  });
  it('keeps encoded delimiters inside mailto values opaque and rejects zero-width or line-separator escapes', () => {
    for (const ok of ['mailto:a@b.co?subject=x%26body=y', 'mailto:a@b.co?subject=a?b', 'mailto:a@b.co?subject=%25%32%30', 'mailto:a@xn--80ak6aa92e.com']) {
      expect(linkError(ok), ok).toBeNull();
    }
    for (const bad of ['mailto:a@b.co?subject=%E2%80%A8', 'mailto:a@b.co?subject=%E2%80%8B', 'mailto:%E2%82%AC@b.co', 'mailto:a@b.co?SUBJECT=1&subject=2']) {
      expect(linkError(bad), bad).toMatch(/open_invalid_url/);
    }
  });
  it('rejects mailto header names other than subject/body, including encoded and recipient-injecting ones', () => {
    for (const bad of ['mailto:a@b.co?to=c@d.co', 'mailto:a@b.co?cc=c@d.co', 'mailto:a@b.co?bcc=c@d.co', 'mailto:a@b.co?%73ubject=x', 'mailto:a@b.co?subject%3Dx']) {
      expect(linkError(bad), bad).toMatch(/open_invalid_url/);
    }
  });
  it('rejects malformed IPv4-looking http hosts and accepts valid ones', () => {
    for (const bad of ['http://999.1.1.1', 'http://1.2.3.4.5', 'http://256.256.256.256/']) {
      expect(linkError(bad), bad).toMatch(/open_invalid_url/);
    }
    expect(linkError('http://127.0.0.1:8080/x')).toBeNull();
  });
  it('validates http IPv6 literals and ports', () => {
    for (const bad of ['http://[::1', 'http://[zz]/', 'http://[::1]x', 'http://a.co:99999', 'http://a.co:80:80', 'http://a.co:']) {
      expect(linkError(bad), bad).toMatch(/open_invalid_url/);
    }
    for (const ok of ['http://[::1]:80/', 'HTTPS://A.CO']) expect(linkError(ok), ok).toBeNull();
  });
  it('streams lines incrementally and handles code fences', () => {
    const p = new LineParser(100, 100);
    expect(p.feed('click 1 ')).toEqual([]);
    const a = p.feed('2\nsome prose\n```\nmove 3 4\n``');
    expect(a.map((x) => x.raw)).toEqual(['click 1 2', 'move 3 4']);
    expect(p.prose).toContain('some prose');
    expect(p.flush()).toEqual([]);
    expect(parseAll('click 1 1\nclick 2 2').length).toBe(2);
  });
  it('converts the 0-1000 grid to frame pixels', () => {
    expect(gridToPx(500, 800)).toBe(400);
    expect(gridToPx(2000, 800)).toBe(799);
    const [c] = parseAll('click 500 500\nscroll 500 500 0 -3\ninspect 0 0 500 500', { width: 800, height: 400, space: NORM1000 }) as any[];
    expect(c.args).toMatchObject({ x: 400, y: 200 });
    expect(c.raw).toBe('click 400 200 left');
    const rest = parseAll('scroll 500 500 0 -3\ninspect 0 0 500 500', { width: 800, height: 400, space: NORM1000 }) as any[];
    expect(rest[0].args).toMatchObject({ x: 400, y: 200, dx: 0, dy: -3 });
    expect(rest[1].args).toMatchObject({ w: 400, h: 200 });
    expect(() => new LineParser(null, null, NORM1000)).toThrow(/needs the frame width/);
    expect(modelSpace('google/gemini-3')).toBe(NORM1000);
    expect(modelSpace('qwen3-vl:8b')).toBe(NORM1000);
    expect(modelSpace('gpt-6')).toBe('pixels');
  });
});
