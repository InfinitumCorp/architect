// Exposes the terminal view to the page's main script (which is not a module).
import { mountTerminal } from "./term-view.js";
window.ArchitectTerm = { mount: mountTerminal };
