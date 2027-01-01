import React, { useState, useEffect, useRef, useMemo } from 'react';
import { Box, Text, useWindowSize, useInput, useApp, useStdin } from 'ink';
import { TopBar } from './components/TopBar.js';
import { MetricsHUD } from './components/MetricsHUD.js';
import { StageStepper } from './components/StageStepper.js';
import { JobsTable } from './components/JobsTable.js';
import { DualConsole } from './components/DualConsole.js';
import { ServeView } from './components/ServeView.js';
import { RenditionLadderView } from './components/RenditionLadderView.js';
import { ConfirmModal } from './components/ConfirmModal.js';
import { HelpModal } from './components/HelpModal.js';
import { Footer } from './components/Footer.js';

import type {
  FunnelLogEntry,
  ProcessingJob,
  JobStage,
  VideoRendition,
  JobLog,
  NetworkLogEntry,
  ServeInfo,
  SystemHealth,
  TelemetryMetrics,
} from './data/types.js';

import {
  fetchJobs,
  fetchJobStages,
  fetchRenditions,
  fetchRecentLogs,
  fetchCounts,
  clearDbError,
  getLastDbError,
} from './data/db.js';
import { LogWatcher, detectServeAccess } from './data/logs.js';
import { adminUrl, playerUrl } from './data/lan.js';
import { extractLatestMetrics } from './data/metrics.js';
import {
  checkBackendHealth,
  retryJob,
  copyToClipboard,
  openInBrowser,
  checkWorkerRunning,
  restartFunnel,
} from './data/api.js';

interface AppProps {
  dbPath: string;
  backendUrl: string;
  logDir: string;
  onExit: (code: number) => void;
}

interface DashboardState {
  jobs: ProcessingJob[];
  stages: JobStage[];
  renditions: VideoRendition[];
  workerLogs: JobLog[];
  networkLogs: NetworkLogEntry[];
  funnelLogs: FunnelLogEntry[];
  metrics: TelemetryMetrics;
  health: SystemHealth;
  publicInfo: ServeInfo;
  dbError: string | null;
}

