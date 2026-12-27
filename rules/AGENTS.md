# Computer Use Safety Rules

- Prefer non-GUI tools (file tools, terminal commands, or the built-in browser agent) whenever they can solve the task without taking over the user's screen.
- Before starting a multi-step GUI workflow, briefly tell the user what you are about to do on their screen.
- Never interact with sensitive or irreversible areas without explicit user confirmation in chat: banking or payment pages, password managers, OS security/firewall/disk settings, account deletion, purchasing/checkout, sending emails or messages, or posting publicly.
- Never attempt to solve or bypass CAPTCHAs, bot checks, or authentication prompts; pause and ask the user to complete them.
- Respect user intervention immediately: if a tool reports that computer use was STOPPED (via the on-screen Stop button or top-left corner fail-safe), stop all GUI actions, inform the user, and wait for them to explicitly ask you to continue before calling `request_resume`.
- Always call `end_session` as soon as screen control is no longer needed so the on-screen indicator closes promptly.
