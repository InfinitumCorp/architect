export * from './ontology/types.js';
export * from './ontology/registry.js';
export * from './ontology/store.js';
export * from './ontology/seed.js';

// Re-export specific names if needed to match previous shallow implementation
import { OntologyRegistry } from './ontology/registry.js';
import { OntologyStore } from './ontology/store.js';

export { OntologyRegistry, OntologyStore };
