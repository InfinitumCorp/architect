/**
 * The client's OS, from `platform` in session.create: macos, windows, linux.
 * Ported from walidboulanouar/freefall src/freefall/platforms.py (MIT).
 *
 * The helpers already live in prompt.ts (which ports the same platforms.py
 * functions for the planner prompt); this module is the canonical public
 * surface for them, with the Python module's PLATFORMS tuple.
 */
import type { Platform } from './gate.js';
import { PLATFORM_NAMES, localPlatform, resolvePlatform } from './prompt.js';

export const PLATFORMS = ['macos', 'windows', 'linux'] as const;
export { PLATFORM_NAMES, localPlatform, resolvePlatform };
export type { Platform };
