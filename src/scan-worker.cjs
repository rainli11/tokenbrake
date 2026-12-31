const { parentPort, workerData } = require('node:worker_threads')
const { audit } = require('./audit.cjs')
const signal = new Int32Array(workerData.signal)
audit(workerData.source, {
  ...workerData.options,
  progress(logs) {
    if (logs) Atomics.store(signal, 1, logs)
    if (Atomics.load(signal, 0)) throw Error('扫描已取消 / Scan cancelled')
  },
}).then(
  (result) => parentPort.postMessage({ result }),
  (e) => parentPort.postMessage({ error: e.message }),
)
