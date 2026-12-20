import { describe, it, expect, beforeEach } from 'vitest';
import { OntologyRegistry } from '../src/ontology/registry.js';
import { OntologyStore } from '../src/ontology/store.js';
import { seedDomain } from '../src/ontology/seed.js';
import fs from 'fs';
import path from 'path';

describe('Ontology V2', () => {
  let registry: OntologyRegistry;
  let store: OntologyStore;
  const storePath = path.join(__dirname, 'test-store.json');

  beforeEach(() => {
    registry = new OntologyRegistry();
    store = new OntologyStore(storePath, registry);
    if (fs.existsSync(storePath)) fs.unlinkSync(storePath);
  });

  describe('Registry', () => {
    it('should register and version object types', () => {
      registry.registerObjectType({
        name: 'Test',
        primaryKey: 'id',
        version: 1,
        properties: { id: { type: 'string', required: true } }
      });
      expect(registry.getObjectType('Test')).toBeDefined();

      registry.registerObjectType({
        name: 'Test',
        primaryKey: 'id',
        version: 2,
        properties: { id: { type: 'string', required: true }, extra: { type: 'string' } }
      });
      expect(registry.getObjectType('Test')?.version).toBe(2);
      expect(registry.getHistory().length).toBe(2);
    });

    it('should fail on invalid name or lower version', () => {
      expect(() => registry.registerObjectType({ name: 'test', primaryKey: 'id', version: 1, properties: {} } as any)).toThrow();
      registry.registerObjectType({ name: 'Test', primaryKey: 'id', version: 2, properties: { id: { type: 'string' } } } as any);
      expect(() => registry.registerObjectType({ name: 'Test', primaryKey: 'id', version: 1, properties: { id: { type: 'string' } } } as any)).toThrow();
    });
  });

  describe('Store & Persistence', () => {
    it('should validate schema on write', () => {
      registry.registerObjectType({
        name: 'User',
        primaryKey: 'uid',
        version: 1,
        properties: { uid: { type: 'string', required: true }, age: { type: 'number' } }
      });

      store.addObject('User', { uid: 'u1', age: 25 });
      expect(store.getObject('User', 'u1')).toBeDefined();

      expect(() => store.addObject('User', { uid: 'u2', age: 'wrong' })).toThrow();
      expect(() => store.addObject('User', { age: 30 })).toThrow(); // Missing PK
    });

    it('should enforce link constraints and cardinality', () => {
      registry.registerObjectType({ name: 'A', primaryKey: 'id', version: 1, properties: { id: { type: 'string' } } } as any);
      registry.registerObjectType({ name: 'B', primaryKey: 'id', version: 1, properties: { id: { type: 'string' } } } as any);
      registry.registerLinkType({ name: 'AtoB', sourceType: 'A', targetType: 'B', cardinality: 'one-to-one' });

      store.addObject('A', { id: 'a1' });
      store.addObject('B', { id: 'b1' });
      store.addObject('B', { id: 'b2' });

      store.addLink('A', 'a1', 'AtoB', 'B', 'b1');
      expect(() => store.addLink('A', 'a1', 'AtoB', 'B', 'b2')).toThrow(/Cardinality violation/);
    });

    it('should handle hash-chained audit logs', () => {
      seedDomain(registry);
      store.addObject('Run', { id: 'r1', status: 'pending' });
      store.commitAction('StartRun', { agentId: 'agent1' });
      store.commitAction('StartRun', { agentId: 'agent2' });

      const log = (store as any).auditLog;
      expect(log.length).toBe(2);
      expect(log[1].previousHash).toBe(log[0].hash);
    });

    it('should save and load', () => {
      seedDomain(registry);
      store.addObject('Project', { id: 'p1', name: 'Architect' });
      store.save();

      const newStore = new OntologyStore(storePath, registry);
      newStore.load();
      expect(newStore.getObject('Project', 'p1')).toEqual({ id: 'p1', name: 'Architect' });
    });
  });

  describe('Lineage', () => {
    it('should track lineage and impact', () => {
      store.addLineage({ source: 'S1', target: 'O1', type: 'source_to_object', timestamp: Date.now() });
      store.addLineage({ source: 'O1', target: 'O2', type: 'transformation', timestamp: Date.now() });
      store.addLineage({ source: 'O2', target: 'C1', type: 'object_to_consumer', timestamp: Date.now() });

      expect(store.getDownstream('S1')).toContain('O1');
      expect(store.getDownstream('S1')).toContain('O2');
      expect(store.getDownstream('S1')).toContain('C1');
      expect(store.getDownstream('O1')).not.toContain('S1');
    });
  });
});
