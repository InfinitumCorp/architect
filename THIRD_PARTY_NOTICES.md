# Third-party notices

## CopilotKit / OpenBot — MIT License

SCALVS's agent capabilities inside Architect (bots, conversations/teams, routines, memory,
skills, learning, connections/MCP, the computer, approvals, activity/audit, model choice and
custom agents) are **adapted from** the open-source OpenBot project by CopilotKit, used under
the MIT License:

- Source: https://github.com/CopilotKit/OpenBot
- License: MIT — Copyright (c) 2026 CopilotKit

The capability model (the shape of bots, schedules, memory, skills, learning, connections,
computers, approvals, audit events, agents and model connections) is grounded in OpenBot's
public API contract (`api/openapi/*.yaml` in that repository). Architect re-implements these
capabilities in its own TypeScript engine and house style; it does **not** vendor OpenBot's
application, desktop (Tauri), mobile/Android, or UI code, and does **not** use OpenBot's visual
design or skins (OpenDuet, OpenDots, OpenFuse). All SCALVS and Infinitum branding is Infinitum's
own.

The MIT License text, as published by CopilotKit, is reproduced below for the adapted portions.

```
MIT License

Copyright (c) 2026 CopilotKit

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
