import fs from 'fs';

export interface PropertyDefinition {
  type: 'string' | 'number' | 'boolean' | 'object' | 'array';
  required?: boolean;
}

export interface ObjectTypeDefinition {
  name: string;
  primaryKey: string;
  properties: Record<string, PropertyDefinition>;
  version: number;
  metadata?: Record<string, string>;
  deprecated?: boolean;
}

export interface LinkTypeDefinition {
  name: string;
  sourceType: string;
  targetType: string;
  cardinality: 'one-to-one' | 'one-to-many' | 'many-to-one' | 'many-to-many';
  description?: string;
}

export interface MetricDefinition {
  name: string;
  expression: string;
  governed: boolean;
  description?: string;
}

export interface ActionTypeDefinition {
  name: string;
  objectType: string;
  parameters: Record<string, PropertyDefinition>;
  policyCheck: (context: { role: string; [key: string]: any }) => boolean;
  preCondition?: (obj: any) => boolean;
}

export interface LineageEdge {
  source: string;
  target: string;
  type: string;
}

export class OntologyRegistry {
  private objectTypes = new Map<string, ObjectTypeDefinition>();
  private linkTypes = new Map<string, LinkTypeDefinition>();
  private metrics = new Map<string, MetricDefinition>();
  private actionTypes = new Map<string, ActionTypeDefinition>();
  private lineageEdges: LineageEdge[] = [];

  registerObjectType(def: ObjectTypeDefinition): void {
    if (!def.name || typeof def.name !== 'string' || def.name.trim() === '') {
      throw new Error('Object type name is required');
    }
    if (!def.primaryKey || typeof def.primaryKey !== 'string') {
      throw new Error('Object type primaryKey is required');
    }
    if (!def.properties || typeof def.properties !== 'object') {
      throw new Error('Object type properties schema is required');
    }
    this.objectTypes.set(def.name, { ...def, version: def.version || 1 });
  }

  getObjectType(name: string): ObjectTypeDefinition | undefined {
    return this.objectTypes.get(name);
  }

  listObjectTypes(): ObjectTypeDefinition[] {
    return Array.from(this.objectTypes.values());
  }

  registerLinkType(def: LinkTypeDefinition): void {
    if (!def.name || !def.sourceType || !def.targetType || !def.cardinality) {
      throw new Error('Invalid link type definition');
    }
    if (!this.objectTypes.has(def.sourceType)) {
      throw new Error(`Source object type ${def.sourceType} does not exist`);
    }
    if (!this.objectTypes.has(def.targetType)) {
      throw new Error(`Target object type ${def.targetType} does not exist`);
    }
    this.linkTypes.set(def.name, def);
  }

  getLinkType(name: string): LinkTypeDefinition | undefined {
    return this.linkTypes.get(name);
  }

  listLinkTypes(): LinkTypeDefinition[] {
    return Array.from(this.linkTypes.values());
  }

  registerMetric(def: MetricDefinition): void {
    if (!def.name || !def.expression) {
      throw new Error('Metric name and expression are required');
    }
    this.metrics.set(def.name, def);
  }

  getMetric(name: string): MetricDefinition | undefined {
    return this.metrics.get(name);
  }

  listMetrics(): MetricDefinition[] {
    return Array.from(this.metrics.values());
  }

  registerActionType(def: ActionTypeDefinition): void {
    if (!def.name || !def.objectType) {
      throw new Error('Action name and objectType are required');
    }
    this.actionTypes.set(def.name, def);
  }

  getActionType(name: string): ActionTypeDefinition | undefined {
    return this.actionTypes.get(name);
  }

  registerLineageEdge(edge: LineageEdge): void {
    this.lineageEdges.push(edge);
  }

  getImpact(node: string): string[] {
    const impacted = new Set<string>();
    const queue = [node];
    while (queue.length > 0) {
      const current = queue.shift()!;
      for (const edge of this.lineageEdges) {
        if (edge.source === current && !impacted.has(edge.target)) {
          impacted.add(edge.target);
          queue.push(edge.target);
        }
      }
    }
    return Array.from(impacted);
  }
}

export class OntologyStore {
  private objects = new Map<string, Map<string, any>>();
  private links: Array<{ srcType: string; srcId: string; linkName: string; targetType: string; targetId: string }> = [];
  private auditLog: Array<{ action: string; timestamp: number; params: any }> = [];

  constructor(private filePath: string, private registry: OntologyRegistry) {}

  addObject(type: string, data: any): void {
    const objType = this.registry.getObjectType(type);
    if (!objType) throw new Error(`Unknown object type ${type}`);
    const pk = objType.primaryKey;
    const pkVal = data[pk];
    if (!pkVal) throw new Error(`Missing primary key ${pk}`);

    if (!this.objects.has(type)) {
      this.objects.set(type, new Map());
    }
    this.objects.get(type)!.set(pkVal, data);
  }

  getObject(type: string, id: string): any {
    return this.objects.get(type)?.get(id);
  }

  addLink(srcType: string, srcId: string, linkName: string, targetType: string, targetId: string): void {
    this.links.push({ srcType, srcId, linkName, targetType, targetId });
  }

  searchObjects(type: string, filter: Record<string, any>): any[] {
    const typeObjects = this.objects.get(type);
    if (!typeObjects) return [];
    return Array.from(typeObjects.values()).filter(obj =>
      Object.entries(filter).every(([k, v]) => obj[k] === v)
    );
  }

  traverse(srcType: string, srcId: string, linkName: string): any[] {
    return this.links
      .filter(l => l.srcType === srcType && l.srcId === srcId && l.linkName === linkName)
      .map(l => this.getObject(l.targetType, l.targetId));
  }

  aggregateMetric(metricName: string, aggregator: (data: any[]) => number, targetType: string): number {
    const data = Array.from(this.objects.get(targetType)?.values() || []);
    return aggregator(data);
  }

  save(): void {
    const data: Record<string, Record<string, any>> = {};
    for (const [type, map] of this.objects.entries()) {
      data[type] = Object.fromEntries(map.entries());
    }
    fs.writeFileSync(this.filePath, JSON.stringify({ objects: data, links: this.links, auditLog: this.auditLog }, null, 2), 'utf-8');
  }

  load(): void {
    if (!fs.existsSync(this.filePath)) return;
    const content = fs.readFileSync(this.filePath, 'utf-8');
    const parsed = JSON.parse(content);
    if (parsed.objects) {
      for (const [type, map] of Object.entries(parsed.objects)) {
        const m = new Map<string, any>(Object.entries(map as any));
        this.objects.set(type, m);
      }
    }
    if (parsed.links) this.links = parsed.links;
    if (parsed.auditLog) {
      this.auditLog = parsed.auditLog;
    }
  }

  dryRunAction(actionName: string, params: any, context: { role: string; [key: string]: any }): { allowed: boolean; simulatedChanges?: any; reason?: string } {
    const action = this.registry.getActionType(actionName);
    if (!action) return { allowed: false, reason: 'Unknown action' };

    const allowed = action.policyCheck(context);
    if (!allowed) {
      return { allowed: false, reason: 'Policy check failed' };
    }

    this.auditLog.push({ action: actionName, timestamp: Date.now(), params });
    return {
      allowed: true,
      simulatedChanges: { action: actionName, params, status: 'simulated' }
    };
  }
}
