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

## Auto stash mode
Set **Refill from** to *Auto stash* and fill in **Stash center** (a block in the middle of your stash) and **Stash radius** (default 16, max 64). The bot then:
- finds every chest, trapped chest, barrel and placed shulker box in that area (it never takes from the build itself),
- reads what's inside the shulkers sitting in chests without opening them, and remembers what each container holds,
- works out what the next part of the build needs (bottom-up, as much as fits in its inventory) and goes only to the containers that have it,
- for a shulker in a chest: takes it out, puts it down, takes what it needs, breaks it, picks it up and puts it back in the same slot.

It looks for new containers every 10 minutes (setting). If the stash runs out of a block it says so in the log, builds what it can and checks again every minute. Chests need air above them to open, and there must be a free floor spot next to a chest to put a shulker down.

## Travel
**Travel** setting: *Auto* (default) hovers with an elytra if the bot has one and walks if it doesn't; or force *Walk* / *Elytra hover*. Walking uses pathfinding that never digs, never pillars and never drops more than 2 blocks.

## What each bot needs
- For hovering: an elytra (worn or in its inventory) and ideally a spare. Walking needs no elytra. Hovering wears the elytra down, so keep XP bottles in the XP chest or supply chest; it mends itself.
- Some food (apples are fine).

## How it builds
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
