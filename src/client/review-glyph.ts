/**
 * The glyph every "review in Local changes" entry wears: the platform's own
 * "Local changes" tab mark when exported, a dedicated local files +/− mark
 * otherwise. Glyph exports and the optional review service are independent.
 * The toolbar and change-row menu share this binding in either case.
 */
import { IconFilesDiffOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import { ReviewFallbackIcon } from './icons.js'

export const REVIEW_GLYPH = IconFilesDiffOutlineRegular ?? ReviewFallbackIcon
