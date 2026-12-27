<div align="center">

<img src="docs/banner.png" alt="ServerMCP" width="100%">

<br><br>

[![Download](https://img.shields.io/github/v/release/Kaenzy/ServerMCP?style=for-the-badge&label=Download&color=7C86FF&labelColor=15171A)](https://github.com/Kaenzy/ServerMCP/releases/latest)
[![License](https://img.shields.io/badge/License-MIT--0-7C86FF?style=for-the-badge&labelColor=15171A)](LICENSE)

</div>

Let your AI set up your Discord server. No bot.

## Install

Paste this into your AI app (Claude Code, Codex, OpenCode...):

```
Set up https://github.com/Kaenzy/ServerMCP for me. Install Vencord from source, unzip ServerMCP.zip from the latest release into src/userplugins, then build and inject Vencord. Add serverMcp/server/index.mjs to yourself as an MCP server (run it with node). Tell me when to restart Discord.
```

<details>
<summary>Or do it yourself</summary>

1. Install Vencord [from source](https://docs.vencord.dev/installing/)
2. Unzip [`ServerMCP.zip`](https://github.com/Kaenzy/ServerMCP/releases/latest) into `Vencord/src/userplugins`
3. Run `pnpm build` and `pnpm inject`, then restart Discord
4. Add this command to your AI app as an MCP server:

```
node "C:\path\to\Vencord\src\userplugins\serverMcp\server\index.mjs"
```

</details>

Then ask for a server and press **Allow** in Discord.

## What it does

**Build** · roles, channels, categories, permissions<br>
**Rules** · AutoMod, rules screening, onboarding<br>
**Look** · server icon, emojis, welcome screen, embeds

## Safety

- Only works on servers you own
- You allow every new AI session in Discord
- Deleting asks you first
- Can't read DMs or other people's messages, or kick and ban

> [!WARNING]
> Client mods and automating your account are against Discord's rules. Use it at your own risk.
