// Snapshot readers are lazy so disabled or lower-priority rules incur no SQL.
function decideAdmission(rules, snapshot) {
  const { current, limit, volume } = snapshot
  if (current && current.used >= limit + current.extra) return 'session'
  if (rules.globalDailyCalls && snapshot.globalCalls() >= rules.globalDailyCalls)
    return 'globalDailyCalls'
  if (rules.projectDailyCalls && snapshot.projectCalls() >= rules.projectDailyCalls)
    return 'projectDailyCalls'
  if (rules.burst && snapshot.burstReached()) return 'burst'
  if (rules.dailyObservedTokens && volume.tokens >= rules.dailyObservedTokens)
    return 'dailyObservedTokens'
  if (rules.dailyEstimatedUSD && volume.usd >= rules.dailyEstimatedUSD) return 'dailyEstimatedUSD'
}
module.exports = { decideAdmission }
