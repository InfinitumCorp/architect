# Databricks-Style Unity Ontology in Architect

Architect integrates a robust, Palantir/Databricks-style **Unity Ontology** layer designed to provide unified semantic governance, lineage tracing, policy-checked actions, and structured query traversal for AI agents and enterprise applications.

## Core Components

### 1. Semantic Object & Link Registry (`src/ontology/registry.ts`)
- **Object Types**: Typed definitions with strict schema validation, primary keys, semantic versioning, and lifecycle metadata.
- **Link Types**: Explicit directional or multi-hop relationships with cardinality constraints (`one-to-one`, `one-to-many`, `many-to-one`, `many-to-many`).
- **Metric Definitions**: Governed, named KPI expressions with canonical computation formulas.
- **Action Types**: Declarative actions bound to object types with parameter validation and pre-conditions.

### 2. Lineage & Provenance Graph (`src/ontology/store.ts`)
- Object-level and field-level lineage edges tracking data flow from upstream ingestion -> transformations -> ontology objects -> downstream consumers.
- **Impact Analysis**: Given any node or field, compute downstream dependents recursively.

### 3. Governed Actions, Dry-Runs & Immutable Audit Logs
- Pre-condition checking and dry-run/simulation returning planned changes without committing.
- Hash-chained, append-only audit logging ensuring compliance and tamper-evidence.

### 4. Seeded Domain (`src/ontology/seed.ts`)
Pre-configured with real product domain entities:
- **Object Types**: `Project`, `Repository`, `Agent`, `Run`, `Artifact`, `Model`, `PullRequest`, `TestRun`.
- **Links**: `ProjectHasRepository`, `AgentExecutesRun`, `RunProducesArtifact`.
- **Metrics**: `RunSuccessRate`.
- **Actions**: `StartRun`.

## Usage Example

```typescript
import { OntologyRegistry, OntologyStore, seedDomain } from '../src/ontology';

const registry = new OntologyRegistry();
seedDomain(registry);

const store = new OntologyStore('./ontology-data.json', registry);
store.addObject('Project', { id: 'p1', name: 'Architect' });
store.commitAction('StartRun', { agentId: 'agent-1' });
store.save();
```
