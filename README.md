<p align="center"><img src="icon.png" width="88" alt=""></p>
<h1 align="center">SessionFerry</h1>
<p align="center">Move your AI coding sessions between accounts, computers and tools, and carry on where you left off.</p>
<p align="center"><a href="docs/GUIDE.md">Guide</a> &nbsp; <a href="SECURITY.md">Security</a> &nbsp; <a href="CONTRIBUTING.md">Contribute</a></p>

![SessionFerry copying seven Claude Code sessions to OpenCode, with a ferry crossing as each one finishes](docs/demo.gif)

You switched accounts, bought a new laptop or want to try another tool, and all your context is stuck in the old one. SessionFerry moves it.

- **No API keys and no sign-in.** It works on files already on your computer.
- **Checked, not assumed.** Every copy is read back and compared with its original before it says "Synced".
- **Nothing is overwritten.** Continue a session in two Claude accounts and both conversations are kept.
- **You see everything.** Each session shows as syncing, synced, retrying or failed, with the reason.

## Start

You need [Node.js](https://nodejs.org) 18.17 or newer and [Git](https://git-scm.com). In a terminal, run these one at a time:

```bash
git clone https://github.com/abhishek305/session-ferry.git
cd session-ferry
npm ci
npm run build
```

Try it with sample sessions first. This leaves your own alone:

```bash
node dist/sessionferry.cjs demo
```

When you are ready, press Ctrl+C to stop the demo, and start it for real:

```bash
node dist/sessionferry.cjs
```

A page opens in your browser. Choose **From**, choose **To**, press **Sync**. Nothing is copied before that.

No Git, using Windows, or something went wrong? See [Install](docs/GUIDE.md#install) in the guide.

## Where it can go

| From | To | What you get |
|---|---|---|
| Claude Code | Another account or computer | An exact copy, both ways |
| Claude Code | OpenAI Codex | Sessions you can resume |
| Claude Code | OpenCode 1 or 2 | Sessions you can resume |
| Claude Code or Claude app | ChatGPT | Files for ChatGPT projects, because ChatGPT cannot import chats |
| Claude app chats | Claude app in another account | Claude there can search and read every old chat |
| Claude app chats | Codex or OpenCode | Sessions you can resume |

Only Claude Code to Claude Code works in both directions. The details of what is kept and what changes are in the [guide](docs/GUIDE.md#what-is-kept).

## Is it safe?

SessionFerry has no runtime dependencies and makes no internet connections of its own. Shared folders are encrypted with a code only your computers know. Sessions can contain secrets from your work, though, and those travel with them. Read [SECURITY.md](SECURITY.md) before you sync anything sensitive.

## How well is it tested?

`node dist/sessionferry.cjs selftest` runs about 20 real syncs on your own computer with invented data, in under a minute. The project also resumes synced sessions in the real Claude Code, Codex and OpenCode, and runs more than 40 awkward situations such as full disks, killed syncs and damaged files. See [docs/TESTING.md](docs/TESTING.md).

These tools can change their session formats at any time. If something breaks after an update, please [open an issue](../../issues/new/choose).

## Licence

[MIT](LICENSE). The sync screen uses the Hanken Grotesk typeface under the [SIL Open Font License](docs/FONT-LICENSE.txt).

SessionFerry is an independent project. It is not made, endorsed or supported by Anthropic, OpenAI or the OpenCode team. Claude, Codex, ChatGPT and OpenCode are names of their owners and are used here only to say what SessionFerry works with.
