/**
 * Backfills `estimationUnit` on stand-up settings and poker sessions saved
 * before the field existed: `story_points` for settings and points-deck
 * sessions, `hours` for sessions voted on the hours deck (that deck has no
 * points reading, and `resolveEstimationSetup` always pairs it with hours).
 *
 * Optional. The app already reads a missing unit this way
 * (`storedProjectEstimationUnit` / `storedSessionEstimationUnit` in
 * src/lib/standup/estimates.ts), so deploy order does not matter. This only
 * writes the meaning down, so the raw data says the same thing the app does.
 *
 *   node scripts/migrate-estimation-unit.js --dry-run   # count only
 *   node scripts/migrate-estimation-unit.js             # write
 *
 * Idempotent: a second run matches nothing.
 *
 * Written against the driver rather than the Mongoose models on purpose (see
 * rebuild-debt-summaries.js): the models' defaults would hide the very
 * records this needs to find.
 */
const mongoose = require('mongoose')
const fs = require('fs')
const path = require('path')

const MISSING = { estimationUnit: { $exists: false } }

// Each step: which documents, and the unit they meant.
const STEPS = [
  { collection: 'projectstandupsettings', filter: MISSING, unit: 'story_points' },
  { collection: 'pokersessions', filter: { ...MISSING, deckType: 'hours' }, unit: 'hours' },
  { collection: 'pokersessions', filter: { ...MISSING, deckType: { $ne: 'hours' } }, unit: 'story_points' }
]

function databaseUri() {
  if (process.env.MONGODB_URI) return process.env.MONGODB_URI
  const config = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'config.json'), 'utf8'))
  return config.database.uri
}

async function main() {
  const dryRun = process.argv.includes('--dry-run')

  await mongoose.connect(databaseUri())
  const db = mongoose.connection.db

  try {
    for (const { collection: name, filter, unit } of STEPS) {
      const collection = db.collection(name)
      if (dryRun) {
        const count = await collection.countDocuments(filter)
        console.log(`[dry-run] ${name}: ${count} document(s) would get ${unit}`)
        continue
      }
      const result = await collection.updateMany(filter, { $set: { estimationUnit: unit } })
      console.log(`${name}: matched ${result.matchedCount}, set ${unit} on ${result.modifiedCount}`)
    }
  } finally {
    await mongoose.disconnect()
  }
}

main().catch((error) => {
  console.error('Estimation unit migration failed:', error)
  process.exit(1)
})
