export type PropertyType = 'string' | 'number' | 'boolean' | 'object' | 'array' | 'timestamp';

export interface PropertyDefinition {
  type: PropertyType;
  required?: boolean;
  description?: string;
}

export interface ObjectTypeDefinition {
  name: string;
  primaryKey: string;
  properties: Record<string, PropertyDefinition>;
  version: number;
  metadata?: Record<string, string>;
  tags?: string[];
  deprecated?: boolean;
}

export interface LinkTypeDefinition {
  name: string;
  sourceType: string;
  targetType: string;
  cardinality: 'one-to-one' | 'one-to-many' | 'many-to-one' | 'many-to-many';
  description?: string;
  metadata?: Record<string, string>;
}

export interface MetricDefinition {
  name: string;
  targetType?: string;
  expression: string; // Canonical computation formula or reference
  governed: boolean;
  description?: string;
  unit?: string;
}

export interface ActionTypeDefinition {
  name: string;
  objectType: string;
  parameters: Record<string, PropertyDefinition>;
  description?: string;
  /** ABAC/RBAC gate evaluated on dry-run and commit. */
  policyCheck?: (context: Record<string, any>) => boolean;
  /** Optional precondition evaluated against the target object (may be null). */
  preCondition?: (obj: any) => boolean;
}

export interface LineageEdge {
  source: string; // Format: "objectType:id" or "objectType:id:property"
  target: string;
  type: 'source_to_object' | 'transformation' | 'object_to_consumer' | (string & {});
  timestamp?: number;
  metadata?: Record<string, string>;
}
