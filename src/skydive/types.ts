/**
 * Shared value types used across providers, deciders, capture and the brain.
 * Ported from walidboulanouar/freefall src/freefall/types.py (MIT).
 * Frame/DisplayGeometry already live in capture/types.ts; this module adds the
 * remaining values and the frame encoding helpers without duplicate names.
 */
import type { CaptureFrame } from './capture/types.js';

export interface Message {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

/** Optional function/tool description (the MVP drives models with line commands). */
export interface ToolSpec {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export type Frame = CaptureFrame;

export const FRAME_MIME = 'image/jpeg';

export function frameB64(frame: Pick<CaptureFrame, 'jpeg'>): string {
  return Buffer.from(frame.jpeg).toString('base64');
}

export function frameDataUrl(frame: Pick<CaptureFrame, 'jpeg'>): string {
  return `data:${FRAME_MIME};base64,${frameB64(frame)}`;
}
