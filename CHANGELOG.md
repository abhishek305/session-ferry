# Changelog

The format follows [Keep a Changelog](https://keepachangelog.com), and versions follow [Semantic Versioning](https://semver.org).

## [Unreleased]

- Fixed: a new account folder inside the other one was accepted when a folder above it was a link, for example a linked `~/.claude`
- Fixed: on Windows with Node 18, files in folders with very long paths could be left out without a message
- Setup steps that work from a clone
- Fixed: OpenCode 2.0.18 refused sessions that Claude had summarised

## [1.0.0]

First version.

- Two-way sync between Claude Code accounts and, through an encrypted shared folder, between computers
- Claude Code and Claude app history to OpenAI Codex, OpenCode 1 and 2, and ChatGPT project files
- Claude Desktop extension that searches and reads chats from an old account
- Sync screen with progress, automatic retries and a check of every copy
- `demo` and `selftest` commands
