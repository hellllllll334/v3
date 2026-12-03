# Sky Builder (Mineflayer)

A bot account that builds your schematic on 6b6t on its own. It hovers with an elytra (an ElytraFly-style hover hack: no fireworks), builds bottom-up, and refills from shulker boxes kept in a supply chest.

## Easiest: the .exe
Download **Sky-Builder-Mineflayer-exe.zip** from the repo's Releases ("Sky Builder bot (exe)"), unzip it, put your schematic in `schematics`, fill in `config.json` and double-click **Sky-Builder.exe**. No Node.js needed.

## Setup without the exe
1. Install **Node.js LTS** from https://nodejs.org.
2. Copy your schematic (for example `emberglen_6b6t.schem` from `.minecraft\schematics`) into the `schematics` folder.
3. Open `config.json` and set:
   - `username` / `password`: the bot's cracked account (it logs in with `/login`, then walks through the spawn portals).
   - `schematic`: the file name in the `schematics` folder.
   - `origin`: the Litematica placement origin. It's already set to your Santa's Workshop placement (-18174700, 85, 26407100).
   - `supplyChest`: the chest with the shulkers. It's already set to your chest (-18174478, 102, 26407310).
   - `xpChest`: a chest with loose **XP bottles** (and food). Put its coordinates here. When the bot drops below `xpRefillBelow` (16) bottles it flies there, takes bottles up to `xpReserve` (64) plus food if it's short, and goes back to building. Leave it at 0, 0, 0 if XP is kept in the supply chest instead.
4. Double-click **start.bat**. The first run installs Mineflayer (needs internet), then the bot connects.

## What the bot needs
- An **elytra worn or in its inventory** (a spare is a good idea). The hover burns elytra durability, so keep **XP bottles** in the chest; it mends itself with them.
- Some **food** (apples are fine); it eats when hungry.
- The supply chest full of shulkers with the build's blocks. It takes the first shulker, places it, takes **everything** out of it (set `takeEverything: false` to take only what the build uses plus XP, food and a spare elytra), breaks the shulker, picks it up and puts it back. Loose items in the chest are used too.

## How it builds
- Takes off once, then hovers about 2 blocks above where it's placing and flies in straight lines (higher when going far, so it comes in from above).
- Bottom-up, using everything it carries before going back to the chest.
- Places blocks in reach a few at a time; blocks with nothing next to them are left until a neighbour is built (`airPlace: true` if your build floats).
- Top slabs, upside-down stairs, log direction and facing blocks come out the right way.
- Reconnects on its own after a kick or restart and carries on.

## 6b6t verification
If 6b6t sends a verify link, the bot opens it in your browser. Fill it in yourself; the bot keeps trying to reconnect every minute and carries on once the account is verified.

## Console commands (type in the window)
`status`, `pause`, `start`, `reconnect`, `say <text>`, `quit`

## Settings worth knowing
- `stuckSeconds` (15): if it stands still or freezes on a block for this long (can't get there, can't place it), it skips that block and moves on. Skipped blocks are tried again after `skipStuckMinutes` (5).
- `hoverSpeed` (0.8 blocks/tick) and `hoverVerticalSpeed` (0.5): lower them if 6b6t pulls the bot back (rubberbands).
- `placeDelayMs` (80): raise it if it gets kicked for placing too fast.
- `maxDistance` (1000): blocks further than this from the bot are skipped (so it never flies off when the origin is wrong). When only far blocks are left it says how many it skipped and stops.
