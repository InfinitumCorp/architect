// Exposes the terminal view to the page's main script (which is not a module).
import { mountTerminal } from "./term-view.js";
import { readSse } from "./term-stream.js";
window.ArchitectTerm = { mount: mountTerminal, readSse };
