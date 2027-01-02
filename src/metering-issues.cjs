const missingPrice = 'model missing price'
const active = "(kind NOT IN ('model missing price','missing price model ID') OR ? = 1)"
const priceActive = (limits) => Number(Boolean(limits.dailyEstimatedUSD))
const relevant = (issue, limits) =>
  ![missingPrice, 'missing price model ID'].includes(issue.kind) || Boolean(priceActive(limits))
const count = (db, day, limits) =>
  db
    .prepare('SELECT count(*) AS n FROM issues WHERE day=? AND ' + active)
    .get(day, priceActive(limits)).n
function pricePolicy(db, limits) {
  return (
    limits.missingPricePolicy ??
    limits.meteringErrorPolicy ??
    db.prepare("SELECT v FROM meta WHERE k='legacyPricing'").get()?.v ??
    'warn'
  )
}
function blocks(issue, limits, db) {
  if (!relevant(issue, limits)) return false
  const policy = issue.kind === missingPrice ? pricePolicy(db, limits) : undefined
  return (policy ?? limits.meteringErrorPolicy) !== 'warn'
}
module.exports = { pricePolicy, blocks, missingPrice, active, priceActive, relevant, count }
