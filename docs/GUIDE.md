# Guide

- [Install](#install)
- [Two Claude Code accounts on one computer](#two-claude-code-accounts-on-one-computer)
- [Two computers](#two-computers)
- [Codex and OpenCode](#codex-and-opencode)
- [ChatGPT](#chatgpt)
- [Claude app chats and projects](#claude-app-chats-and-projects)
- [What is kept](#what-is-kept)
- [Commands](#commands)
- [If something fails](#if-something-fails)
- [Remove it](#remove-it)

## Install

**Mac**

1. Install Node.js 18.17 or newer from [nodejs.org](https://nodejs.org).
2. Save `sessionferry.cjs` in Downloads.
3. Open Terminal and run:

   ```bash
   cd ~/Downloads
   node sessionferry.cjs
   ```

4. If macOS asks whether Terminal may open Downloads or a cloud folder, choose **Allow**.

**Windows and Linux:** the same, in PowerShell or your terminal.

**Without Node.js:** open `sessionferry.mcpb` in Claude Desktop to install it as an extension. Then ask Claude: "Open the sync screen".

## Two Claude Code accounts on one computer

Just switching logins? Your sessions stay where they are. Use `/login`, then `/resume`. You do not need SessionFerry.

To use two accounts side by side:

1. Choose **Claude Code**, then **Another Claude Code account**, and press **Sync**.
2. Start Claude Code in the second account and sign in once:

   ```bash
   CLAUDE_CONFIG_DIR=~/.claude-second claude
   ```

   In Windows PowerShell:

   ```powershell
   $env:CLAUDE_CONFIG_DIR="$HOME\.claude-second"; claude
   ```

3. Type `/resume` and pick a session.

Sync again whenever you switch, or tick **Sync again every minute**.

## Two computers

1. On the first computer, choose **Another computer** and a folder in Google Drive, Dropbox or iCloud. Press **Sync**.
2. Copy the pairing code it shows.
3. On the second computer, choose the same folder, enter the code and press **Sync**. You enter it once.

If your user name differs between computers, project folders inside your home folder are matched for you. For other locations, use `--map /old/path=/new/path`.

Close a session on one side before you continue it on the other. If you do continue it on both, both conversations are kept. Deleting a session on one side does not delete it on the other.

## Codex and OpenCode

Choose **OpenAI Codex** or **OpenCode** and press **Sync**. Then run `codex resume` or `opencode` in your project folder and pick a session.

- This is one-way. Work you do there does not come back to Claude.
- If a session continues in Claude, the next sync updates it. If you had also continued it in the other tool, the new version arrives as a separate session.
- Your `CLAUDE.md`, memory, skills and commands come along. Files you already have there are not replaced.
- For MCP servers and hooks in Codex, use Codex's own `/import`.

## ChatGPT

ChatGPT has no way to import chats as chats. SessionFerry writes one folder per project in `~/SessionFerry/ChatGPT`, each with a **READ ME FIRST** file that lists the steps.

If you use the Codex view in the ChatGPT desktop app, sync to **OpenAI Codex** instead.

## Claude app chats and projects

[Anthropic does not support moving data between personal accounts](https://support.claude.com/en/articles/9450526-export-your-claude-data), so old chats do not appear in the new sidebar. Instead, Claude in the new account can search and read all of them.

1. In the old account, on the web or in Claude Desktop, open **Settings > Privacy > Export data**. Save the file from the email in Downloads. It does not matter if Safari unzips it.
2. In Claude Desktop, sign in to the new account and open `sessionferry.mcpb` to install it.
3. Ask Claude about an old chat. The first time, it asks whether to add the export.

To rebuild projects in the new sidebar, ask Claude to "make a rebuild kit".

Moving into a Team or Enterprise workspace with the same email? Use [Anthropic's own migration](https://support.claude.com/en/articles/9267400) instead.

Any MCP client can use the same history:

```bash
codex mcp add sessionferry -- node /full/path/to/sessionferry.cjs mcp
```

## What is kept

| | Another Claude Code | Codex | OpenCode | ChatGPT files |
|---|---|---|---|---|
| Messages, in order | Exact | Yes | Yes | Yes |
| Tool calls and results | Exact | Yes [1] | Yes | Yes |
| Images you sent, and images in results | Exact | Yes | Yes | In a separate folder |
| Claude's visible reasoning | Exact | In the file, not sent to the model [2] | Yes | Yes |
| Branches left by rewinding | Exact | Separate sessions | Separate sessions | Yes |
| Attached PDFs, sub-agent logs | Exact | Original kept [3] | Original kept [3] | Original kept [3] |
| Memory, skills, commands | Exact | Yes, as skills | Yes | No |
| Instructions | Exact [4] | Added to `AGENTS.md` | OpenCode reads `CLAUDE.md` itself | From the project's `CLAUDE.md` |
| MCP servers | Yes [5] | No, use `/import` | No | No |
| Plugins | Names listed, reinstall them | No | No | No |
| Your Claude login | Never | Never | Never | Never |

1. Codex shortens any single result over about 48 KB when it sends it to the model. The file keeps all of it.
2. OpenAI's models accept only their own signed reasoning.
3. A compressed copy of each original is saved in `~/.sessionferry/originals`.
4. If both accounts already had a different `CLAUDE.md`, each keeps its own.
5. Between accounts on one computer, with any keys in their settings. Through a shared folder, only if you add `--with-mcp`.

Anthropic's app export leaves out original uploads, artifacts, and Office or PDF files Claude made. SessionFerry lists each attached file that is missing.

## Commands

Everything works without the page too. `node sessionferry.cjs --help` lists every command.

```bash
node sessionferry.cjs to codex
node sessionferry.cjs to opencode
node sessionferry.cjs to chatgpt
node sessionferry.cjs sync --account ~/.claude-second --watch
node sessionferry.cjs sync --folder "~/Dropbox/SessionFerry"
```

Add `--dry-run` to `sync` to see what would happen first. Claude Code deletes sessions after 30 days by default. `node sessionferry.cjs keep` makes it keep them for 10 years.

## If something fails

Each failed item is tried three times, then shows its reason. Fix the cause and press **Retry**. What already synced is not copied again.

| You see | Do this |
|---|---|
| Not installed on this computer | Install Codex or OpenCode, then return to the page |
| It is being used right now | Close that session, then retry |
| Pairing code needed | Enter the code shown on your first computer |
| Files have not arrived in this folder yet | Wait for the cloud drive to finish, then retry |
| Not allowed to open your Downloads folder | On a Mac: System Settings, Privacy & Security, Files and Folders |
| The copy does not match the original | Please open an issue. The original is untouched |

Still stuck? Run `node sessionferry.cjs selftest` and include its output in an [issue](../../../issues/new/choose). It contains no personal data.

## Remove it

Delete the program and these folders:

- `~/.sessionferry`: saved chats, compressed originals, sync records and the pairing code
- `~/SessionFerry`: files made for ChatGPT and the rebuild kit
- `.sessionferry` inside each Claude Code folder: sync state and backups

What you synced stays in the other tool. If you also want to remove the notes and skills that came along:

- Codex: `claude-memory` and your Claude skills in `~/.agents/skills`, and the marked SessionFerry block in `~/.codex/AGENTS.md`
- OpenCode: `claude-memory`, `commands` and `agents` in `~/.config/opencode`, and the same block in its `AGENTS.md`
