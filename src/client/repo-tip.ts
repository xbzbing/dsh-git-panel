/** Repository-row facts as plain text for the platform's information tooltip. */
import type { RepoTipLine } from './repo-list.js'

export function repoTipText(lines: readonly RepoTipLine[]): string {
  return lines.map((line) => line.text).join('\n')
}
