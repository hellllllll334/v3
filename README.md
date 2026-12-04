# Sky Builder (Meteor addon, Minecraft 1.21.11)

Prints Litematica schematics from inside your own client. When it runs out of a block it first builds everything else it has items for, then makes one trip to your supply chest: it checks what's in each shulker, unpacks the best ones (up to `shulkers-per-trip`), picks each box back up and puts it back.

## Mods you need (in `.minecraft/mods`)
- Fabric Loader for 1.21.11
- Meteor Client for 1.21.11
- **Sky Builder** (`sky-builder-x.x.x.jar`, built from this folder)
- Baritone for Meteor (optional, so it can walk by itself. Without it, stand near what's being built)

Litematica is optional. If it's installed, Sky Builder builds the placement you already have loaded in Litematica (the selected one, or the first enabled one), with its origin, rotation and mirror. Without it, put schematics in `.minecraft/schematics` and type the file name.

Supported formats: `.litematic`, `.schem` / `.schm` (WorldEdit / Sponge v2 and v3), and vanilla `.nbt` structure files. The format is detected from the file itself.

## Getting the .jar without Gradle (GitHub builds it for you)
1. Make a free account at github.com and click **New repository** (name it `sky-builder`, set it to Public or Private).
2. Click **uploading an existing file** and drag in **everything inside this folder**, including the `.github` folder. Then click **Commit changes**.
   - If the `.github` folder doesn't upload, create the file by hand: **Add file → Create new file**, name it `.github/workflows/dev_build.yml`, and paste in the contents of that file.
3. Open the **Actions** tab. A build runs on its own and takes about 3–5 minutes.
4. When it's green, go to **Releases → Sky Builder (latest build)** and download the `.jar`.
5. If it's red, open the failed run, copy the error and send it to me so I can fix it.

## Using it
1. In Meteor's GUI, open the **Sky Builder** category and the **sky-builder** module.
2. Either load the schematic in Litematica and place it where you want it (**use-litematica-placement** is on by default), or set **schematic** to your file name (for example `christmas.schem`, or just `christmas`) and set **origin** / turn on **origin-at-player**.
3. On start it scans the area and counts blocks that are already built, so it carries on where you left off.
4. Set **supply-chest** to the chest holding your shulkers, or just look at the chest (or a barrel / ender chest) when you turn the module on and it's set for you.
5. If you use Baritone, type `#allowBreak false` and `#allowPlace false` in chat once, so Baritone doesn't dig or bridge through your build. While Sky Builder runs, Baritone also turns your camera as it walks (its `freeLook` is switched off, and put back afterwards). Sky Builder still lets Baritone break snow and powder snow (it adds them to Baritone's `allowBreakAnyway` list).
6. Turn on Meteor's **AutoEat** so it eats apples while it builds.
7. **Elytra:** with **travel-mode = Elytra** (the default), wear an elytra and carry firework rockets. Trips longer than **elytra-min-distance** are flown at **cruise-height** above the build, and shorter ones are walked with Baritone. Each refill also tops up rockets and XP bottles from the shulkers. With **auto-mend** on, it throws XP bottles at its feet to repair a Mending elytra when it gets low.
8. Turn the module on. The module list shows its progress, for example `1520/8000 building`.

## Hover mode (default)
**travel-mode = Hover**: wear an elytra and have Meteor's ElytraFly installed. Sky Builder takes off once, then uses ElytraFly to fly to each spot and hover there while it places blocks, uses the supply chest, unpacks shulkers and picks them back up. No walking, so no snow, holes or edges to get stuck on. ElytraFly is set to Vanilla mode with no fireworks while it hovers, and all your ElytraFly settings are put back when Sky Builder turns off. If it can't take off (roof above you) it falls back to walking. Use **Walk** for Baritone only, or **Elytra** for Sky Builder's own rocket flight.

## Not trapping itself
- While building it stands on top of what's already built and places the layer below/next to its feet.
- It never places a block next to its feet or head if that would leave it no way out (no open side or 1-block step up); it moves and places that block from somewhere else.
- If it does end up boxed in, it breaks its way out toward where it's going (the blocks are rebuilt later).

