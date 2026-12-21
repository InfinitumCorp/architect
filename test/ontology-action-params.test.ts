import { describe, it, expect } from 'vitest';
import { OntologyRegistry, OntologyStore } from '../src/ontology';

function build(): OntologyStore {
  const registry = new OntologyRegistry();
  registry.registerObjectType({ name: 'Run', primaryKey: 'id', properties: { id: { type: 'string', required: true } }, version: 1 });
  registry.registerActionType({ name: 'retry_run', objectType: 'Run', parameters: { runId: { type: 'string', required: true } } });
  return new OntologyStore('unused.json', registry);
}

describe('ontology action params validation', () => {
  it.each([undefined, null])('reports a missing required param when params is %s', (params) => {
    expect(() => build().dryRunAction('retry_run', params)).toThrow("Action param 'runId' is required");
  });

  it('still accepts supplied params', () => {
    expect(build().dryRunAction('retry_run', { runId: 'r1' }).allowed).toBe(true);
  });
});
