# Movie pipeline verification

> Historical snapshot. The [final report](pipeline-final-report.md) records subsequent fixes, current verification and remaining limits.

Apple M2 MacBook Air, 8 GB · six-stream local working tree

[Original investigation](film-pipeline-audit.md) · [Timeline of the existing release](film-segment-timeline.html)

**The existing video needs a new encode.** The local changes correct the keyframe schedule, frame comparisons and playback metadata. They leave the original and published v001 intact. All test encodes used temporary storage. The running server and live catalog were left alone.

## What changed the picture

The supplied 5,401,058,984-byte original matched the recorded SHA-256. It is 3840×2160, HEVC Main 10 at 24000/1001 fps. The file averages about 6.40 Mbps including audio. Re-encoding cannot recover texture already lost in this source.

At 01:45:49 I recreated both keyframe schedules from the same original frames with the same 5.692 Mbps HEVC request. These are isolated 72-frame comparisons, separate from the existing published segment.

| Schedule | Keyframes | Actual video Mbps | Standard VMAF | 4K VMAF | Guarded score |
| --- | ---: | ---: | ---: | ---: | ---: |
| Old restart formula | 72 | 5.261 | 89.88 | 93.47 | 89.38 |
| Corrected six-second phase | 2 | 4.562 | 94.31 | 96.80 | 94.31 |

The old expression counted every six-second boundary since the movie began each time a new chunk started. That forced a long sequence of keyframes. [The corrected command](../backend/app/encode/ffmpeg.py) uses just the phase within the six-second interval.

The scorer had a separate timing error. Matroska and MP4 rounded timestamps differently, allowing an adjacent frame to be used as the reference. The **same** HEVC encode at a 21.271 Mbps request scored 60.92 with timestamp matching and 96.45 with aligned frame ordinals. Rebasing timestamps after fractional seeks also prevented a duplicate opening frame. Retests of three-second windows at 01:27:30 and 00:56:15 scored 94.21 and 99.33. The older 45.67 value came from a different synthetic test.

## Six-stream results from the original movie

Two isolated runs used a 3.67-second stream copy from around 01:45:48 in
the input MKV with the original audio and a test subtitle. Each completed
all 22 stages and produced identical guarded scores. The entire checks
took 145.52 and 177.34 seconds respectively. These short runs are dominated
by measuring candidate encodes and verifying playback. They cannot predict
processing time for a feature.

| Output | HEVC score / target | H.264 score / target |
| --- | ---: | ---: |
| 720p | 94.30 / 92 | 95.44 / 92 |
| 1080p | 94.40 / 92 | 95.94 / 94 |
| 1440p | 95.10 / 92 | — |
| 2160p | 94.86 / 94 | — |

The player reported VideoToolboxVideoDecoder at widths 3840 for HEVC and
1920 for AVC. The packaged measurements cover three seconds. The excerpt
is too short to independently test unseen parts of the movie.

**Quality repair.** A separate two-chunk test at 01:45:49 requested 3 Mbps
for the first 4K chunk. It scored 90.88. Going straight to the 59.68 Mbps
ceiling scored 98.98. With the new intermediate request at 13.38 Mbps the
same window scored 96.19, clearing the target with a 77.6% lower requested
rate than the ceiling. This compares encoder requests, not file sizes.
All 120 frames survived concatenation with four sync frames.

## Local performance measurements

| Experiment on the original input | Observed result | Decision |
| --- | --- | --- |
| Two HEVC outputs, 720p and 1080p, 168 frames each | Serial 2.653 and 2.428 s. Paired 2.026 and 1.989 s. | Allow two concurrent HD encodes. Mean elapsed time fell 21% in this sample. |
| 4K to 1080p AVC, 120 frames, 10 Mbps | Warm runs took 1.06 s each. Standard VMAF was 97.21 with Lanczos and 94.05 with scale_vt, against a common Lanczos reference. | Keep Lanczos for delivery and hardware scaling for analysis and previews. |

The scaler comparison measures agreement with the delivery reference.
It does not establish a universal perceptual advantage. The pipeline
applies no temperature-based speed limit. Above 1080p the media engine
runs one encode at a time. No full-film speedup has been established.

## Repair and operator controls

- Interrupted chunked encodes can reuse completed chunks with matching input,
  timing, settings and file signatures. Staged package inventories detect
  missing or altered fragments. Recovery leaves the published version alone.
- The worker maps same-layout languages by track order, verifies each audio
  output before replacing it, and keeps stereo companions at 48 kHz.
- Scrub previews use sampled sharpness, brightness and motion. A failed
  timestamp can reuse a nearby decoded frame. An unreadable sheet fails
  the stage and goes through bounded recovery.
- Web and terminal progress use the same worker ETA. The worker learns
  duration at PROBE, counts resumed work once, uses running throughput and
  historical stage costs, and reserves 100% for completion. Estimates on
  the first title are provisional.
- The local supervisor checks ownership, health and ports, restarts failed
  services with backoff and rolls back a public bundle that fails readiness.
  A tunnel URL comes from the current supervisor. Gateway sync is tracked
  separately. Remote connectivity still requires an external playback check.

