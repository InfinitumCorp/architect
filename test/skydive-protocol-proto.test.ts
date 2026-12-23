import { describe, it, expect } from 'vitest';
import { validateDef } from '../src/skydive/protocol.js';

describe('validateDef with prototype-named keys', () => {
  it('treats an inherited name as an unknown definition', () => {
    expect(() => validateDef('constructor', {})).toThrow(/unknown protocol definition/);
    expect(() => validateDef('toString', {})).toThrow(/unknown protocol definition/);
  });
});
