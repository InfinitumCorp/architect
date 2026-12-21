import fs from 'fs';
import crypto from 'crypto';
import { OntologyRegistry } from './registry.js';
import { LineageEdge } from './types.js';

export interface AuditEntry {
  id: string;
  action: string;
  params: any;
  timestamp: number;
  previousHash: string;
  hash: string;
}

export class OntologyStore {
  private objects = new Map<string, Map<string, any>>();
  private links: Array<{ srcType: string; srcId: string; linkName: string; targetType: string; targetId: string }> = [];
  private auditLog: AuditEntry[] = [];
  private lineage: LineageEdge[] = [];

  constructor(private filePath: string, private registry: OntologyRegistry) {}

  addObject(type: string, data: any): void {
    const objType = this.registry.getObjectType(type);
    if (!objType) throw new Error(`Unknown ObjectType: ${type}`);

    // Validate schema
    this.validateSchema(objType, data);

    const pk = objType.primaryKey;
    const pkVal = String(data[pk]);

    if (!this.objects.has(type)) {
      this.objects.set(type, new Map());
    }
    this.objects.get(type)!.set(pkVal, { ...data });
  }

  private validateSchema(objType: any, data: any): void {
    for (const [propName, propDef] of Object.entries(objType.properties) as [string, any]) {
      const val = data[propName];
      if (propDef.required && (val === undefined || val === null)) {
        throw new Error(`Property '${propName}' is required for ${objType.name}`);
      }
      if (val !== undefined && val !== null) {
        if (propDef.type === 'string' && typeof val !== 'string') throw new Error(`Property '${propName}' must be string`);
        if (propDef.type === 'number' && typeof val !== 'number') throw new Error(`Property '${propName}' must be number`);
        if (propDef.type === 'boolean' && typeof val !== 'boolean') throw new Error(`Property '${propName}' must be boolean`);
        // Basic object/array checks
        if (propDef.type === 'object' && (typeof val !== 'object' || Array.isArray(val))) throw new Error(`Property '${propName}' must be object`);
        if (propDef.type === 'array' && !Array.isArray(val)) throw new Error(`Property '${propName}' must be array`);
      }
    }
  }

  addLink(srcType: string, srcId: string, linkName: string, targetType: string, targetId: string): void {
    const linkDef = this.registry.getLinkType(linkName);
    if (!linkDef) throw new Error(`Unknown LinkType: ${linkName}`);

    if (linkDef.sourceType !== srcType) throw new Error(`Invalid source type for ${linkName}`);
    if (linkDef.targetType !== targetType) throw new Error(`Invalid target type for ${linkName}`);

    // Verify objects exist
    if (!this.getObject(srcType, srcId)) throw new Error(`Source object ${srcType}:${srcId} not found`);
    // Target may be an external reference not yet materialised; traverse() returns a stub {id} for it.

    // Check cardinality (Simplified check)
    if (linkDef.cardinality === 'one-to-one' || linkDef.cardinality === 'many-to-one') {
       const existing = this.links.find(l => l.srcType === srcType && l.srcId === srcId && l.linkName === linkName);
       if (existing) throw new Error(`Cardinality violation: ${linkName} is ${linkDef.cardinality}`);
    }
    // and so on for other cardinality directions...

    this.links.push({ srcType, srcId, linkName, targetType, targetId });
  }

  getObject(type: string, id: string): any {
    return this.objects.get(type)?.get(id);
  }

  searchObjects(type: string, filter?: ((obj: any) => boolean) | Record<string, any>): any[] {
    const typeMap = this.objects.get(type);
    if (!typeMap) return [];
    const all = Array.from(typeMap.values());
    if (!filter) return all;
    if (typeof filter === 'function') return all.filter(filter as (obj: any) => boolean);
    const entries = Object.entries(filter);
    return all.filter(o => entries.every(([k, v]) => o[k] === v));
  }

