// Run against the isolated console demo with a Playwright Page.
module.exports = async function checkConsole(page) {
  page.setDefaultTimeout(5000)
  const click = (id) => page.locator('#' + id).click()
  await click('budgetTab')
  const field = page.locator('#globalDailyCalls')
  const original = await field.inputValue()
  const changed = original === '7' ? '8' : '7'
  await field.fill(changed)
  await click('lang')
  if ((await field.inputValue()) !== changed) throw Error('Draft lost on language switch')
  await click('saveLimits')
  await click('applyLimits')
  await page.locator('#limitConfirm').waitFor({state:'hidden'})
  await page.waitForFunction(() => !document.getElementById('undoLimits').disabled)
  if ((await field.inputValue()) !== changed) throw Error('Save failed')
  await click('undoLimits')
  await click('applyLimits')
  await page.waitForFunction(value => document.getElementById('globalDailyCalls').value === value, original)
  return { saved:changed, restored:original }
}
