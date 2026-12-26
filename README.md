# Steezorino

Twitch, Kick, YouTube and TikTok live chat in one window. Called Crosschat until version 1.3.

    npm install
    npm start        # run from source
    npm test         # unit tests
    npm run dist     # build the Windows installer into dist/ (on Windows)

- `src/main/connectors/` - one file per platform
- `src/main/accounts.js` - Twitch and Kick sign-in and sending
- `src/main/emotes.js` - 7TV, BetterTTV and FrankerFaceZ
- `src/main/dock.js` - the OBS dock (Settings > OBS dock has the steps)
- `src/ui/` - the window

## Releasing

Raise `version` in package.json and push to `main`. GitHub builds the installer,
publishes it as a release, and installed copies update themselves.

Kick and YouTube are read the way their own websites read chat, because neither
offers a simple public feed. If one stops working after a site change, its
connector file is the place to look.
