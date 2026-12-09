// Mineflayer sends old "player command" (entity_action) ids on 1.21.6+, e.g. 8 for "open elytra",
// which 1.21.11 doesn't have (it's start_fall_flying = 6). 6b6t can't decode that and kicks you
// ("Failed to decode packet 'serverbound/minecraft:player_command'"). This translates them.
const mcData = require('minecraft-data');

// pre-1.21.6 numeric ids and names -> what they mean
const LEGACY = {
  0: 'start_sneaking', 1: 'stop_sneaking', 2: 'leave_bed', 3: 'start_sprinting', 4: 'stop_sprinting',
  5: 'start_horse_jump', 6: 'stop_horse_jump', 7: 'open_horse_inventory', 8: 'start_elytra_flying'
};
// old name -> new name
const RENAME = {
  leave_bed: 'stop_sleeping',
  start_horse_jump: 'start_riding_jump',
  stop_horse_jump: 'stop_riding_jump',
  open_horse_inventory: 'open_inventory',
  open_vehicle_inventory: 'open_inventory',
  start_elytra_flying: 'start_fall_flying'
};

function allowedActions (version) {
  try {
    const t = mcData(version).protocol.play.toServer.types;
    const def = t.packet_entity_action || t.packet_player_command;
    const action = def[1].find(f => f.name === 'actionId');
    if (Array.isArray(action.type) && action.type[0] === 'mapper') return new Set(Object.values(action.type[1].mappings));
  } catch (_) {}
  return null; // plain numbers: old protocol, leave alone
}

function fixEntityAction (bot, version) {
  const allowed = allowedActions(version);
  if (!allowed) return;
  const client = bot._client;
  const write = client.write.bind(client);
  client.write = (name, params) => {
    if (name === 'entity_action' && params && params.actionId != null && !allowed.has(params.actionId)) {
      let a = params.actionId;
      if (typeof a === 'number') a = LEGACY[a];
      if (a && RENAME[a]) a = RENAME[a];
      if (!a || !allowed.has(a)) return; // e.g. sneaking: 1.21.6+ sends that as player_input instead
      params = { ...params, actionId: a };
    }
    return write(name, params);
  };
}

module.exports = { fixEntityAction, allowedActions };
