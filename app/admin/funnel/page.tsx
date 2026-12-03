import { redirect } from 'next/navigation'
import { getSessionUser, getUserPermissions } from '@/lib/auth'
import FunnelClient from '@/components/admin/FunnelClient'

export const metadata = { title: 'Funnel · MAHO' }
export const dynamic = 'force-dynamic'

export default async function FunnelPage() {
  const user = await getSessionUser()
  if (!user) redirect('/login')

  // Who may correct a page's account: super-admins always, everybody else per
  // creator (the API checks again on every write).
  let editableCreatorIds: string[] | 'all' = 'all'
  if (!user.is_super_admin) {
    const perms = await getUserPermissions(user.id)
    if (perms.grantAllCreators) {
      editableCreatorIds = perms.allCreatorsPermissions.has('input_conversions') ? 'all' : []
    } else {
      editableCreatorIds = perms.visibleCreatorIds.filter(id => perms.permissions[id]?.has('input_conversions'))
    }
  }

  return <FunnelClient isSuperAdmin={!!user.is_super_admin} editableCreatorIds={editableCreatorIds} />
}
