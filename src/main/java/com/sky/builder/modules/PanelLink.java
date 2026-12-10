package com.sky.builder.modules;

import com.sky.builder.LitematicaBridge;
import com.sky.builder.PanelClient;
import com.sky.builder.SkyBuilderAddon;
import meteordevelopment.meteorclient.events.world.TickEvent;
import meteordevelopment.meteorclient.settings.BoolSetting;
import meteordevelopment.meteorclient.settings.IntSetting;
import meteordevelopment.meteorclient.settings.Setting;
import meteordevelopment.meteorclient.settings.SettingGroup;
import meteordevelopment.meteorclient.systems.modules.Module;
import meteordevelopment.orbit.EventHandler;
import net.minecraft.util.math.BlockPos;

import static com.sky.builder.PanelClient.q;

/**
 * Sends coords to the 6b6t Builder Panel on this PC:
 *  - your position every second (the panel shows it and can bring the bots to you)
 *  - your Litematica placement whenever it changes (becomes the bots' build)
 * Chests are set with the .panel command.
 */
public class PanelLink extends Module {
    private final SettingGroup sg = settings.getDefaultGroup();

    private final Setting<Integer> port = sg.add(new IntSetting.Builder()
        .name("panel-port")
        .description("Port of the Builder Panel on this PC. It's the number at the end of the panel's address (normally 4050).")
        .defaultValue(4050).range(1, 65535).sliderRange(4050, 4060)
        .build());

    private final Setting<Boolean> sendPosition = sg.add(new BoolSetting.Builder()
        .name("send-position")
        .description("Send where you are every second, so the panel shows it and its 'Bring bots to me' button works.")
        .defaultValue(true)
        .build());

    private final Setting<Boolean> sendPlacement = sg.add(new BoolSetting.Builder()
        .name("send-litematica-placement")
        .description("When you move, rotate or change your Litematica placement, send it to the panel as the bots' build.")
        .defaultValue(true)
        .build());

    private int ticks;
    private boolean posBusy, placementBusy, offlineWarned;
    private String lastPlacement;

    public PanelLink() {
        super(SkyBuilderAddon.CATEGORY, "panel-link", "Sends coords to your 6b6t Builder Panel: your position, your Litematica placement, and chests you set with .panel refill / .panel elytra.");
    }

    public int port() {
        return port.get();
    }

    @Override
    public void onActivate() {
        ticks = 0;
        lastPlacement = null;
        offlineWarned = false;
        PanelClient.send(port.get(), "{\"type\":\"hello\"}").whenComplete((reply, err) -> mc.execute(() -> {
            if (err != null || !PanelClient.ok(reply)) { offlineWarned = true; warning("Can't reach the Builder Panel on port %d. Is it open?", port.get()); return; }
            String v = PanelClient.field(reply, "version");
            info("Connected to Builder Panel%s.", v != null ? " v" + v : "");
        }));
    }

    @EventHandler
    private void onTick(TickEvent.Post event) {
        if (mc.player == null || mc.world == null) return;
        ticks++;

        if (sendPosition.get() && ticks % 20 == 0 && !posBusy) {
            posBusy = true;
            String json = "{\"type\":\"pos\",\"name\":" + q(mc.player.getName().getString())
                + ",\"x\":" + mc.player.getX() + ",\"y\":" + mc.player.getY() + ",\"z\":" + mc.player.getZ()
                + ",\"dim\":" + q(mc.world.getRegistryKey().getValue().toString()) + "}";
            PanelClient.send(port.get(), json).whenComplete((reply, err) -> mc.execute(() -> {
                posBusy = false;
                connection(err == null);
            }));
        }

        if (sendPlacement.get() && ticks % 40 == 5 && !placementBusy && LitematicaBridge.isInstalled()) {
            String json;
            try { json = placementJson(); } catch (ReflectiveOperationException | RuntimeException e) { json = null; }
            if (json == null || json.equals(lastPlacement)) return;
            placementBusy = true;
            String sent = json;
            PanelClient.send(port.get(), json).whenComplete((reply, err) -> mc.execute(() -> {
                placementBusy = false;
                connection(err == null);
                if (err != null) return; // panel closed: try again later
                lastPlacement = sent;
                String msg = PanelClient.field(reply, "message"), error = PanelClient.field(reply, "error");
                if (error != null) warning("Panel: %s", error);
                else if (msg != null) info("Panel: %s", msg);
            }));
        }
    }

    private void connection(boolean up) {
        if (!up && !offlineWarned) { offlineWarned = true; warning("Lost the Builder Panel on port %d. Is it still open?", port.get()); }
        else if (up && offlineWarned) { offlineWarned = false; info("Builder Panel connected."); }
    }

    /** The current Litematica placement as a message for the panel, or null if none is loaded. Client thread only. */
    public static String placementJson() throws ReflectiveOperationException {
        LitematicaBridge.Placement p = LitematicaBridge.current();
        if (p == null) return null;
        BlockPos o = p.origin();
        StringBuilder b = new StringBuilder("{\"type\":\"placement\"")
            .append(",\"name\":").append(q(p.name()))
            .append(",\"file\":").append(q(p.file().toAbsolutePath().toString()))
            .append(",\"origin\":{\"x\":").append(o.getX()).append(",\"y\":").append(o.getY()).append(",\"z\":").append(o.getZ()).append('}')
            .append(",\"rotation\":").append(q(p.rotation().name()))
            .append(",\"mirror\":").append(q(p.mirror().name()))
            .append(",\"subRegions\":{");
        boolean first = true;
        for (LitematicaBridge.SubRegion s : LitematicaBridge.subRegions()) {
            if (!first) b.append(',');
            first = false;
            b.append(q(s.name())).append(":{\"pos\":[").append(s.pos().getX()).append(',').append(s.pos().getY()).append(',').append(s.pos().getZ())
                .append("],\"rotation\":").append(q(s.rotation().name())).append(",\"mirror\":").append(q(s.mirror().name())).append('}');
        }
        return b.append("}}").toString();
    }
}
