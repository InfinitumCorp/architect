import { describe, it, expect } from 'vitest';
import { OntologyRegistry } from '../src/ontology';

describe('ObjectType primaryKey validation', () => {
  it.each(['constructor', 'toString', '__proto__'])('rejects inherited name %s as primaryKey', (pk) => {
    const registry = new OntologyRegistry();
    expect(() =>
      registry.registerObjectType({ name: 'Run', primaryKey: pk, properties: { id: { type: 'string', required: true } }, version: 1 }),
    ).toThrow(/must be defined in properties/);
  });

  it('accepts an own property as primaryKey', () => {
    const registry = new OntologyRegistry();
    expect(() =>
      registry.registerObjectType({ name: 'Run', primaryKey: 'id', properties: { id: { type: 'string', required: true } }, version: 1 }),
    ).not.toThrow();
  });
});
