<div align="center">

<img src="build/icon.png" width="110" alt="Steezorino icon">

# Steezorino

**All your stream chats in one window.**<br>
Twitch, Kick, YouTube and TikTok, together. Free.

## [⬇️ Download for Windows](../../releases/latest/download/Steezorino-Windows.exe)

[🍎 Download for Mac](../../releases/latest/download/Steezorino-Mac.dmg)

<img src="build/steezorino-chat.png" width="760" alt="Steezorino showing Twitch, Kick, YouTube and TikTok chat in one list">

</div>

## How to install it on Windows

1. Click **Download for Windows** above.
2. Open the file you just downloaded. It is in your **Downloads** folder and is called **Steezorino-Windows**.
3. If a blue box says **"Windows protected your PC"**, click **More info**, then **Run anyway**.
4. Click **Next**, then **Install**, then **Finish**. Done!

> **Why the blue box?** Windows shows it for new apps from small makers who have not paid for a certificate. All of Steezorino's code is on this page, so anyone can check it.

## How to install it on a Mac

1. Click **Download for Mac** above and open the file.
2. Drag **Steezorino** into the **Applications** folder.
3. Open it. If your Mac blocks it, open **System Settings**, then **Privacy & Security**, scroll down and click **Open Anyway**.

## System requirements

| | Windows | Mac |
|---|---|---|
| **System** | Windows 10 or 11, 64-bit | macOS 13 (Ventura) or newer, Intel or Apple chip |
| **Memory** | 4 GB, 8 GB or more is better | 4 GB, 8 GB or more is better |
| **Free space** | 500 MB | 1 GB |
| **Internet** | Needed to load chat | Needed to load chat |

You do not need a gaming PC or a graphics card. Steezorino uses about 300 MB of memory while it is open, like a few browser tabs. On an older computer, turn on **Light mode** in **Settings**.

It does not run on phones, Chromebooks, Windows 7 or Windows 8.

## How to use it

1. Type the name of the channel you want to watch, next to Twitch, Kick, YouTube or TikTok. You can fill in one or all of them.
2. Click **Open chat**.

That's it. You do not need an account to read chat. To **send** messages on Twitch or Kick, click the gear at the top and sign in. It shows you each step.

## What it can do

- 💬 Shows every chat in one list, with an icon for where each message came from
- ✍️ Sends to Twitch and Kick at the same time
- 😀 Emote picker with 7TV, Twitch and Kick emotes and emojis. Point at any emote to see its name
- 🎬 **Clip that** makes a clip on Twitch and gives you the link. On Kick it opens the stream so you can clip it there
- 💜 Twitch subs show in purple, Kick subs in green, and bits, Kicks and Super Chats in orange, with matching marks beside the scrollbar
- 🌐 **Watching now:** with the browser extension, the chat follows the Twitch or Kick stream you have open. It can also replace the chat on Twitch and Kick themselves
- 🪟 Tabs, splits in any direction, pop-out windows and a see-through overlay
- ⌨️ The shortcuts and settings Chatterino users know, plus your own font, colors and hotkeys
- 🔨 Mod tools: delete messages, time out and ban, with a click or by typing commands like `/timeout`
- 📌 Pinned messages, badges and user cards. Streamers and mods can pin Twitch messages too
- 🎥 Fits inside OBS as a dock
- 🔄 Updates itself on Windows

## Questions

**Is it free?** Yes.

**Is it safe?** Your sign-ins stay on your own computer, locked by Windows or macOS. They are only ever sent to Twitch and Kick.

**Can I type in YouTube or TikTok chat?** You can read them in Steezorino. The reply button opens the chat in your browser, and you type there.

**How do I get the newest version?** On Windows it updates by itself. You can also open **Settings** and click **Check for updates**. On a Mac, the same button takes you to the download.

**How do I add the browser extension?** In Steezorino, click the gear, then **Browser extension**, and follow the four steps. It works in Chrome, Edge and Brave.

**Can I go back to an older version?** Yes. In Settings, click **About**, untick **Update by itself**, then get the one you want from [all versions](../../releases).

**Will it run on my computer?** Most likely. See [System requirements](#system-requirements).

**Something is broken?** [Tell us here](../../issues/new) and say what you were doing when it happened.

<details>
<summary>For programmers</summary>

    npm install
    npm start        # run from source
    npm test         # unit tests
    npm run dist     # build the Windows installer into dist/ (on Windows)

- `src/main/connectors/` - one file per platform
- `src/main/accounts.js` - Twitch and Kick sign-in and sending
- `src/main/commands.js` - slash commands
- `src/main/emotes.js`, `src/main/picker.js` - emotes and the emote tray
- `src/main/live.js` - who is live
- `src/main/popups.js` - pop-out windows and overlays
- `src/main/dock.js` - the OBS dock, and where the browser extension connects
- `extension/` - the browser extension
- `src/ui/` - the window (`settings.js`, `layout.js` for splits, `format.js` for times, hotkeys and filters)

Raise `version` in package.json and push to `main`. GitHub builds the app,
publishes it as a release, and installed copies update themselves.

Kick and YouTube are read the way their own websites read chat, because neither
offers a simple public feed. If one stops working after a site change, its
connector file is the place to look.

The layout, menus and shortcuts follow [Chatterino](https://github.com/Chatterino/chatterino2), a Twitch chat app. The code here is its own.

</details>
