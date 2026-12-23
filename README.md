# Sky Tree Finder

Meteor addon for Minecraft 1.21.11. Elytra-flies over the area within 10,000 blocks of spawn on 6b6t and shows a pop-up when it finds a Christmas tree.

- Module: `tree-finder` (category Sky Tree Finder)
- `.treescan` shows what the detector sees around you. Use it next to a real tree to tune the Detection settings.
- Module: `tree-homes` flies to every Overworld tree on its list with Meteor's ElytraFly, lands, and runs `/sethome tree1`, `tree2`... Trees that are finished go in its `done` setting, so it carries on where it stopped.
- Module: `tree-visit` makes the same trip without setting homes. It breaks through a roof above a tree to get down, waits there, and breaks back up on top.