## Quality and performance policy

- [Scoring](../backend/app/encode/vmaf.py) uses vmaf_v0.6.1 and adds vmaf_4k_v0.6.1 for 3840-wide outputs. The guarded score is the minimum of the applicable means and their weakest rolling one-second scores plus two points. Standard models on HDR should be treated as diagnostic.
- [Search](../backend/app/worker/vmaf_handlers.py) samples up to seven windows, prioritizes motion and detail and tries a failing window first on the next pass. The title ceiling adapts to pixels, codec, frame rate and complexity. Failure at the initial 4K ceiling reopens the upper range once. At 23.976 fps the 4K HEVC upper average request is 59.68 Mbps. Peak allowances can reach twice those values. Actual output varies with the content.
- [Scene budgets](../backend/app/encode/encoder.py) reduce average rate on quiet sections, protect sustained difficult shots and keep burst capacity. Long segmented constant-frame-rate UHD jobs check up to two risky chunks before concatenation. A miss can try an intermediate rate when the ceiling is at least eight times the initial request and the score is within five points. The ceiling remains available for a second attempt. Only a measured improvement replaces the chunk.
- [Packaged checks](../backend/app/qc/packaged_video.py) reject long sync runs, non-independent fragment starts and misaligned renditions. The worker scores up to three windows on each top rendition and one on lower renditions, avoiding search windows when possible. A measurable miss can publish with review status. Missing measurements block release. The player diagnostics show **Encode QC** for the title. The detailed QC record separates search, retry and final measurements.
- VideoToolbox video decoding and encoding are required by the processing pipeline. CPU work includes filtering, quality metrics, audio and packaging. On a 36-frame 4K sample with one decoder thread per input, four, six and eight VMAF threads took 4.75, 3.46 and 4.14 seconds respectively. Scores were identical at 96.57347. Peak process memory was around 2.5 GB. Six is the M2 default. This short benchmark cannot predict full-title throughput or sustained thermal behavior.

## Delivery and release checks

- A versioned playback URL holds the master, initialization files, media, thumbnails and subtitles together. Tests covered simultaneous versions, a ticket check on a cache hit, HEAD, 206 partial content and 304 revalidation. Old generated masters can be corrected in memory. The existing 4K response advertised hvc1.2.4.L150.B0, 7.834 Mbps peak and 3.383 Mbps average including selectable audio. The original master on disk remained identical.
- [The player](../frontend/core/playback/HlsAdapter.ts) selects streams by codec support, actual decoder performance, buffer and measured connection speed. Six-second segments normally permit a step up at 21 seconds. Two fast video transfers, at least 10.2 playable seconds, a growing buffer and at least 40% peak-rate headroom can allow a faster climb. Recent stalls, seeks, high latency, jitter or decoder drops can block promotion. Smaller screens do not cap Auto. WebKit retains final stream selection on native HLS.
- [Publication](../backend/app/qc/publication.py) requires current media and player evidence for every family. Resume checks bind work to the source and encoding recipe. Original sources survive cleanup and need disk space. The qualification runner uses an isolated Chrome profile, Playwright and the bundled player. A fresh test on the existing title presented HEVC at width 3840, requested the master once and loaded audio and a subtitle. A broken master pointing to missing media failed.
- **Still unverified** are full-feature re-encoding, every previously affected interval, external tunnel throughput, sustained battery and thermal behavior, and physical Firefox, Safari, iPhone and Android playback. Browser APIs do not expose a universal way to force hardware decoding. The old release remains HEVC-only. About 27–29 GiB was free during testing, so plan space for the retained original, temporary encodes, packages and the prior release before processing the complete feature.


## Automated verification

- All 362 backend tests passed. They cover the hardware worker fixture, package damage,
  interrupted chunks, queue transitions and checkout-scoped control scripts.
  External catalog sync was disabled and the recommendation embedding model
  was stubbed for the suite and original-movie excerpts. HTTP test client
  deprecation warnings remain.
- All 165 player and frontend tests passed across 22 files. These include
  simulated 320-pixel clients on both ladders, decoder recovery, a change
  of network, authentication and cancellation. TypeScript, ESLint on
  changed files, Python undefined-name checks and Git whitespace checks passed.
- The Next.js production build in a temporary checkout served HTML and
  JavaScript after the output directory was rotated. Terminal type checks,
  bundling, read-only dashboard smoke tests and the VideoToolbox browser
  fixture generator passed.
- The control test used temporary ports and local HTTP stubs for startup,
  duplicate startup, rebuild, restart and repeated shutdown. Separate
  tests verified rollback, stale PID handling, a foreign listener and
  recovery of an exited service. No public tunnel was launched.
- Watching an early test exposed a first-run ETA based on a one-hour
  default before PROBE. The worker now updates costs when duration
  becomes known. A regression test checks the short-input estimate and
  prevents backward movement within an attempt.

The tests left the original, live catalog and release untouched. Deploy
the worker and player together when ready. The previous report of 46
affected intervals remains a record of the published v001. The new
encoding settings apply when a new version is processed.
