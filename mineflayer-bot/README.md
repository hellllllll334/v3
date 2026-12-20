# Sky Builder Panel (Mineflayer builder bots)

Run as many builder bots as you like from one page in your browser. Each bot logs in to 6b6t, hovers with an elytra (ElytraFly-style hover hack, no fireworks), builds its schematic bottom-up and refills from shulkers in a supply chest.

## Start
1. Unzip **Sky-Builder-Panel-exe.zip** and double-click **Sky-Builder-Panel.exe**. A black window opens (keep it open) and the panel opens in your browser at http://localhost:4040.
2. Click **+ Add bot** and fill in:
   - **Minecraft username / password**: the bot's cracked account (it sends `/login`, then walks through the spawn portals).
   - **Schematic**: click **Upload…** to add a `.schem`, `.schm`, `.litematic` or `.nbt` (they're kept in the `schematics` folder).
   - **Origin**: the Litematica placement origin of the build.
   - **Supply chest** with the shulkers, and optionally an **XP bottle chest**.
3. **Save settings**, then **Start**. The card shows its status, position and progress; the log shows everything it does.

Add one bot per account. Several bots can build the same schematic together: give them the same schematic and origin.

## Run it on a VPS (keeps going with your PC off)
On a Linux VPS (Ubuntu/Debian), log in as root and run:
```
curl -fsSL https://github.com/hellllllll334/v3/releases/download/builder-bot/install-vps.sh | bash
```
It installs the panel as a service (starts on boot, restarts if it crashes) and prints the address and a password. Open `https://YOUR-VPS-IP:4040` on your PC or phone and log in. The browser warns about the certificate the first time because it's self-made: choose Advanced, then Continue. Run the same command again to update. New password: `sky-builder-panel-password`. Logs: `journalctl -u sky-builder-panel -f`.

Windows VPS: unzip there and run `start-vps-mode.bat`.

To move your bots over: on your PC panel click **Export**, then on the VPS panel click **Import** and pick that file. It copies the bots, their logins and your schematics. The export file has the bot logins in it, so keep it private.

On the VPS, bots that were running start again by themselves after a restart or reboot.

## Many bots (like 19)
- **Start all** starts every bot 10 seconds apart so 6b6t doesn't throttle the joins. **Stop all** stops them all.
- Bots on the same schematic and origin split the build into strips (8 blocks wide) and each takes its own, then helps the others when its strips are done.
- Give each bot its own **proxy**: 6b6t limits how many accounts can join from one IP. **Proxies…** pastes a list and gives one to each bot that has none. **Test** checks a bot's proxy.
- RAM: roughly 1 GB per 5 bots, so 19 bots want a VPS with 4 GB or more. Lower **View distance** in More settings if it runs out.

## Proxies
Per bot: `socks5://user:pass@host:port`, `socks4://host:port`, `http://user:pass@host:port`, or `host:port:user:pass` (SOCKS5). Empty = the machine's own IP.

## Auto stash mode
Set **Refill from** to *Auto stash* and fill in **Stash center** (a block in the middle of your stash) and **Stash radius** (default 16, max 64). The bot then:
- finds every chest, trapped chest, barrel and placed shulker box in that area (it never takes from the build itself),
- reads what's inside the shulkers sitting in chests without opening them, and remembers what each container holds,
- works out what the next part of the build needs (bottom-up, as much as fits in its inventory) and goes only to the containers that have it,
- for a shulker in a chest: takes it out, puts it down, takes what it needs, breaks it, picks it up and puts it back in the same slot.

It looks for new containers every 10 minutes (setting). If the stash runs out of a block it says so in the log, builds what it can and checks again every minute. Chests need air above them to open, and there must be a free floor spot next to a chest to put a shulker down.

## Travel
**Travel** setting: *Auto* (default) elytra flies. A bot with no elytra walks to the supply chest or stash, takes one (plus spares) and then flies. *Elytra fly only* never walks; *Walk* never flies. Walking uses pathfinding that never digs, never pillars and never drops more than 2 blocks.

Long trips (over 16 blocks) are flown at **Elytra fly speed** (default 2 blocks/tick, 40 blocks/s), about 10 blocks above the destination, then it slows to hover speed to build. If 6b6t pulls the bot back it flies slower for a while and speeds up again on its own. It waits for chunks to load instead of flying blind.

## What each bot needs
- For hovering: an elytra (worn or in its inventory) and ideally a spare. Walking needs no elytra. Hovering wears the elytra down, so keep XP bottles in the XP chest or supply chest; it mends itself.
- Some food (apples are fine).

## How it builds
- Sneaks while placing, so it can place against chests, hoppers and scaffolding without opening them, and scaffolding goes exactly where the schematic says.
- Places each block against the side that makes it come out right: hoppers point into the block they're placed on, ladders and wall torches hang on the right wall, and double chests are joined by clicking their own other half (never the chest next door). A sideways hopper or wrongly joined chest doesn't count as done.
- Big builds (hundreds of thousands of blocks) are fine: bots building the same schematic share one copy of it.
- Bottom-up, using everything it carries before going back to the chest. It takes everything out of each shulker (setting), breaks the box, picks it up and puts it back.
- Blocks with nothing next to them wait until a neighbour is built (turn on Air place for floating builds).
- Skips blocks further than "Skip blocks further than" from the bot, and skips a block for a few minutes if it gets stuck on it.
- Reconnects after kicks and restarts.

## 6b6t verification
If 6b6t sends a verify link, the panel shows it (and opens it in your browser). Fill it in yourself; the bot keeps reconnecting and carries on once the account is verified.

## Saving
Bot cards save by themselves: settings a moment after you change them (you'll see "Saved ✓"), and progress plus the last 200 log lines every 30 seconds, on Start/Stop and when you close the window. A backup of the last save is kept as `panel.json.bak`. If you start the exe straight from inside the zip, everything is saved in `%APPDATA%\SkyBuilderPanel` instead, so it isn't lost (better: unzip first).

## Notes
- The panel only listens on this PC (localhost). Bot settings, including passwords, are saved in `panel.json` next to the exe, so don't share that file.
- An old `config.json` from the single-bot version is imported automatically the first time.
- Without the exe: install Node.js and run `start.bat`.
