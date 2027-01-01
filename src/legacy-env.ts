/**
 * Legacy environment names. Before the 2027-01-01 rebrand the product was called Architect, and its
 * settings were ARCHITECT_*. Deployed Workers, shells and .env files may still set those names, so every
 * CONDUCTOR_* read falls back to the ARCHITECT_* variable of the same name when the new name is unset.
 * The CONDUCTOR_* value always wins when both are set.
 */
const NEW = "CONDUCTOR_";
const OLD = "ARCHITECT_";

const legacyName = (p: string | symbol): string | undefined =>
  typeof p === "string" && p.startsWith(NEW) ? OLD + p.slice(NEW.length) : undefined;

/** A view of `env` where an unset CONDUCTOR_* key reads the matching ARCHITECT_* key. */
export function withLegacyEnv<T extends object>(env: T): T {
  return new Proxy(env, {
    get(t, p, r) {
      const v = Reflect.get(t, p, r);
      const old = legacyName(p);
      if (v !== undefined || old === undefined) return v;
      return (t as Record<string, unknown>)[old];
    },
    has(t, p) {
      const old = legacyName(p);
      return Reflect.has(t, p) || (old !== undefined && Reflect.has(t, old));
    },
    getOwnPropertyDescriptor(t, p) {
      const d = Reflect.getOwnPropertyDescriptor(t, p);
      const old = legacyName(p);
      if (d || old === undefined) return d;
      const o = Reflect.getOwnPropertyDescriptor(t, old);
      return o ? { ...o, configurable: true } : undefined;
    },
  });
}

let installed = false;
/** Makes process.env fall back to ARCHITECT_* names. Safe to call more than once. */
export function installLegacyEnv(): void {
  if (installed) return;
  installed = true;
  process.env = withLegacyEnv(process.env);
}

installLegacyEnv();
