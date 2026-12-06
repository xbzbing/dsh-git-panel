/** Record every warning, error and uncaught exception for a page's lifetime. */
export function watchPageErrors(page, errors) {
  page.on('console', (message) => {
    const type = message.type()
    if (type === 'error' || type === 'warning') errors.push(`${type}: ${message.text()}`)
  })
  page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`))
}
