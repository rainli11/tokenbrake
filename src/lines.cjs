const fs = require('node:fs')
const MAX_LINE = 8 * 1024 * 1024
// Retain at most one bounded record. Drain oversized records until the next LF.
async function* lines(file) {
  let parts = [],
    size = 0
  function append(piece) {
    size += piece.length
    if (size <= MAX_LINE) parts.push(piece)
    else parts = []
  }
  function finish() {
    const value =
      size > MAX_LINE
        ? null
        : parts.length === 1
          ? parts[0].toString()
          : Buffer.concat(parts, size).toString()
    parts = []
    size = 0
    return value
  }
  for await (const chunk of fs.createReadStream(file)) {
    let start = 0
    for (;;) {
      const end = chunk.indexOf(10, start)
      if (end < 0) break
      append(chunk.subarray(start, end))
      yield finish()
      start = end + 1
    }
    if (start < chunk.length) append(chunk.subarray(start))
  }
  if (size) yield finish()
}
module.exports = { lines, MAX_LINE }
