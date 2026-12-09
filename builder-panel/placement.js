// Put schematic blocks in the world exactly where Litematica shows them.
// Port of Litematica's PositionUtils.getTransformedBlockPos / SchematicPlacingUtils:
//   world = origin + T_main(subRegionPos) + T_sub(T_main(posWithinRegion))
// where T = mirror first, then rotate (around the origin).
const { Vec3 } = require('vec3');

const ROTATIONS = ['NONE', 'CLOCKWISE_90', 'CLOCKWISE_180', 'COUNTERCLOCKWISE_90'];
const MIRRORS = ['NONE', 'LEFT_RIGHT', 'FRONT_BACK'];

function transformPos (p, mirror, rotation) {
  let x = p.x, y = p.y, z = p.z;
  if (mirror === 'LEFT_RIGHT') z = -z;
  else if (mirror === 'FRONT_BACK') x = -x;
  switch (rotation) {
    case 'CLOCKWISE_90': return new Vec3(-z, y, x);
    case 'COUNTERCLOCKWISE_90': return new Vec3(z, y, -x);
    case 'CLOCKWISE_180': return new Vec3(-x, y, -z);
    default: return new Vec3(x, y, z);
  }
}

// rotation steps clockwise
const STEPS = { NONE: 0, CLOCKWISE_90: 1, CLOCKWISE_180: 2, COUNTERCLOCKWISE_90: 3 };
const H = ['north', 'east', 'south', 'west'];

function rotFacing (f, steps) {
  const i = H.indexOf(f);
  return i < 0 ? f : H[(i + steps) % 4];
}
function mirFacing (f, mirror) {
  if (mirror === 'LEFT_RIGHT') return f === 'north' ? 'south' : f === 'south' ? 'north' : f;
  if (mirror === 'FRONT_BACK') return f === 'east' ? 'west' : f === 'west' ? 'east' : f;
  return f;
}

// turn the block's own state (facing, axis, rotation, ...) the same way
function transformProps (props, mirror, rotation) {
  if (!props) return props;
  const steps = STEPS[rotation] || 0;
  const out = { ...props };
  if (out.facing) out.facing = rotFacing(mirFacing(out.facing, mirror), steps);
  if (out.axis && steps % 2 === 1) out.axis = out.axis === 'x' ? 'z' : out.axis === 'z' ? 'x' : out.axis;
  if (out.rotation != null && !isNaN(Number(out.rotation))) {
    let r = Number(out.rotation);
    if (mirror === 'LEFT_RIGHT') r = (16 - r) % 16;
    else if (mirror === 'FRONT_BACK') r = (8 - r + 16) % 16;
    out.rotation = String((r + steps * 4) % 16);
  }
  if (mirror !== 'NONE' && out.shape) { // stairs corners flip left/right in a mirror
    out.shape = out.shape.replace(/left|right/, m => (m === 'left' ? 'right' : 'left'));
  }
  // fences, walls, glass panes: connection sides
  const sides = {};
  for (const d of H) if (out[d] != null) sides[d] = out[d];
  if (Object.keys(sides).length) {
    for (const d of H) delete out[d];
    for (const [d, v] of Object.entries(sides)) out[rotFacing(mirFacing(d, mirror), steps)] = v;
  }
  return out;
}

// opts: { origin:{x,y,z}, rotation, mirror, originMode:'litematica'|'corner', subRegions:{ name: {pos:[x,y,z], rotation, mirror} } }
function placeBlocks (schem, opts) {
  const origin = new Vec3(Number(opts.origin.x) || 0, Number(opts.origin.y) || 0, Number(opts.origin.z) || 0);
  const rot = ROTATIONS.includes(opts.rotation) ? opts.rotation : 'NONE';
  const mir = MIRRORS.includes(opts.mirror) ? opts.mirror : 'NONE';
  const subs = opts.subRegions || {};
  // "corner" mode: the typed position is the schematic's lowest corner (as before)
  const shift = opts.originMode === 'corner' && schem.cornerOffset ? schem.cornerOffset : new Vec3(0, 0, 0);
  return schem.blocks.map(b => {
    const region = schem.regions && schem.regions[b.region];
    const sub = subs[b.region];
    const regionPos = sub && Array.isArray(sub.pos) ? new Vec3(sub.pos[0], sub.pos[1], sub.pos[2]) : (region ? region.pos : new Vec3(0, 0, 0));
    const fileRegionPos = region ? region.pos : new Vec3(0, 0, 0);
    const local = b.local || (b.rel ? b.rel.minus(fileRegionPos) : b.pos);
    const subRot = sub && ROTATIONS.includes(sub.rotation) ? sub.rotation : 'NONE';
    const subMir = sub && MIRRORS.includes(sub.mirror) ? sub.mirror : 'NONE';
    const p = transformPos(transformPos(local, mir, rot), subMir, subRot)
      .plus(transformPos(regionPos.minus(shift), mir, rot))
      .plus(origin);
    let props = transformProps(b.props, mir, rot);
    if (subRot !== 'NONE' || subMir !== 'NONE') props = transformProps(props, subMir, subRot);
    return { pos: p, name: b.name, props };
  });
}

module.exports = { placeBlocks, transformPos, transformProps, ROTATIONS, MIRRORS };
