/** Plain consumer wording for pipeline stages. No adjectives, no specs. */

export interface PlainPhase {
  id: number;
  name: string;
}

export const PLAIN_PHASES: PlainPhase[] = [
  { id: 1, name: "Verification" },
  { id: 2, name: "Calibration" },
  { id: 3, name: "Analysis" },
  { id: 4, name: "Planning" },
  { id: 5, name: "Encoding" },
  { id: 6, name: "Checks" },
];

const STAGE_TO_PHASE: Record<string, number> = {
  INGEST: 1,
  PROBE: 1,
  INTEGRITY: 1,
  TIMELINE: 2,
  COLOR: 2,
  AUDIO: 2,
  SCENES: 3,
  COMPLEXITY: 3,
  THUMBNAILS: 3,
  SUBTITLES: 3,
  ENCODE_PLAN: 4,
  QUALITY_SEARCH: 4,
  VIDEO: 5,
  AUDIO_DELIVERY: 5,
  PACKAGE: 5,
  HLS: 5,
  TRICKPLAY: 5,
  MANIFESTS: 6,
  QC: 6,
  BROWSER_QUALIFICATION: 6,
  PUBLISH: 6,
  CLEANUP: 6,
};

export interface PlainStage {
  title: string;
  line: string;
}

const STAGE_PLAIN: Record<string, PlainStage> = {
  INGEST: { title: "Receiving file", line: "Copying the source file into the work area." },
  PROBE: { title: "Reading tracks", line: "Listing video, audio and subtitle tracks." },
  INTEGRITY: { title: "Checking file", line: "Verifying the file is not damaged." },
  TIMELINE: { title: "Syncing tracks", line: "Aligning video, audio and subtitles to one clock." },
  COLOR: { title: "Reading color", line: "Noting color settings to keep." },
  AUDIO: { title: "Reading audio", line: "Listing sound tracks and channels." },
  SCENES: { title: "Finding cuts", line: "Marking where scenes change for clean seeking." },
  COMPLEXITY: { title: "Scoring motion", line: "Giving fast scenes more data, calm scenes less." },
  THUMBNAILS: { title: "Making previews", line: "Building the images shown while scrubbing." },
  SUBTITLES: { title: "Preparing captions", line: "Converting subtitles to web format." },
  ENCODE_PLAN: { title: "Choosing levels", line: "Picking the 4 quality levels for this film." },
  QUALITY_SEARCH: { title: "Testing quality", line: "Testing 7 clips incl. action, judging the hardest one." },
  VIDEO: { title: "Encoding video", line: "Making the 4 play copies in order. This takes the longest." },
  AUDIO_DELIVERY: { title: "Encoding audio", line: "Making the sound copies." },
  PACKAGE: { title: "Cutting pieces", line: "Splitting streams into small play pieces." },
  HLS: { title: "Writing lists", line: "Writing the lists players read." },
  TRICKPLAY: { title: "Rewind index", line: "Indexing frames for smooth rewind." },
  MANIFESTS: { title: "Checking lists", line: "Verifying the play lists are correct." },
  QC: { title: "Final check", line: "Verifying picture, sound and captions." },
  BROWSER_QUALIFICATION: { title: "Test play", line: "Playing once in a test browser." },
  PUBLISH: { title: "Adding to library", line: "Putting the finished title on the shelf." },
  CLEANUP: { title: "Tidying up", line: "Removing the large files packaging already used." },
};

export function phaseForStage(stage: string): number {
  return STAGE_TO_PHASE[stage.toUpperCase()] ?? 1;
}

export function plainForStage(stage: string): PlainStage {
  return STAGE_PLAIN[stage.toUpperCase()] ?? { title: "Working", line: "Preparing this title." };
}

export type PhaseState = "done" | "current" | "waiting";

export function phaseStates(
  stageStatuses: Map<string, string>,
  currentStage: string | null,
): PhaseState[] {
  if (stageStatuses.size === 0) {
    const current = currentStage ? phaseForStage(currentStage) : 1;
    return PLAIN_PHASES.map((p) =>
      p.id < current ? "done" : p.id === current ? "current" : "waiting",
    );
  }
  const byPhase = new Map<number, string[]>();
  for (const [stage, status] of stageStatuses) {
    const phase = phaseForStage(stage);
    const list = byPhase.get(phase) ?? [];
    list.push(status);
    byPhase.set(phase, list);
  }
  return PLAIN_PHASES.map((p) => {
    const list = byPhase.get(p.id) ?? [];
    if (list.length > 0 && list.every((s) => s === "COMPLETED")) return "done";
    if (list.some((s) => s === "RUNNING" || s === "FAILED")) return "current";
    const earlierPending = PLAIN_PHASES.some(
      (q) =>
        q.id < p.id &&
        (byPhase.get(q.id) ?? []).some((s) => s !== "COMPLETED"),
    );
    if (!earlierPending && list.some((s) => s === "PENDING")) return "current";
    return "waiting";
  });
}
