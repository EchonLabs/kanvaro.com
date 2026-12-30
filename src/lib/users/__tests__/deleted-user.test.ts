import { getDisplayName, normalizeDeletedUsers, resolveUserRef } from '../deleted-user'

describe('resolveUserRef', () => {
  it('returns a populated user unchanged', () => {
    const user = { _id: 'u1', firstName: 'Ada', lastName: 'Lovelace', email: 'ada@example.com' }
    expect(resolveUserRef(user)).toBe(user)
  })

  it('returns a deleted placeholder for null, keeping the stored id', () => {
    expect(resolveUserRef(null, 'abc123')).toEqual({
      _id: 'abc123',
      firstName: 'Deleted',
      lastName: 'user',
      email: '',
      deleted: true,
    })
  })

  it('uses a bare id string as the id', () => {
    expect(resolveUserRef('abc123')).toMatchObject({ _id: 'abc123', deleted: true })
  })

  it('falls back to a null id when nothing is known', () => {
    expect(resolveUserRef(undefined)).toMatchObject({ _id: null, deleted: true })
  })
})

describe('getDisplayName', () => {
  it('joins first and last name', () => {
    expect(getDisplayName({ firstName: 'Ada', lastName: 'Lovelace' })).toBe('Ada Lovelace')
  })

  it('falls back to email, then to the deleted label', () => {
    expect(getDisplayName({ email: 'ada@example.com' })).toBe('ada@example.com')
    expect(getDisplayName({})).toBe('Deleted user')
  })

  it('labels null and deleted users', () => {
    expect(getDisplayName(null)).toBe('Deleted user')
    expect(getDisplayName(resolveUserRef(null))).toBe('Deleted user')
    expect(getDisplayName(undefined, 'Unassigned')).toBe('Unassigned')
  })
})

describe('normalizeDeletedUsers', () => {
  it('replaces a null creator and leaves a present one alone', () => {
    const present = { _id: 'u1', firstName: 'Ada', lastName: 'L', email: 'a@b.c' }
    const rows = [{ createdBy: null }, { createdBy: present }]
    normalizeDeletedUsers(rows, ['createdBy'])
    expect(rows[0].createdBy).toMatchObject({ deleted: true })
    expect(rows[1].createdBy).toBe(present)
  })

  it('walks arrays for nested paths such as assignedTo.user', () => {
    const task = { assignedTo: [{ user: null, hourlyRate: 10 }, { user: { _id: 'u2', firstName: 'B' } }] }
    normalizeDeletedUsers(task, ['assignedTo.user'])
    expect(task.assignedTo[0]).toMatchObject({ hourlyRate: 10, user: { deleted: true } })
    expect(task.assignedTo[1].user).toMatchObject({ _id: 'u2' })
  })

  it('does not invent a user where the key is absent or the parent is missing', () => {
    const epicLess: any = { createdBy: null }
    normalizeDeletedUsers(epicLess, ['epic.createdBy'])
    expect(epicLess.epic).toBeUndefined()

    const unset: any = {}
    normalizeDeletedUsers(unset, ['createdBy'])
    expect('createdBy' in unset).toBe(false)
  })

  it('tolerates null and non-object input', () => {
    expect(normalizeDeletedUsers(null, ['createdBy'])).toBeNull()
    expect(normalizeDeletedUsers([null, 3] as any, ['createdBy'])).toEqual([null, 3])
  })
})
