import { describe, it, expect } from 'vitest';
import { OntologyRegistry, OntologyStore } from '../src/ontology';
import fs from 'fs';
import path from 'path';

describe('Ontology Lineage, Actions, Policies and Persistence', () => {
  it('handles lineage, impact analysis, action dry-run and persistence round-trip', () => {
    const tmpDir = path.join(process.cwd(), '.openclaw', 'tmp', 'ontology-test-' + Date.now());
    fs.mkdirSync(tmpDir, { recursive: true });
    const storePath = path.join(tmpDir, 'ontology.json');

    const registry = new OntologyRegistry();
    registry.registerObjectType({
      name: 'Run',
      primaryKey: 'id',
      properties: { id: { type: 'string', required: true } },
      version: 1
    });

    registry.registerActionType({
      name: 'retry_run',
      objectType: 'Run',
      parameters: { runId: { type: 'string', required: true } },
      policyCheck: (context) => context.role === 'admin',
      preCondition: (obj) => obj !== null
    });

    registry.registerLineageEdge({
      source: 'Run',
      target: 'Artifact',
      type: 'produces'
    });

    const store = new OntologyStore(storePath, registry);
    store.addObject('Run', { id: 'run_1' });
    store.save();

    const loadedStore = new OntologyStore(storePath, registry);
    loadedStore.load();
    expect(loadedStore.getObject('Run', 'run_1')).toEqual({ id: 'run_1' });

    const impact = registry.getImpact('Run');
    expect(impact).toContain('Artifact');

    const dryRunResult = store.dryRunAction('retry_run', { runId: 'run_1' }, { role: 'admin' });
    expect(dryRunResult.allowed).toBe(true);
    expect(dryRunResult.simulatedChanges).toBeDefined();

    const deniedResult = store.dryRunAction('retry_run', { runId: 'run_1' }, { role: 'guest' });
    expect(deniedResult.allowed).toBe(false);

    fs.rmSync(tmpDir, { recursive: true, force: true });
  });
});
