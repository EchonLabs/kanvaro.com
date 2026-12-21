/** Tests for sprint-team-sync (uses raw collection inserts for minimal fixtures). */
import mongoose from 'mongoose'
import { Sprint } from '@/models/Sprint'
import { Standup } from '@/models/Standup'
import { Task } from '@/models/Task'
import { useMongo } from '@/lib/standup/__tests__/helpers/mongo'
import {
  isSprintInOrgProject,
  syncSprintTeamFromTasks,
  syncSprintTeamMembers
} from '@/lib/sprint-team-sync'

const oid = () => new mongoose.Types.ObjectId()
const ids = (values: unknown[] | undefined) => (values ?? []).map(String).sort()

async function insertSprint(fields: Record<string, unknown>) {
  const _id = oid()
  await Sprint.collection.insertOne({ _id, status: 'active', teamMembers: [], ...fields })
  return _id
}

let standupDay = 0
async function insertStandup(fields: Record<string, unknown>) {
  const _id = oid()
  const standupDate = new Date(Date.UTC(2026, 0, 1 + standupDay++))
  await Standup.collection.insertOne({ _id, status: 'Scheduled', standupDate, expectedAttendees: [], ...fields })
  return _id
}

async function insertTask(fields: Record<string, unknown>) {
  const _id = oid()
  await Task.collection.insertOne({ _id, project: oid(), taskNumber: 1, assignedTo: [], subtasks: [], ...fields })
  return _id
}

async function teamOf(sprintId: mongoose.Types.ObjectId) {
  const sprint = await Sprint.collection.findOne({ _id: sprintId })
  return ids(sprint?.teamMembers)
}

async function attendeesOf(standupId: mongoose.Types.ObjectId) {
  const standup = await Standup.collection.findOne({ _id: standupId })
  return ids(standup?.expectedAttendees)
}

describe('sprint-team-sync', () => {
  useMongo()

  const orgA = oid()
  const orgB = oid()
  const projectA = oid()

  describe('syncSprintTeamFromTasks', () => {
    it('adds task, subtask and nested subtask assignees to the sprint and upcoming stand-ups', async () => {
      const [alice, bob, carol] = [oid(), oid(), oid()]
      const sprint = await insertSprint({ organization: orgA, project: projectA })
      const scheduled = await insertStandup({ sprint, organization: orgA, status: 'Scheduled' })
      const ready = await insertStandup({ sprint, organization: orgA, status: 'Ready' })
      const started = await insertStandup({ sprint, organization: orgA, status: 'In_Progress' })
      const task = await insertTask({
        organization: orgA,
        sprint,
        assignedTo: [{ user: alice }],
        subtasks: [{ assignedTo: bob, subtasks: [{ assignedTo: carol }] }]
      })

      await syncSprintTeamFromTasks([task], orgA)

      const expected = ids([alice, bob, carol])
      expect(await teamOf(sprint)).toEqual(expected)
      expect(await attendeesOf(scheduled)).toEqual(expected)
      expect(await attendeesOf(ready)).toEqual(expected)
      // A stand-up already under way keeps its attendee list.
      expect(await attendeesOf(started)).toEqual([])
    })

    it('does not duplicate members already on the sprint team', async () => {
      const alice = oid()
      const sprint = await insertSprint({ organization: orgA, project: projectA, teamMembers: [alice] })
      const task = await insertTask({ organization: orgA, sprint, assignedTo: [{ user: alice }] })

      await syncSprintTeamFromTasks([task], orgA)

      expect(await teamOf(sprint)).toEqual(ids([alice]))
    })

    it('leaves completed and cancelled sprints and their stand-ups unchanged', async () => {
      for (const status of ['completed', 'cancelled']) {
        const sprint = await insertSprint({ organization: orgA, project: projectA, status })
        const standup = await insertStandup({ sprint, organization: orgA })
        const task = await insertTask({ organization: orgA, sprint, assignedTo: [{ user: oid() }] })

        await syncSprintTeamFromTasks([task], orgA)

        expect(await teamOf(sprint)).toEqual([])
        expect(await attendeesOf(standup)).toEqual([])
      }
    })

    it('ignores tasks outside the caller organization', async () => {
      const sprint = await insertSprint({ organization: orgB, project: oid() })
      const foreignTask = await insertTask({ organization: orgB, sprint, assignedTo: [{ user: oid() }] })

      await syncSprintTeamFromTasks([foreignTask], orgA)

      expect(await teamOf(sprint)).toEqual([])
    })

    it('does not write to another organization\'s sprint a task points at', async () => {
      const foreignSprint = await insertSprint({ organization: orgB, project: oid() })
      const foreignStandup = await insertStandup({ sprint: foreignSprint, organization: orgB })
      const task = await insertTask({ organization: orgA, sprint: foreignSprint, assignedTo: [{ user: oid() }] })

      await syncSprintTeamFromTasks([task], orgA)

      expect(await teamOf(foreignSprint)).toEqual([])
      expect(await attendeesOf(foreignStandup)).toEqual([])
    })

    it('groups tasks by sprint', async () => {
      const [alice, bob] = [oid(), oid()]
      const sprint1 = await insertSprint({ organization: orgA, project: projectA })
      const sprint2 = await insertSprint({ organization: orgA, project: projectA })
      const t1 = await insertTask({ organization: orgA, sprint: sprint1, assignedTo: [{ user: alice }] })
      const t2 = await insertTask({ organization: orgA, sprint: sprint2, assignedTo: [{ user: bob }] })

      await syncSprintTeamFromTasks([t1, t2], orgA)

      expect(await teamOf(sprint1)).toEqual(ids([alice]))
      expect(await teamOf(sprint2)).toEqual(ids([bob]))
    })

    it('does nothing for tasks with no sprint or no assignees', async () => {
      const sprint = await insertSprint({ organization: orgA, project: projectA })
      const noSprint = await insertTask({ organization: orgA, sprint: null, assignedTo: [{ user: oid() }] })
      const unassigned = await insertTask({ organization: orgA, sprint })

      await syncSprintTeamFromTasks([noSprint, unassigned], orgA)
      await syncSprintTeamFromTasks([], orgA)

      expect(await teamOf(sprint)).toEqual([])
    })
  })

  describe('syncSprintTeamMembers', () => {
    it('is a no-op when the sprint belongs to another organization', async () => {
      const sprint = await insertSprint({ organization: orgB, project: oid() })
      const standup = await insertStandup({ sprint, organization: orgB })

      await syncSprintTeamMembers(String(sprint), [oid()], orgA)

      expect(await teamOf(sprint)).toEqual([])
      expect(await attendeesOf(standup)).toEqual([])
    })

    it('ignores invalid member ids', async () => {
      const alice = oid()
      const sprint = await insertSprint({ organization: orgA, project: projectA })

      await syncSprintTeamMembers(String(sprint), ['not-an-id', '', alice], orgA)

      expect(await teamOf(sprint)).toEqual(ids([alice]))
    })
  })

  describe('isSprintInOrgProject', () => {
    it('accepts a sprint in the same organization and project only', async () => {
      const sprint = String(await insertSprint({ organization: orgA, project: projectA }))

      expect(await isSprintInOrgProject(sprint, orgA, projectA)).toBe(true)
      expect(await isSprintInOrgProject(sprint, orgB, projectA)).toBe(false)
      expect(await isSprintInOrgProject(sprint, orgA, oid())).toBe(false)
      expect(await isSprintInOrgProject('not-an-id', orgA, projectA)).toBe(false)
    })
  })
})
