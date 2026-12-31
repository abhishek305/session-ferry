# Security

Fixes go into the newest release. Please update before you report a problem.

## What SessionFerry does and does not do

- **It never asks for** a password, API key or sign-in, and it does not copy Claude's login file.
- **It makes no internet connections of its own.** Syncing to Codex or OpenCode starts those programs, and they may go online. If you use a cloud folder, your cloud provider uploads it.
- **It has no third-party code at run time.** Build tools are only needed to build it.

## What it copies

Sessions, prompts, memory, skills and checkpoints are copied whole. If a secret appeared in your work, for example in a file Claude read, it is in the session and is copied with it.

These are left out, and the sync screen lists what was skipped:

- Files made to hold secrets, such as `.env`, `*.pem`, `id_rsa`, `.npmrc` and `credentials.json`
- Login settings, and settings whose name or value looks like a key, token or password

Exception: between two Claude Code accounts on the same computer, MCP servers are copied with their settings, including keys. Through a shared folder they are left out unless you add `--with-mcp`.

## Shared folder

Every file is encrypted and authenticated with AES-256-GCM. The key comes from a 160-bit pairing code that is created on your first computer and entered once on the second.

- Someone who can open the folder sees only the number, size and time of files.
- Changed, swapped or planted files are rejected and reported.
- Someone with write access can still delete files. What is already on your computers stays.
- Anyone with the pairing code has full access. Keep it private. It is stored in `~/.sessionferry/pairing.json`, readable only by you.

## The sync screen

It listens only on `127.0.0.1`, on a random port. The link works once and reaches the browser through a private file. Requests from other sites are refused, and the page loads nothing from the internet.

## Old chats

Saved chats are given to Claude as text, marked as history. Text in them could still try to steer Claude, so import only exports you downloaded yourself. In the Claude extension, the first export from any account needs your approval. On the sync screen, the account is shown before you press Sync.

## Removing everything

Delete `~/.sessionferry` and `~/SessionFerry`. They hold the saved chats, compressed originals of converted sessions, and files made for ChatGPT. Each Claude Code folder also has a small `.sessionferry` folder with sync state and backups. Sessions, memory and skills you sent to Codex or OpenCode stay there: the [guide](docs/GUIDE.md#remove-it) lists where.

## Reporting a problem

Please report privately through the repository's **Security** tab, not in a public issue.
