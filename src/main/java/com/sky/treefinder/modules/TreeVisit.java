package com.sky.treefinder.modules;

import com.sky.treefinder.SearchPath.Known;
import meteordevelopment.meteorclient.settings.IntSetting;
import meteordevelopment.meteorclient.settings.Setting;
import meteordevelopment.meteorclient.settings.SettingGroup;

/** Goes to every tree without setting homes, digging through roofs on the way down and back up. */
public class TreeVisit extends TreeTrip {
    private final SettingGroup sgVisit = settings.createGroup("Visit");

    private final Setting<Integer> waitSeconds = sgVisit.add(new IntSetting.Builder()
        .name("wait-seconds")
        .description("How long to stay at each tree before flying to the next one.")
        .defaultValue(10).range(0, 3600).sliderRange(0, 120)
        .build()
    );

    public TreeVisit() {
        super("tree-visit", "Flies to every Christmas tree with ElytraFly and digs through roofs to get down to it and back up. Sets no homes.", true);
    }

    @Override
    protected void atTree(Known tree, int ticksHere) {
        if (ticksHere == 1) info("At tree (highlight)%s(default), staying %s seconds.", tree.number(), waitSeconds.get());
        if (ticksHere >= waitSeconds.get() * 20) treeDone(tree);
    }

    @Override
    protected void printResult(int finished) {
        info("Finished: visited %s trees.", finished);
    }
}
