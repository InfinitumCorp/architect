import { describe, it, expect } from 'vitest';
import { OntologyRegistry, OntologyStore } from '../src/ontology';
import path from 'path';
import fs from 'fs';

describe('Ontology Complete Domain, Search, Traversal and Aggregation', () => {
  it('seeds real domain objects, links, metrics, actions and runs queries', () => {
    const registry = new OntologyRegistry();

    // 5. Seed Object types
    const types = ['Project', 'Repository', 'Agent', 'Run', 'Tool', 'Artifact', 'Model', 'PullRequest', 'TestRun'];
    for (const t of types) {
      registry.registerObjectType({
        name: t,
        primaryKey: 'id',
        properties: { id: { type: 'string', required: true }, name: { type: 'string', required: false } },
        version: 1
      });
    }

    // Links
    registry.registerLinkType({ name: 'Project-has-Repository', sourceType: 'Project', targetType: 'Repository', cardinality: 'one-to-many' });
    registry.registerLinkType({ name: 'Agent-executes-Run', sourceType: 'Agent', targetType: 'Run', cardinality: 'one-to-many' });
    registry.registerLinkType({ name: 'Run-produces-Artifact', sourceType: 'Run', targetType: 'Artifact', cardinality: 'one-to-many' });

    // Metrics
    registry.registerMetric({ name: 'run_success_rate', expression: 'success / total', governed: true });
    registry.registerMetric({ name: 'tokens_cost_per_run', expression: 'cost / total_runs', governed: true });
    registry.registerMetric({ name: 'mean_time_to_green', expression: 'avg(duration)', governed: true });

    // Actions
    registry.registerActionType({
      name: 'start_run',
      objectType: 'Run',
      parameters: { prompt: { type: 'string', required: true } },
      policyCheck: () => true
    });

    const tmpDir = path.join(process.cwd(), '.openclaw', 'tmp', 'ontology-domain-' + Date.now());
    fs.mkdirSync(tmpDir, { recursive: true });
    const store = new OntologyStore(path.join(tmpDir, 'store.json'), registry);

    store.addObject('Project', { id: 'p1', name: 'Architect' });
    store.addObject('Run', { id: 'r1', status: 'success', cost: 0.05 });
    store.addObject('Run', { id: 'r2', status: 'failure', cost: 0.08 });

    store.addLink('Project', 'p1', 'Project-has-Repository', 'Repository', 'repo1');

    const searchResults = store.searchObjects('Run', { status: 'success' });
    expect(searchResults.length).toBe(1);
    expect(searchResults[0].id).toBe('r1');

    const neighbours = store.traverse('Project', 'p1', 'Project-has-Repository');
    expect(neighbours.length).toBe(1);

    const agg = store.aggregateMetric('tokens_cost_per_run', (runs) => {
      const total = runs.reduce((acc, r) => acc + (r.cost || 0), 0);
      return total / (runs.length || 1);
    }, 'Run');
    expect(agg).toBe(0.065);

    fs.rmSync(tmpDir, { recursive: true, force: true });
  });
});
