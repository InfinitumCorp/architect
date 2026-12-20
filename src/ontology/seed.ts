import { OntologyRegistry } from './registry.js';

export function seedDomain(registry: OntologyRegistry) {
  registry.registerObjectType({
    name: 'Project',
    primaryKey: 'id',
    version: 1,
    properties: {
      id: { type: 'string', required: true },
      name: { type: 'string', required: true },
      owner: { type: 'string' }
    }
  });

  registry.registerObjectType({
    name: 'Repository',
    primaryKey: 'id',
    version: 1,
    properties: {
      id: { type: 'string', required: true },
      url: { type: 'string', required: true },
      branch: { type: 'string' }
    }
  });

  registry.registerObjectType({
    name: 'Agent',
    primaryKey: 'id',
    version: 1,
    properties: {
      id: { type: 'string', required: true },
      model: { type: 'string' },
      role: { type: 'string' }
    }
  });

  registry.registerObjectType({
    name: 'Run',
    primaryKey: 'id',
    version: 1,
    properties: {
      id: { type: 'string', required: true },
      status: { type: 'string' },
      tokensUsed: { type: 'number' },
      cost: { type: 'number' }
    }
  });

  registry.registerObjectType({
    name: 'Artifact',
    primaryKey: 'id',
    version: 1,
    properties: {
      id: { type: 'string', required: true },
      path: { type: 'string' },
      type: { type: 'string' }
    }
  });

  registry.registerLinkType({
    name: 'ProjectHasRepository',
    sourceType: 'Project',
    targetType: 'Repository',
    cardinality: 'one-to-many'
  });

  registry.registerLinkType({
    name: 'AgentExecutesRun',
    sourceType: 'Agent',
    targetType: 'Run',
    cardinality: 'one-to-many'
  });

  registry.registerLinkType({
    name: 'RunProducesArtifact',
    sourceType: 'Run',
    targetType: 'Artifact',
    cardinality: 'one-to-many'
  });

  registry.registerMetric({
    name: 'RunSuccessRate',
    targetType: 'Run',
    expression: 'count(status="success") / count(*)',
    governed: true
  });

  registry.registerActionType({
    name: 'StartRun',
    objectType: 'Run',
    parameters: {
      agentId: { type: 'string', required: true },
      config: { type: 'object' }
    }
  });
}
