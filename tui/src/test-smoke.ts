import assert from 'node:assert';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fetchJobs, fetchJobStages, fetchRenditions, fetchCounts, fetchRecentLogs } from './data/db.js';
import {
  parseProgressLine,
  extractLatestMetrics,
  formatDuration,
  formatBitrate,
  computeJobElapsedSeconds,
  formatJobElapsed,
} from './data/metrics.js';
import { detectServeAccess, LogWatcher } from './data/logs.js';
import { checkBackendHealth } from './data/api.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..', '..');
const DB_PATH = path.join(ROOT_DIR, 'backend', 'cinema', 'cinema.db');
const LOG_DIR = path.join(ROOT_DIR, 'backend', 'cinema', 'logs');

async function runSmokeTests() {
  console.log('🧪 Starting Hafflix Studio TUI Smoke Tests...');

  // 1. Database tests
  console.log('  Testing SQLite DatabaseSync read-only layer...');
  const jobs = fetchJobs(DB_PATH);
  assert(Array.isArray(jobs), 'fetchJobs must return array');
  assert(jobs.length > 0, 'Database should contain jobs');
  for (const job of jobs) {
    assert(job.lease_active === 0 || job.lease_active === 1);
    if (job.status !== 'RUNNING' || !job.claimed_by) assert.strictEqual(job.lease_active, 0);
  }
  console.log(`  ✔ Found ${jobs.length} jobs in database`);

  // Verify completed jobs have frozen stage elapsed time and never tick indefinitely
  const completedJobs = jobs.filter((j) => j.status === 'COMPLETED');
  for (const cj of completedJobs) {
    const elapsedSec = computeJobElapsedSeconds(cj);
    const elapsedStr = formatJobElapsed(cj);
    assert(elapsedSec !== null && elapsedSec > 0, `Completed job ${cj.title} must have elapsed seconds`);
    assert(elapsedStr !== '--', `Completed job ${cj.title} must have formatted elapsed string`);
    assert(!elapsedStr.includes('NaN'), `Elapsed string must not have NaN`);
    console.log(`  ✔ Completed job "${cj.title}" elapsed: ${elapsedStr} (${elapsedSec}s)`);
  }

  const activeJob = jobs.find((j) => j.status === 'RUNNING') || jobs[0];
  const stages = fetchJobStages(DB_PATH, activeJob.id);
  assert(Array.isArray(stages), 'fetchJobStages must return array');
  console.log(`  ✔ Found ${stages.length} stages for job ${activeJob.title}`);

  const counts = fetchCounts(DB_PATH);
  assert(counts.totalJobs > 0, 'Counts should include jobs');
  console.log(`  ✔ Counts: ${counts.totalJobs} jobs, ${counts.totalTitles} titles`);

  // 2. Metrics & Progress parser tests
  console.log('  Testing progress metrics parser...');
  const sampleLog = '[VIDEO] [2/4] H264 1920x1036: 56.0% | Time: 00:59:59.62 | Speed: 1.12x | 27.0 fps | 1,883 kbps Frame #86,392';
  const parsed = parseProgressLine(sampleLog);
  assert(parsed !== null, 'Should parse progress line');
  assert.strictEqual(parsed.rung_index, 2);
  assert.strictEqual(parsed.rendition_total, 4);
  assert.strictEqual(parsed.codec, 'H264');
  assert.strictEqual(parsed.width, 1920);
  assert.strictEqual(parsed.height, 1036);
  assert.strictEqual(parsed.speed, '1.12x');
  assert.strictEqual(parsed.fps, 27.0);
  assert.strictEqual(parsed.bitrate_kbps, 1883);
  assert.strictEqual(parsed.frame, 86392);
  console.log('  ✔ Progress parser matches real FFmpeg log line');

  // 3. Duration & Bitrate formatters
  assert.strictEqual(formatDuration(3665), '1h 01m');
  assert.strictEqual(formatDuration(45), '45s');
  assert.strictEqual(formatDuration(0), '--');
  assert.strictEqual(formatBitrate(1883), '1.88 Mbps');
  assert.strictEqual(formatBitrate(500), '500 kbps');

  // Test elapsed computation freeze on synthetic test jobs
  const queuedJob = {
    id: 'test-q',
    asset_id: null,
    asset_version_id: null,
    status: 'QUEUED' as const,
    current_stage: 'INGEST',
    progress_percent: 0,
    eta_seconds: null,
    error_message: null,
    claimed_by: null,
    created_at: new Date(Date.now() - 3600000).toISOString(),
    updated_at: new Date(Date.now() - 3600000).toISOString(),
    title: 'Queued Movie',
  };
  assert.strictEqual(formatJobElapsed(queuedJob), '--', 'Queued job should show -- elapsed');

  const completedJob = {
    id: 'test-done',
    asset_id: null,
    asset_version_id: null,
    status: 'COMPLETED' as const,
    current_stage: 'PUBLISH',
    progress_percent: 100,
    eta_seconds: null,
    stage_elapsed_seconds: 7320, // 2h 02m
    error_message: null,
    claimed_by: null,
    created_at: new Date(Date.now() - 86400000).toISOString(),
    updated_at: new Date(Date.now() - 43200000).toISOString(),
    title: 'Finished Movie',
  };
  assert.strictEqual(formatJobElapsed(completedJob), '2h 02m', 'Completed job must freeze at stage duration');
  console.log('  ✔ Formatters & Job Elapsed logic verified');

  // 4. Serve/tunnel detection (tolerant: stack may be down during smoke)
  console.log('  Testing tunnel & gateway detection...');
  const serveInfo = detectServeAccess();
  assert(serveInfo.localDevUrl.includes('3000'));
  console.log(`  ✔ Serve: tunnel=${serveInfo.tunnelStatus}, gateway=${serveInfo.gatewayUrl}`);

  // 5. Backend health check
  console.log('  Testing backend health check...');
  const health = await checkBackendHealth('http://127.0.0.1:8000');
  console.log(`  ✔ Backend healthz: ok=${health.ok}, latency=${health.latencyMs}ms`);

  // 6. Full poll sequence must never throw: a throwing tailer aborts the
  // whole tick before setData (this exact failure once blanked the board
  // while every layer beneath it was healthy).
  console.log('  Testing poll sequence integrity...');
  const watcher = new LogWatcher();
  const netEntries = watcher.tailNetworkLogs(LOG_DIR, 40);
  assert(Array.isArray(netEntries), 'tailNetworkLogs must return an entries array');
  const tunnelEntries = watcher.tailTunnelLog(LOG_DIR, 30);
  assert(Array.isArray(tunnelEntries), 'tailTunnelLog must return an entries array');
  console.log(`  ✔ Poll tails return arrays (net=${netEntries.length}, tunnel=${tunnelEntries.length})`);


  console.log('🎉 ALL SMOKE TESTS PASSED SUCCESSFULLY!');
}

runSmokeTests().catch((err) => {
  console.error('❌ Smoke tests failed:', err);
  process.exit(1);
});
