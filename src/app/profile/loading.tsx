'use client'

import { MainLayout } from '@/components/layout/MainLayout'
import { ProfileSkeleton } from '@/components/profile/ProfileSkeleton'

export default function Loading() {
  return (
    <MainLayout>
      <ProfileSkeleton />
    </MainLayout>
  )
}
