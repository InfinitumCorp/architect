import { describe, it, expect } from 'vitest';
import { OntologyRegistry } from '../src/ontology';

describe('Ontology Registry, Links and Metrics', () => {
  it('registers object types, link types and metric definitions with validation', () => {
    const registry = new OntologyRegistry();

    registry.registerObjectType({
      name: 'Project',
      primaryKey: 'id',
      properties: { id: { type: 'string', required: true } },
      version: 1
    });

    registry.registerObjectType({
      name: 'Repository',
      primaryKey: 'id',
      properties: { id: { type: 'string', required: true } },
      version: 1
    });

    registry.registerLinkType({
      name: 'Project-has-Repository',
      sourceType: 'Project',
      targetType: 'Repository',
      cardinality: 'one-to-many'
    });

    const link = registry.getLinkType('Project-has-Repository');
    expect(link).toBeDefined();
    expect(link?.cardinality).toBe('one-to-many');

    registry.registerMetric({
      name: 'run_success_rate',
      expression: 'successful_runs / total_runs',
      governed: true
    });

    const metric = registry.getMetric('run_success_rate');
    expect(metric).toBeDefined();
    expect(metric?.governed).toBe(true);

    expect(() => {
      registry.registerLinkType({
        name: 'BadLink',
        sourceType: 'NonExistent',
        targetType: 'Repository',
        cardinality: 'one-to-one'
      });
    }).toThrow();
  });
});
