import { ObjectTypeDefinition, LinkTypeDefinition, MetricDefinition, ActionTypeDefinition, LineageEdge } from './types.js';

export class OntologyRegistry {
  private objectTypes = new Map<string, ObjectTypeDefinition>();
  private linkTypes = new Map<string, LinkTypeDefinition>();
  private metrics = new Map<string, MetricDefinition>();
  private actionTypes = new Map<string, ActionTypeDefinition>();
  private lineageEdges: LineageEdge[] = [];
  private history: Array<{ type: string; name: string; version: number; timestamp: number; definition: any }> = [];

  registerObjectType(def: ObjectTypeDefinition): void {
    this.validateObjectType(def);
    
    const existing = this.objectTypes.get(def.name);
    if (existing) {
      if (def.version <= existing.version) {
        throw new Error(`Version must be greater than existing version (${existing.version})`);
      }
    }

    this.objectTypes.set(def.name, { ...def });
    this.recordHistory('ObjectType', def.name, def.version, def);
  }

  private validateObjectType(def: ObjectTypeDefinition): void {
    if (!def.name || !/^[A-Z][a-zA-Z0-9]*$/.test(def.name)) {
      throw new Error(`Invalid ObjectType name: ${def.name}. Must be PascalCase.`);
    }
    if (!def.primaryKey || !Object.hasOwn(def.properties, def.primaryKey)) {
      throw new Error(`PrimaryKey '${def.primaryKey}' must be defined in properties.`);
    }
    if (def.version < 1) {
      throw new Error('Version must be at least 1.');
    }
    // Deep validation of properties could go here
  }

  getObjectType(name: string): ObjectTypeDefinition | undefined {
    return this.objectTypes.get(name);
  }

  registerLinkType(def: LinkTypeDefinition): void {
    if (!this.objectTypes.has(def.sourceType)) {
      throw new Error(`Source ObjectType '${def.sourceType}' not found.`);
    }
    if (!this.objectTypes.has(def.targetType)) {
      throw new Error(`Target ObjectType '${def.targetType}' not found.`);
    }
    this.linkTypes.set(def.name, def);
  }

  getLinkType(name: string): LinkTypeDefinition | undefined {
    return this.linkTypes.get(name);
  }

  registerMetric(def: MetricDefinition): void {
    if (def.targetType !== undefined && !this.objectTypes.has(def.targetType)) {
      throw new Error(`Target ObjectType '${def.targetType}' not found for metric.`);
    }
    this.metrics.set(def.name, def);
  }

  getMetric(name: string): MetricDefinition | undefined {
    return this.metrics.get(name);
  }

  registerActionType(def: ActionTypeDefinition): void {
    if (!this.objectTypes.has(def.objectType)) {
      throw new Error(`ObjectType '${def.objectType}' not found for action.`);
    }
    this.actionTypes.set(def.name, def);
  }

  registerLineageEdge(edge: Omit<LineageEdge, 'timestamp'> & { timestamp?: number }): void {
    if (!edge.source || !edge.target) throw new Error('Lineage edge needs source and target.');
    this.lineageEdges.push({ ...edge, timestamp: edge.timestamp ?? Date.now() });
  }

  listLineageEdges(): LineageEdge[] { return [...this.lineageEdges]; }

  /** Transitive downstream nodes (impact analysis) reachable from `node`. */
  getImpact(node: string): string[] {
    const seen = new Set<string>();
    const queue = [node];
    while (queue.length) {
      const cur = queue.shift()!;
      for (const e of this.lineageEdges) {
        if (e.source === cur && !seen.has(e.target)) {
          seen.add(e.target);
          queue.push(e.target);
        }
      }
    }
    return Array.from(seen);
  }

  getActionType(name: string): ActionTypeDefinition | undefined {
    return this.actionTypes.get(name);
  }

  private recordHistory(type: string, name: string, version: number, definition: any): void {
    this.history.push({
      type,
      name,
      version,
      timestamp: Date.now(),
      definition: JSON.parse(JSON.stringify(definition))
    });
  }

  getHistory() {
    return [...this.history];
  }

  listObjectTypes() { return Array.from(this.objectTypes.values()); }
  listLinkTypes() { return Array.from(this.linkTypes.values()); }
  listMetrics() { return Array.from(this.metrics.values()); }
  listActionTypes() { return Array.from(this.actionTypes.values()); }
}
