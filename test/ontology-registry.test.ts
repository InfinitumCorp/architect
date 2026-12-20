import { describe, it, expect } from 'vitest';
import { OntologyRegistry } from '../src/ontology';

describe('Ontology Registry', () => {
  it('registers and retrieves object types with validation', () => {
    const registry = new OntologyRegistry();
    registry.registerObjectType({
      name: 'Project',
      primaryKey: 'id',
      properties: {
        id: { type: 'string', required: true },
        name: { type: 'string', required: true }
      },
      version: 1
    });

    const objType = registry.getObjectType('Project');
    expect(objType).toBeDefined();
    expect(objType?.version).toBe(1);

    expect(() => {
      registry.registerObjectType({
        name: '',
        primaryKey: 'id',
        properties: {},
        version: 1
      });
    }).toThrow();
  });
});
