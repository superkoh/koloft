import type { JSX } from 'react'
import { CronJobsDialog } from './CronJobsDialog'
import { closeScheduledJobs, useJobsDialog } from './state'

export function JobsDialog(): JSX.Element | null {
  const { wsPath, jobId, editing } = useJobsDialog()
  if (!wsPath) return null
  return (
    <CronJobsDialog
      key={`${wsPath}\n${jobId ?? ''}\n${editing ? 'edit' : ''}`}
      wsPath={wsPath}
      initialJobId={jobId}
      editAtOnce={editing}
      onClose={closeScheduledJobs}
    />
  )
}