## Dino Printer
With **use-dino-printer** on (default) and Dino Printer installed, Sky Builder switches Dino Printer on while it's building and lets it place the blocks of your Litematica placement. Sky Builder still does the flying, the shulker refills (printer off while it does), and moves on when the printer stops placing in a spot. Your printer is put back how it was when Sky Builder turns off. If the printer module isn't found, set **printer-module** to its name in Meteor; Sky Builder places blocks itself until then.

## Other useful settings
- Within reach it always places the **closest block first**.
- **nearest-first** (on): goes to the closest unfinished block it has the item for (up to 24 blocks away) instead of following the schematic's order, so it wanders less. 
- **use-everything-first** (on): uses up every block you're carrying before going to the chest; while a lower layer waits for blocks it keeps building the layers above. Turn off to finish each layer completely before moving up.
- **layer-by-layer** (off): when on, builds strictly one layer at a time from the bottom. Off = always the closest block, whatever layer. When the layer it's on needs blocks you don't have, it goes to the chest and takes the shulkers holding those blocks (and every block the build uses that's in them), finishes the layer, then moves up. Blocks that can't be placed or aren't in any shulker are skipped so it never stops for good.
- **edge-guard** (on): while walking it checks the ground ahead before every step and stops at any drop of 3+ blocks (unbuilt floors, holes, the edge of tall parts), like sneaking does. Only while Baritone is walking for Sky Builder, never when you walk yourself.
- **baritone-no-drops** (on): while it runs, Baritone won't drop more than 1 block, and no parkour jumps over gaps, so it doesn't fall into holes it can't climb out of. If it still gets stuck in a hole, it flies straight up out of it with the elytra.
- **max-distance** (1000): it refuses to start if the build is further than this, and never travels further. If you see "origin is 0, 0, 0" or "the build is ... blocks away", the Litematica placement wasn't found (save the schematic and place it in Litematica) or the origin setting is wrong.
- **debug-messages** (on): says in chat what step it's on. Turn off once everything works.
- **fix-broken-blocks** (on): re-checks finished blocks near you every second and rebuilds any that got broken.
- **break-wrong-blocks** (off): mines blocks sitting where the build needs something else. Never touches the supply chest.
- **start-at-chest** (on): on start it goes to the supply chest first, unpacks a shulker and builds with what was in it.
- **shulker-pick**: `First` (default) takes the first shulker in the chest that has any block the build uses and places what's in it; when that runs out it grabs the next one. `Best` takes the box that covers the most of what's still needed.
- Flying uses Sky Builder's own elytra autopilot (normal jump takeoff, rockets on long trips, glide down and drop onto the spot). If you have Meteor's ElytraFly on, it's switched off during Sky Builder's flights and back on afterwards.
- Snow layers and powder snow where the build goes are cleared automatically, and it jumps / re-paths / flies if Baritone gets stuck.
- **shulkers-per-trip** (1): how many boxes to unpack per chest trip.

## Why it doesn't lag
- The schematic loads on a background thread, so even huge builds don't freeze the game.
- Each tick it only looks up blocks within reach, rather than searching the whole schematic.
- Placements per tick are capped (1 per tick with rotate on, otherwise `blocks-per-tick`).
- Blocks it just placed aren't sent again while the server confirms them, which avoids packet spam and ghost blocks.
- Inventory clicks per tick are capped (`clicks-per-tick`), so 6b6t is less likely to kick it.
- There's no 3D rendering.

## Limits
- Elytra flight is simple autopilot (rockets plus pitch control), not pathfinding. Make sure the area above your build and chest is open sky. In the Nether or under a roof, use travel-mode Walk.
- Litematica sub-regions you've moved by hand inside a placement aren't followed. Only the main placement's origin, rotation and mirror are used.
- With air-place off, every block needs something next to it. Blocks it can't place get retried on later passes. After 3 passes it stops and tells you how many are left.
- Facing is best effort. Stairs (including upside-down), slabs (top and bottom), logs and pillars, doors, gates, beds and most "front-facing" blocks (furnaces, pumpkins, etc.) should come out right. Rails, redstone and anvils may need fixing by hand.
- Wrong blocks already sitting where the build goes are left alone unless **break-wrong-blocks** is on.
- Top slabs, upside-down stairs and log/pillar direction are placed correctly when there's a block to click on the right side.
