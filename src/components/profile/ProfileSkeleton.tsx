const bone = 'bg-[var(--apple-tertiary-fill)] motion-safe:animate-pulse'

/** Loading shape for the Profile page. Used by both the route loader and the page itself. */
export function ProfileSkeleton() {
  return (
    <div className="space-y-8" role="status" aria-live="polite" aria-label="Loading profile">
      <div className="flex items-start gap-5 pb-6 border-b border-[var(--apple-separator)]">
        <div className={`w-14 h-14 rounded-[var(--apple-radius-lg)] shrink-0 ${bone}`} />
        <div className="space-y-2 pt-1">
          <div className={`h-7 w-36 rounded-lg ${bone}`} />
          <div className={`h-4 w-64 rounded-md ${bone}`} />
        </div>
      </div>
      <div className={`h-11 sm:h-10 w-full rounded-full ${bone}`} />
      <div className="rounded-[var(--apple-radius-lg)] border border-[var(--apple-separator)] bg-card p-6 space-y-5">
        <div className={`h-5 w-44 rounded ${bone}`} />
        <div className={`h-[120px] w-full rounded-[var(--apple-radius-md)] ${bone}`} />
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div className={`h-10 rounded-[var(--apple-radius-sm)] ${bone}`} />
          <div className={`h-10 rounded-[var(--apple-radius-sm)] ${bone}`} />
        </div>
      </div>
    </div>
  )
}
