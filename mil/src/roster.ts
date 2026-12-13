import { COMMANDER_ROLES, type CommanderRole } from "./types.js";
import { exactKeys, MilError, requireCommanderId, requireObject, requireString } from "./validate.js";

export interface Commander {
  id: string;
  name: string;
  roles: CommanderRole[];
}

export interface Roster {
  commanders: Commander[];
}

export function parseRoster(input: unknown): Roster {
  const obj = requireObject(input, "roster");
  exactKeys(obj, ["commanders"], "roster");
  if (!Array.isArray(obj.commanders)) throw new MilError("commanders must be a list");
  if (obj.commanders.length > 200) throw new MilError("commanders has too many entries");
  const seen = new Set<string>();
  const commanders = obj.commanders.map((item, index) => {
    const row = requireObject(item, `commanders[${index}]`);
    exactKeys(row, ["id", "name", "roles"], `commanders[${index}]`);
    const id = requireCommanderId(row.id, `commanders[${index}].id`);
    if (seen.has(id)) throw new MilError(`duplicate commander ${id}`);
    seen.add(id);
    if (!Array.isArray(row.roles) || row.roles.length < 1 || row.roles.length > COMMANDER_ROLES.length) {
      throw new MilError(`commanders[${index}].roles must list at least one role`);
    }
    const roles: CommanderRole[] = [];
    for (const role of row.roles) {
      if (typeof role !== "string" || !(COMMANDER_ROLES as readonly string[]).includes(role)) {
        throw new MilError(`commanders[${index}].roles has an unknown role`);
      }
      if (!roles.includes(role as CommanderRole)) roles.push(role as CommanderRole);
    }
    return { id, name: requireString(row.name, `commanders[${index}].name`, 200), roles };
  });
  return { commanders };
}

/** Fail closed: an id that is not on the roster, or that lacks the role, cannot decide. */
export function requireRole(roster: Roster, commanderId: string, role: CommanderRole): Commander {
  const commander = roster.commanders.find((item) => item.id === commanderId);
  if (!commander) throw new MilError(`commander ${commanderId} is not on the roster`);
  if (!commander.roles.includes("command") && !commander.roles.includes(role)) {
    throw new MilError(`commander ${commanderId} does not hold the ${role} role`);
  }
  return commander;
}
