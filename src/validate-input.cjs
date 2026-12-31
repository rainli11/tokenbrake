function validateInput(input) {
  if (!input || new TextEncoder().encode(JSON.stringify(input)).length > 60 * 1024)
    throw Error('预算输入超过 60 KiB。')
  for (const field of [
    'globalDailyCalls',
    'projectDailyCalls',
    'dailyObservedTokens',
    'dailyEstimatedUSD',
  ]) {
    const n = input[field]
    if (
      n != null &&
      (!(n > 0) ||
        !Number.isFinite(n) ||
        (field !== 'dailyEstimatedUSD' && !Number.isSafeInteger(n)))
    )
      throw Error('无效的预算上限。')
  }
  if (!Array.isArray(input.prices)) throw Error('价格表格式错误。')
  const names = new Set()
  for (const [name, values] of input.prices) {
    if (
      typeof name !== 'string' ||
      !name.trim() ||
      name.trim() !== name ||
      names.has(name) ||
      name.length > 256
    )
      throw Error('模型 ID 不能为空、重复或包含首尾空格。')
    if (
      !Array.isArray(values) ||
      values.length !== 4 ||
      !values.every((n) => Number.isFinite(n) && n >= 0)
    )
      throw Error('每个模型须填写四项非负单价。')
    names.add(name)
  }
  if (names.size > 200) throw Error('最多支持 200 个模型。')
  if (input.dailyEstimatedUSD && !names.size) throw Error('启用美元限额需要至少一个模型的单价。')
}
module.exports = validateInput
