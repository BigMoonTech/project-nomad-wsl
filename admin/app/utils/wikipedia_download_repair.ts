/**
 * Decides whether a Wikipedia selection stuck on "downloading" should be repaired.
 *
 * The selection row is only moved off "downloading" by the download job's own callbacks.
 * When the job disappears without running them (the worker stopped between finishing the
 * file and updating the row, a retry found the finished file and returned early, or the job
 * was removed from Redis), the selector shows "Downloading Wikipedia..." forever while the
 * downloads list is empty. This decides what the row should say instead, from what is on disk.
 *
 * Kept free of Adonis imports so the compiled unit suite can load it directly.
 */

export type WikipediaRepairAction = 'leave' | 'installed' | 'failed'

/** States in which the download job is still going to run or is running now. */
const LIVE_JOB_STATES = new Set(['active', 'waiting', 'delayed', 'prioritized', 'waiting-children'])

/**
 * A just-saved selection may not have its job queued yet (the row is saved before dispatch),
 * so a fresh row is never repaired.
 */
export const WIKIPEDIA_REPAIR_GRACE_MS = 2 * 60 * 1000

export function decideWikipediaDownloadRepair(input: {
  status: string
  /** BullMQ state of the download job for the selection's URL, or null when there is no job */
  jobState: string | null
  /** The finished .zim exists at its final path (only ever renamed there once complete) */
  finalFileExists: boolean
  /** When the selection row was last saved, in ms since epoch; null when unknown */
  updatedAtMs: number | null
  nowMs: number
}): WikipediaRepairAction {
  if (input.status !== 'downloading') return 'leave'
  if (input.jobState && LIVE_JOB_STATES.has(input.jobState)) return 'leave'
  if (input.updatedAtMs === null || input.nowMs - input.updatedAtMs < WIKIPEDIA_REPAIR_GRACE_MS) {
    return 'leave'
  }
  return input.finalFileExists ? 'installed' : 'failed'
}
