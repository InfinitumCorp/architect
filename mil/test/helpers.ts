import { Ledger } from "../src/store.js";
import { ArchitectMil } from "../src/service.js";
import type { Roster } from "../src/roster.js";

export const NOW = "2026-12-13T06:30:00.000Z";

export function roster(): Roster {
  return {
    commanders: [
      { id: "cdr.example", name: "Example Commander", roles: ["command"] },
      { id: "cdr.approve", name: "Approver", roles: ["approve"] },
      { id: "cdr.release", name: "Releaser", roles: ["release"] },
      { id: "cdr.record", name: "Recorder", roles: ["record"] },
      { id: "cdr.close", name: "Closer", roles: ["close"] },
      { id: "cdr.revoke", name: "Revoker", roles: ["revoke"] },
    ],
  };
}

export function planBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "plan.example.1",
    title: "Example resupply and relay",
    objective: "Move supplies to the forward site and keep the relay system up.",
    approval: {
      commanderId: "cdr.example",
      at: "2026-12-13T06:00:00.000Z",
      authority: "order.example.1",
      statement: "I approve this plan for tasking.",
    },
    constraints: ["Stay inside the assigned route."],
    lines: [
      {
        id: "line.person",
        summary: "Stage the supply party",
        assetClass: "person",
        assignee: "person.dana",
        effect: "sustainment",
        instruction: "Prepare the supply party and wait for release.",
      },
      {
        id: "line.aircraft",
        summary: "Fly the supply leg",
        assetClass: "aircraft",
        assignee: "acft.hawk-1",
        effect: "movement",
        instruction: "When released, fly the planned supply leg and report arrival.",
      },
      {
        id: "line.system",
        summary: "Hold the relay",
        assetClass: "system",
        assignee: "sys.relay-1",
        effect: "communications",
        instruction: "Keep the relay available for the supply party.",
      },
    ],
    ...overrides,
  };
}

export function mil(options: { roster?: Roster; now?: () => string } = {}): ArchitectMil {
  let n = 0;
  return new ArchitectMil(Ledger.memory(), options.roster ?? roster(), {
    now: options.now ?? (() => NOW),
    ids: () => `id.${n++}`,
  });
}

export function step(to: string, n: number, commanderId = "cdr.example") {
  return {
    to,
    commanderId,
    authority: `auth.${n}`,
    statement: `I order ${to} for this task.`,
    at: `2026-12-13T08:00:0${n}.000Z`,
    id: `dec.step.${n}`,
  };
}
