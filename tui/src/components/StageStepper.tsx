import React from 'react';
import { Box, Text } from 'ink';
import { Check, CheckCircle2, AlertCircle, Play, Sparkles } from './Icons.js';
import type { JobStage, ProcessingJob } from '../data/types.js';
import { ALL_STAGES, PHASES, STAGE_METADATA } from '../data/constants.js';

interface StageStepperProps {
  columns: number;
  job: ProcessingJob | null;
  stages: JobStage[];
}

export const StageStepper: React.FC<StageStepperProps> = ({ columns, job, stages }) => {
  if (!job) {
    return (
      <Box borderStyle="round" borderColor="#333333" paddingX={2} paddingY={1} width={columns}>
        <Text color="#737373">No active pipeline stages to display.</Text>
      </Box>
    );
  }

  const stageRecordMap = new Map<string, JobStage>();
  for (const s of stages) {
    stageRecordMap.set(s.stage.toUpperCase(), s);
  }

  const currentStageUpper = job.current_stage.toUpperCase();
  const currentIdx = ALL_STAGES.indexOf(currentStageUpper);
  const isJobCompleted = job.status === 'COMPLETED';

  // Responsive column count for stage cards
  const cols = columns >= 140 ? 3 : columns >= 95 ? 2 : 1;
  const colWidth = Math.floor((columns - 6) / cols);

  return (
    <Box flexDirection="column" borderStyle="round" borderColor="#333333" paddingX={1} width={columns}>
      {/* Header */}
      <Box justifyContent="space-between" width="100%">
        <Box gap={1} alignItems="center">
          <Sparkles color="redBright" />
          <Text color="white" bold>
            21-STAGE STUDIO MASTERING PIPELINE
          </Text>
          <Text color="#737373">
            · {job.title || 'Untitled Master'} ({job.status})
          </Text>
        </Box>
        <Text color="#A3A3A3">
          Overall Progress: <Text color="white" bold>{job.progress_percent.toFixed(1)}%</Text>
        </Text>
      </Box>

      {/* 6 Phases with their stages */}
      <Box flexDirection="column" marginTop={1}>
        {PHASES.map((phase) => {
          return (
            <Box key={phase.id} flexDirection="column" marginBottom={1}>
              {/* Phase Header */}
              <Box gap={1} alignItems="center">
                <Text color="redBright" bold>
                  PHASE {phase.id}:
                </Text>
                <Text color="white" bold>
                  {phase.name.toUpperCase()}
                </Text>
              </Box>

              {/* Stages Grid */}
              <Box flexDirection="row" flexWrap="wrap" width="100%">
                {phase.stages.map((stgName) => {
                  const meta = STAGE_METADATA[stgName];
                  const record = stageRecordMap.get(stgName);
                  const isCurrent = currentStageUpper === stgName;
                  const isPassed =
                    isJobCompleted ||
                    record?.status === 'COMPLETED' ||
                    (currentIdx > -1 && meta && meta.index < currentIdx);
                  const isFailed = record?.status === 'FAILED';
                  const stageProgress = record?.progress_percent ?? (isCurrent ? job.progress_percent : 0);

                  const stageNum = meta ? (meta.index < 9 ? `0${meta.index + 1}` : `${meta.index + 1}`) : '00';
                  const title = meta?.title || stgName;

                  return (
                    <Box
                      key={stgName}
                      width={colWidth}
                      borderStyle="single"
                      borderColor={isCurrent ? 'cyanBright' : isPassed ? '#2A2A2A' : '#1F1F1F'}
                      paddingX={1}
                      justifyContent="space-between"
                      alignItems="center"
                    >
                      <Box gap={1} alignItems="center">
                        <Text color="#737373">#{stageNum}</Text>
                        <Text color={isCurrent ? 'white' : isPassed ? '#C4C4C4' : '#666666'} bold={isCurrent}>
                          {title}
                        </Text>
                      </Box>

                      <Box gap={1} alignItems="center">
                        {isPassed && (
                          <Text color="greenBright" bold>
                            ✔ Done
                          </Text>
                        )}
                        {isCurrent && (
                          <Box gap={1} alignItems="center">
                            <Text color="cyanBright" bold>
                              ▶ {stageProgress.toFixed(0)}%
                            </Text>
                          </Box>
                        )}
                        {isFailed && (
                          <Text color="redBright" bold>
                            ▲ Failed
                          </Text>
                        )}
                        {!isPassed && !isCurrent && !isFailed && (
                          <Text color="#444444">
                            ○ Pending
                          </Text>
                        )}
                      </Box>
                    </Box>
                  );
                })}
              </Box>
            </Box>
          );
        })}
      </Box>
    </Box>
  );
};
