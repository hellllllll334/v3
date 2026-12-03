// Minimal NBT reader (Java edition, big-endian) with no size limits, for huge schematics.
// Returns plain JS values: compounds -> objects, lists -> arrays, byte arrays -> Buffer,
// int arrays -> Int32Array, long arrays -> BigInt64Array, longs -> BigInt.
const zlib = require('zlib')

function readNbt (buf) {
  if (buf[0] === 0x1f && buf[1] === 0x8b) buf = zlib.gunzipSync(buf, { maxOutputLength: 2 ** 31 - 1 })
  let o = 0
  const u8 = () => buf.readUInt8(o++)
  const i16 = () => { const v = buf.readInt16BE(o); o += 2; return v }
  const u16 = () => { const v = buf.readUInt16BE(o); o += 2; return v }
  const i32 = () => { const v = buf.readInt32BE(o); o += 4; return v }
  const i64 = () => { const v = buf.readBigInt64BE(o); o += 8; return v }
  const str = () => { const n = u16(); const s = buf.toString('utf8', o, o + n); o += n; return s }

  function payload (type) {
    switch (type) {
      case 1: { const v = buf.readInt8(o); o += 1; return v }
      case 2: return i16()
      case 3: return i32()
      case 4: return i64()
      case 5: { const v = buf.readFloatBE(o); o += 4; return v }
      case 6: { const v = buf.readDoubleBE(o); o += 8; return v }
      case 7: { const n = i32(); const v = buf.subarray(o, o + n); o += n; return v }
      case 8: return str()
      case 9: {
        const t = u8(); const n = i32(); const arr = new Array(Math.max(0, n))
        for (let k = 0; k < n; k++) arr[k] = payload(t)
        return arr
      }
      case 10: {
        const obj = {}
        for (;;) {
          const t = u8()
          if (t === 0) return obj
          const name = str()
          obj[name] = payload(t)
        }
      }
      case 11: {
        const n = i32(); const arr = new Int32Array(n)
        for (let k = 0; k < n; k++) arr[k] = i32()
        return arr
      }
      case 12: {
        const n = i32(); const arr = new BigInt64Array(n)
        for (let k = 0; k < n; k++) arr[k] = i64()
        return arr
      }
      default: throw new Error(`bad NBT tag type ${type} at byte ${o}`)
    }
  }

  const rootType = u8()
  if (rootType !== 10) throw new Error('not an NBT file')
  str() // root name
  return payload(10)
}

module.exports = { readNbt }