export const App: React.FC<AppProps> = ({ dbPath, backendUrl, logDir, onExit }) => {
  const { exit } = useApp();
  const { isRawModeSupported } = useStdin();
  const { columns, rows } = useWindowSize();

  const safeRows = rows || (process.stdout?.rows ?? 30);
  const safeColumns = columns || (process.stdout?.columns ?? 120);

  // Navigation & Modal State
  const [activeTab, setActiveTab] = useState<number>(1);
  const [selectedJobIndex, setSelectedJobIndex] = useState<number>(0);
  const [confirmStopOpen, setConfirmStopOpen] = useState<boolean>(false);
  const [helpOpen, setHelpOpen] = useState<boolean>(false);
  const [isPaused, setIsPaused] = useState<boolean>(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [copiedFeedback, setCopiedFeedback] = useState<boolean>(false);
  const [activeConsolePane, setActiveConsolePane] = useState<'worker' | 'network'>('worker');

  // Single unified atomic data state to guarantee exactly ONE render per poll tick
  const [data, setData] = useState<DashboardState>({
    jobs: [],
    stages: [],
    renditions: [],
    workerLogs: [],
    networkLogs: [],
    funnelLogs: [],
    metrics: {},
    dbError: null,
    health: {
      backendOk: false,
      backendLatencyMs: null,
      workerActive: false,
      dbOk: false,
      totalJobs: 0,
      runningJobs: 0,
      completedJobs: 0,
      failedJobs: 0,
      totalTitles: 0,
    },
    publicInfo: {
      gatewayUrl: '',
      tunnelUrl: null,
      tunnelStatus: 'UNKNOWN',
      edgeProvider: 'Cloudflare',
      funnelUrl: null,
      funnelStatus: 'UNKNOWN',
      tailnet: null,
      nodeName: null,
      nodeOnline: false,
      localDevUrl: playerUrl(3000),
      adminUrl: adminUrl(3000),
      backendDocsUrl: 'http://127.0.0.1:8000/docs',
    },
  });

  const logWatcherRef = useRef<LogWatcher>(new LogWatcher());
  const selectedIndexRef = useRef<number>(0);
  selectedIndexRef.current = selectedJobIndex;
  // Overlap guard: health fetch alone can take 1.8s on a loaded box while
  // the tick is 1.5s. Without this, slow ticks stack and render out of
  // order (flicker bursts + wasted full-screen repaints).
  const pollInFlightRef = useRef<boolean>(false);

  const isPausedRef = useRef<boolean>(false);
  isPausedRef.current = isPaused;

  const dataRef = useRef<DashboardState>(data);
  dataRef.current = data;

  // Selected job for detail views
  const selectedJob = useMemo(() => {
    if (data.jobs.length === 0) return null;
    return data.jobs[selectedJobIndex] || data.jobs[0];
  }, [data.jobs, selectedJobIndex]);

  // Primary active running job (for top ticker)
  const activeRunningJob = useMemo(() => {
    return data.jobs.find((j) => j.status === 'RUNNING') || data.jobs[0] || null;
  }, [data.jobs]);

  // Unified single-pass polling loop
  const pollData = async () => {
    if (pollInFlightRef.current) return;
    pollInFlightRef.current = true;
    clearDbError();
    try {
      const freshJobs = fetchJobs(dbPath);
      const counts = fetchCounts(dbPath);

      // Auto-select running job on initial start
      if (freshJobs.length > 0 && selectedIndexRef.current === 0) {
        const runningIdx = freshJobs.findIndex((j) => j.status === 'RUNNING');
        if (runningIdx !== -1 && runningIdx !== selectedIndexRef.current) {
          setSelectedJobIndex(runningIdx);
          selectedIndexRef.current = runningIdx;
        }
      }

      const targetIdx = selectedIndexRef.current;
      const targetJob = freshJobs[targetIdx] || freshJobs[0] || null;

      let freshStages: JobStage[] = [];
      let freshRenditions: VideoRendition[] = [];
      let freshLogs: JobLog[] = dataRef.current.workerLogs;
      let freshMetrics: TelemetryMetrics = dataRef.current.metrics;

      if (targetJob) {
        freshStages = fetchJobStages(dbPath, targetJob.id);
        freshRenditions = fetchRenditions(dbPath, targetJob.asset_version_id);
        if (!isPausedRef.current) {
          freshLogs = fetchRecentLogs(dbPath, targetJob.id, 80);
          freshMetrics = extractLatestMetrics(freshLogs.filter(row => row.stage === targetJob.current_stage));
        }
      }

      let updatedNetLogs = dataRef.current.networkLogs;
      if (!isPausedRef.current) {
        const newNet = logWatcherRef.current.tailNetworkLogs(logDir, 40);
        if (newNet.length > 0) {
          updatedNetLogs = [...updatedNetLogs.slice(-100), ...newNet];
        }
      }

      // Funnel daemon log is tiny; always tail (pause only freezes consoles).
      const newFunnel = logWatcherRef.current.tailFunnelLog(logDir, 30);
      const updatedFunnelLogs = newFunnel.length > 0
        ? [...dataRef.current.funnelLogs.slice(-120), ...newFunnel]
        : dataRef.current.funnelLogs;

      const freshPublic = detectServeAccess();
      const [backendHealth, isWorkerUp] = await Promise.all([
        checkBackendHealth(backendUrl),
        Promise.resolve(checkWorkerRunning()),
      ]);

      const freshHealth: SystemHealth = {
        backendOk: backendHealth.ok,
        backendLatencyMs: backendHealth.latencyMs,
        // A standalone worker can own the current job outside the studio supervisor.
        workerActive: isWorkerUp || freshJobs.some(job => job.lease_active === 1),
        dbOk: true,
        totalJobs: counts.totalJobs,
        runningJobs: counts.runningJobs,
        completedJobs: counts.completedJobs,
        failedJobs: counts.failedJobs,
        totalTitles: counts.totalTitles,
      };

      // ATOMIC UPDATE: Single state update per interval tick -> ZERO intermediate renders
      setData({
        jobs: freshJobs,
        stages: freshStages,
        renditions: freshRenditions,
        workerLogs: freshLogs,
        networkLogs: updatedNetLogs,
        funnelLogs: updatedFunnelLogs,
        metrics: freshMetrics,
        health: freshHealth,
        publicInfo: freshPublic,
        dbError: getLastDbError(),
      });
    } catch {
      // Safe fallback
    } finally {
      pollInFlightRef.current = false;
    }
  };

  useEffect(() => {
    pollData();
    const interval = setInterval(pollData, 1500);
    return () => clearInterval(interval);
  }, [dbPath, backendUrl, logDir]);

  // Toast feedback timers
  useEffect(() => {
    if (statusMessage) {
      const timer = setTimeout(() => setStatusMessage(null), 3000);
      return () => clearTimeout(timer);
    }
  }, [statusMessage]);

  useEffect(() => {
    if (copiedFeedback) {
      const timer = setTimeout(() => setCopiedFeedback(false), 3000);
      return () => clearTimeout(timer);
    }
  }, [copiedFeedback]);

  // Keyboard navigation & controls
  useInput((input, key) => {
    // 1. Modals priority
    if (confirmStopOpen) {
      if (input === 'y' || input === 'Y') {
        setConfirmStopOpen(false);
        onExit(42);
        exit();
        return;
      }
      if (input === 'n' || input === 'N' || key.escape) {
        setConfirmStopOpen(false);
        return;
      }
      return;
    }

    if (helpOpen) {
      if (key.escape || input === 'h' || input === '?' || input === 'q') {
        setHelpOpen(false);
        return;
      }
      return;
    }

    // 2. Global Shortcuts
    if (input === 'q') {
      onExit(0);
      exit();
      return;
    }

    if (input === 's') {
      setConfirmStopOpen(true);
      return;
    }

    if (input === 'h' || input === '?') {
      setHelpOpen(true);
      return;
    }

    if (input === 'c') {
      const copyUrl = data.publicInfo.gatewayUrl || data.publicInfo.tunnelUrl || data.publicInfo.funnelUrl;
      if (copyUrl) {
        if (!copyToClipboard(copyUrl)) {
          setStatusMessage('Clipboard unavailable');
          return;
        }
        setCopiedFeedback(true);
        setStatusMessage('✔ Public URL copied to clipboard');
      } else {
        setStatusMessage('Gateway link not active yet');
      }
      return;
    }

    if (input === 't') {
      setStatusMessage('Requesting tunnel restart…');
      void restartFunnel().then(ok => setStatusMessage(ok ? 'Tunnel restarted, waiting for URL' : 'Tunnel restart failed'));
      return;
    }


    if (input === 'o') {
      openInBrowser(data.publicInfo.adminUrl);
      setStatusMessage(`✔ Opened ${data.publicInfo.adminUrl} in browser`);
      return;
    }

    if (input === 'm') {
      openInBrowser(data.publicInfo.localDevUrl);
      setStatusMessage(`✔ Opened ${data.publicInfo.localDevUrl} in browser`);
      return;
    }

    if (input === 'p') {
      setIsPaused((prev) => !prev);
      setStatusMessage(!isPaused ? '⏸ Logs paused' : '▶ Logs resumed');
      return;
    }

    if (input === 'r') {
      if (selectedJob && (selectedJob.status === 'FAILED' || selectedJob.status === 'CANCELLED')) {
        retryJob(backendUrl, selectedJob.id).then(({ ok, message }) => {
          setStatusMessage(ok ? `✔ ${message}` : `▲ ${message}`);
        });
      } else {
        setStatusMessage('Can only retry failed or cancelled jobs');
      }
      return;
    }

    // 3. Tab Switching (4 tabs: Overview, Pipeline+Rungs, Console, Serve)
    if (input === '1') { setActiveTab(1); return; }
    if (input === '2') { setActiveTab(2); return; }
    if (input === '3') { setActiveTab(3); return; }
    if (input === '4') { setActiveTab(4); return; }

    if (key.tab) {
      setActiveTab((prev) => (prev % 4) + 1);
      return;
    }

    // 4. Job Navigation
    if (key.downArrow || input === 'j') {
      if (data.jobs.length > 0) {
        setSelectedJobIndex((prev) => Math.min(data.jobs.length - 1, prev + 1));
      }
      return;
    }

    if (key.upArrow || input === 'k') {
      if (data.jobs.length > 0) {
        setSelectedJobIndex((prev) => Math.max(0, prev - 1));
      }
      return;
    }

    if (key.leftArrow || key.rightArrow) {
      setActiveConsolePane((prev) => (prev === 'worker' ? 'network' : 'worker'));
      return;
    }
  }, { isActive: Boolean(isRawModeSupported) });

  // ---------------------------------------------------------------------------
  // STRICT MATHEMATICAL HEIGHT BUDGET CALCULATION
  // TopBar = 5 lines (outer border 2, 3 content rows)
  // Footer = 3 lines (outer border 2, 1 content row)
  // Overhead = 8 lines
  // ---------------------------------------------------------------------------
  const topBarHeight = 5;
  const footerHeight = 3;
  const availableContentHeight = Math.max(6, safeRows - topBarHeight - footerHeight - 1);

  // Overview Tab Line Budgeting (HUD + queue + one-line serve link)
  const metricsHudHeight = 3; // 1 row HUD + 2 border lines
  const serveLineHeight = 1;
  const remainingForJobs = Math.max(4, availableContentHeight - metricsHudHeight - serveLineHeight);

  const isSmallTerminal = safeRows < 28;
  const maxJobsVisible = isSmallTerminal ? 1 : Math.max(1, Math.min(3, Math.floor(remainingForJobs / 4)));
  const jobsTableHeight = 4 + maxJobsVisible; // 2 border lines + 1 title line + 1 header line + maxJobs

  return (
    <Box flexDirection="column" width={safeColumns}>
      {/* 1. Top Bar (strictly 5 lines) */}
      <TopBar
        columns={safeColumns}
        activeJob={activeRunningJob}
        health={data.health}
        publicInfo={data.publicInfo}
        activeTab={activeTab}
      />

      {/* 2. Main Content Area */}
      {confirmStopOpen ? (
        <Box width={safeColumns} height={availableContentHeight} alignItems="center" justifyContent="center">
          <ConfirmModal columns={safeColumns} />
        </Box>
      ) : helpOpen ? (
        <Box width={safeColumns} height={availableContentHeight} alignItems="center" justifyContent="center">
          <HelpModal columns={safeColumns} />
        </Box>
      ) : (
        <Box flexDirection="column" width={safeColumns}>
          {activeTab === 1 && (
            // VIEW 1: Overview HUD + queue + one-line serve link
            // (consoles live on tab 3 — no more duplicated panes)
            <Box flexDirection="column" width={safeColumns}>
              {data.dbError && (
                <Box borderStyle="round" borderColor="redBright" paddingX={1} width={safeColumns}>
                  <Text color="redBright" bold>DB ERROR: {data.dbError}</Text>
                </Box>
              )}
              <MetricsHUD columns={safeColumns} job={selectedJob} metrics={data.metrics} />
              <JobsTable
                columns={safeColumns}
                jobs={data.jobs}
                selectedIndex={selectedJobIndex}
                maxRows={maxJobsVisible}
              />
              <Box width={safeColumns} paddingX={1}>
                <Text>
                  <Text color="#737373">Gateway: </Text>
                  <Text color={data.publicInfo.gatewayUrl ? 'cyanBright' : '#737373'} bold>
                    {data.publicInfo.gatewayUrl || 'gateway down'}
                  </Text>
                  <Text color="#555555">  (tab 4 for details · [c] copy · [t] restart)</Text>
                </Text>
              </Box>

            </Box>
          )}

          {activeTab === 2 && (
            // VIEW 2: Pipeline stepper + bitrate ladder (merged — the old
            // separate Renditions tab repeated the same job context)
            <Box flexDirection="column" width={safeColumns}>
              <StageStepper columns={safeColumns} job={selectedJob} stages={data.stages} />
              <RenditionLadderView columns={safeColumns} job={selectedJob} renditions={data.renditions} />
            </Box>
          )}

          {activeTab === 3 && (
            // VIEW 3: Worker telemetry, full width (network lives on tab 4)
            <Box flexDirection="column" width={safeColumns}>
              <DualConsole
                columns={safeColumns}
                rows={safeRows}
                workerLogs={data.workerLogs}
                networkLogs={data.networkLogs}
                isPaused={isPaused}
                activePane={activeConsolePane}
                only="worker"
                maxLines={Math.max(4, availableContentHeight - 3)}
              />
            </Box>
          )}

          {activeTab === 4 && (
            // VIEW 4: Serve status + network/access log, both full width.
            <Box flexDirection="column" width={safeColumns}>
              <ServeView
                columns={safeColumns}
                serve={data.publicInfo}
                funnelLogs={data.funnelLogs}
                copiedFeedback={copiedFeedback}
                maxLines={6}
              />
              <DualConsole
                columns={safeColumns}
                rows={safeRows}
                workerLogs={data.workerLogs}
                networkLogs={data.networkLogs}
                isPaused={isPaused}
                activePane="network"
                only="network"
                maxLines={Math.max(4, availableContentHeight - 21)}
              />
            </Box>
          )}
        </Box>
      )}

      {/* 3. Footer Command Bar (strictly 3 lines) */}
      <Footer columns={safeColumns} statusMessage={statusMessage} />
    </Box>
  );
};
