/** Join class names, skipping the empty entries conditional rendering leaves behind. */
export function cls(...names: Array<string | undefined>): string {
  return names.filter((name): name is string => name !== undefined && name !== '').join(' ')
}
