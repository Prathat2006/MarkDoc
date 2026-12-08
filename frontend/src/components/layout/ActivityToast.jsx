export default function ActivityToast({ activity }) {
  if (!activity) return null
  return (
    <div className={`activity-toast is-${activity.status}`} role="status" aria-live="polite">
      {['saving', 'exporting'].includes(activity.status) && <span className="loader" aria-hidden="true" />}
      <span>{activity.message}</span>
    </div>
  )
}
