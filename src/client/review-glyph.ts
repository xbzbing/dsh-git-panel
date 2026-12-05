/**
 * The glyph every "review in Local changes" entry wears: the platform's own
 * "Local changes" tab mark when the shell exports it, the quote guard on an
 * older shell (which also has no such tab). The diff toolbar button and the
 * change-row context menu share this one binding, so the two entry points
 * cannot drift into different pictures for the same destination.
 */
import { IconFilesDiffOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import { QuoteIcon } from './icons.js'

export const REVIEW_GLYPH = IconFilesDiffOutlineRegular ?? QuoteIcon