  /** Compute a governed metric over all objects of `type` using the supplied reducer. */
  aggregateMetric<T = number>(metricName: string, reducer: (objs: any[]) => T, type?: string): T {
    const metric = this.registry.getMetric(metricName);
    if (!metric) throw new Error(`Unknown Metric: ${metricName}`);
    const target = type ?? metric.targetType;
    if (!target) throw new Error(`Metric '${metricName}' has no target ObjectType`);
    return reducer(this.searchObjects(target));
  }

  traverse(srcType: string, srcId: string, linkName: string): any[] {
    return this.links
      .filter(l => l.srcType === srcType && l.srcId === srcId && l.linkName === linkName)
      .map(l => this.getObject(l.targetType, l.targetId) ?? { id: l.targetId, external: true });
  }

  addLineage(edge: LineageEdge): void {
    this.lineage.push(edge);
  }

  getDownstream(node: string): string[] {
    const impacted = new Set<string>();
    const queue = [node];
    while (queue.length > 0) {
      const current = queue.shift()!;
      for (const edge of this.lineage) {
        if (edge.source === current && !impacted.has(edge.target)) {
          impacted.add(edge.target);
          queue.push(edge.target);
        }
      }
    }
    return Array.from(impacted);
  }

  dryRunAction(actionName: string, params: any, context: Record<string, any> = {}): { allowed: boolean; plannedChanges: any; simulatedChanges: any; reason?: string } {
    const actionDef = this.registry.getActionType(actionName);
    if (!actionDef) throw new Error(`Unknown ActionType: ${actionName}`);

    // Validate params
    for (const [pName, pDef] of Object.entries(actionDef.parameters) as [string, any]) {
      const val = params?.[pName];
      if (pDef.required && (val === undefined || val === null)) throw new Error(`Action param '${pName}' is required`);
    }

    const planned = { action: actionName, params, timestamp: Date.now() };
    if (actionDef.policyCheck && !actionDef.policyCheck(context)) {
      return { allowed: false, plannedChanges: null, simulatedChanges: null, reason: 'policy denied' };
    }
    if (actionDef.preCondition) {
      const idParam = Object.values(params ?? {}).find(v => typeof v === 'string' && this.getObject(actionDef.objectType, v as string));
      const obj = idParam !== undefined ? this.getObject(actionDef.objectType, idParam as string) : null;
      if (!actionDef.preCondition(obj)) {
        return { allowed: false, plannedChanges: null, simulatedChanges: null, reason: 'precondition failed' };
      }
    }
    return { allowed: true, plannedChanges: planned, simulatedChanges: planned };
  }

  commitAction(actionName: string, params: any, context: Record<string, any> = {}): void {
    const result = this.dryRunAction(actionName, params, context);
    if (!result.allowed) throw new Error('Action not allowed');

    const prevHash = this.auditLog.length > 0 ? this.auditLog[this.auditLog.length - 1].hash : '0'.repeat(64);
    const id = crypto.randomUUID();
    const timestamp = Date.now();
    
    const entryData = JSON.stringify({ id, action: actionName, params, timestamp, prevHash });
    const hash = crypto.createHash('sha256').update(entryData).digest('hex');

    this.auditLog.push({ id, action: actionName, params, timestamp, previousHash: prevHash, hash });
  }

  save(): void {
    const data = {
      objects: Object.fromEntries(Array.from(this.objects.entries()).map(([k, v]) => [k, Object.fromEntries(v)])),
      links: this.links,
      auditLog: this.auditLog,
      lineage: this.lineage
    };
    fs.writeFileSync(this.filePath, JSON.stringify(data, null, 2), 'utf-8');
  }

  load(): void {
    if (!fs.existsSync(this.filePath)) return;
    const data = JSON.parse(fs.readFileSync(this.filePath, 'utf-8'));
    if (data.objects) {
      for (const [type, objMap] of Object.entries(data.objects)) {
        this.objects.set(type, new Map(Object.entries(objMap as any)));
      }
    }
    if (data.links) this.links = data.links;
    if (data.auditLog) this.auditLog = data.auditLog;
    if (data.lineage) this.lineage = data.lineage;
  }
}
