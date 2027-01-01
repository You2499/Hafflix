# The Social Reckoning • 4K reprocessing report

> Historical snapshot. The [final report](pipeline-final-report.md) records subsequent fixes, current verification and remaining limits.

**Published locally on 31 December 2026.** Version 2 passed 22 stages. All six streams contain 161,989 frames. Chrome on the M2 Air played both codec families with VideoToolbox before and after installation. The normal library retains the movie ID, custom artwork, editorial metadata and watch history.

[Watch locally](http://localhost:3000/watch/62f846a096d14cef9d035f94a780e283) · [Open the job in Admin](http://localhost:3000/admin?tab=processing&jobId=3185a07e667447ef8976580f3921eccc) · [Read the prior audit](film-pipeline-audit.md)

## What changed

| Measure | Previous release | Published version 2 |
|---|---:|---:|
| Video ladder | 3 HEVC | 4 HEVC + 2 AVC |
| 4K requested average, Mbps | 5.692 | 28.000 |
| 4K video average, Mbps | 2.997 | 5.614 (+87.3%) |
| 4K median segment, Mbps | 2.557 | 4.531 |
| 4K 95th percentile, Mbps | 5.923 | 13.739 |
| 4K peak segment, Mbps | 7.445 | 30.862 (4.15×) |
| Matched 4K guarded score, mean | 92.73 | 95.34 (+2.62) |
| Lowest of six matched scores | 89.98 | 94.64 |
| 4K sync runs over 20 frames | 46 | 0 |
| Longest stretch of consecutive sync frames | 1,065 frames | 2 frames |
| Fully sync 4K segments | 138 | 0 |
| Published files | 6,383 | 9,769 |
| Published size, GiB | 5.36 | 10.41 (+94.3%) |
| Successful stage time | 3:29:58 | 4:19:22 (+23.5%) |

The 4K encode now spends substantially more bits on demanding scenes. Its 28 Mbps setting is a rate-control request. The search initially allowed 37.168 Mbps for this title. The UHD algorithm allows up to 59.682 Mbps for a difficult chunk and reserves additional peak headroom. The largest measured 4K fragment was 30.862 Mbps near 00:10:38. The current master advertises 5.999 Mbps average and 31.250 Mbps peak including the highest selectable audio. The earlier master omitted audio from its bandwidth declarations and mislabeled HEVC Main 10.

At the old high-rate segment near 01:27:29, all 144 frames were marked as sync samples. Its replacement in the same vicinity has 4 sync samples among 143 frames. Segment cuts differ slightly, so image quality was compared at matched source-frame positions.

## Direct comparison with the original

I measured each three-second excerpt from both packaged versions against the same original, at 3840 × 2160. The two models were VMAF v0.6.1 and VMAF 4K v0.6.1. The guarded score is the lowest of the two means and each model’s weakest rolling second plus two points. The six pairs cover 432 frames per version, including two known trouble spots. These samples cannot establish a full-film minimum or prove all natural grain has disappeared.

| Sample start | Previous mean | New mean | Previous guarded | New guarded | Guarded gain | New 4K model mean |
|---|---:|---:|---:|---:|---:|---:|
| 0:11:14.090 | 95.30 | 96.86 | 94.79 | 96.83 | +2.04 | 99.00 |
| 0:45:00.907 | 93.37 | 94.75 | 93.37 | 94.75 | +1.38 | 98.38 |
| 0:56:13.495 | 92.61 | 96.14 | 91.96 | 94.64 | +2.68 | 98.12 |
| 1:18:47.681 | 93.36 | 94.86 | 93.36 | 94.86 | +1.50 | 98.29 |
| 1:27:30.245 | 92.90 | 94.71 | 92.90 | 94.71 | +1.81 | 97.86 |
| 1:45:49.843 | 90.07 | 96.27 | 89.98 | 96.27 | +6.28 | 98.70 |

## Renditions and independent quality checks

All rates are decimal Mbps. Actual average is the sum of media-fragment bits divided by total playlist duration. Median, p95 and peak are per-segment measurements, excluding init files and audio. Each video and audio stream contains 1,125 media segments.

| Version | Codec | Lines | Requested | Average | Median | p95 | Peak | Search | Worst packaged | Target |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| Old | HEVC | 1080 | 3.002 | 1.272 | 0.965 | 3.101 | 4.106 | 92.06 | Unrecorded | 92 |
| Old | HEVC | 1440 | 5.045 | 1.987 | 1.461 | 5.200 | 6.786 | 93.46 | Unrecorded | 92 |
| Old | HEVC | 2160 | 5.692 | 2.997 | 2.557 | 5.923 | 7.445 | 92.24 | Unrecorded | 92 |
| New | HEVC | 720 | 2.314 | 0.643 | 0.525 | 1.552 | 2.478 | 92.43 | 94.69 | 92 |
| New | HEVC | 1080 | 4.895 | 1.170 | 0.950 | 2.758 | 5.272 | 92.90 | 94.65 | 92 |
| New | HEVC | 1440 | 8.509 | 1.806 | 1.466 | 4.249 | 9.404 | 93.05 | 94.86 | 92 |
| New | HEVC | 2160 | 28.000 | 5.614 | 4.531 | 13.739 | 30.862 | 94.33 | 95.71 | 94 |
| New | H.264 | 720 | 2.200 | 1.014 | 0.919 | 2.152 | 2.515 | 92.37 | 95.83 | 92 |
| New | H.264 | 1080 | 7.269 | 2.323 | 1.896 | 5.826 | 8.324 | 94.09 | 94.87 | 94 |

The new worker tested seven four-second search windows at the selected rates. For final checks, it sampled three independent three-second windows per top rendition and one per lower rendition. All ten passed. The old search used a different policy. The six matched samples above are the direct comparison. HEVC 1080p and 1440p averages decreased while their peaks increased. Only the new package has comparable independent checks on those rungs.

## Why the first attempt was rejected

The earlier validator marked packaging and playback as successful even when the quality report said review. At 01:45:43.837 the rejected files scored **32.97** for HEVC 4K and **41.07** for H.264 1080p. Both were two frames late throughout the 72-frame sample. The source has 161,989 video frames and the rejected streams had 161,991. Identical errors across streams passed the previous cross-stream alignment check.

On this 24000/1001 fps Matroska file, timing rounding allowed chunks 12 and 18 to include the next chunk’s first frame. A hardware reproduction showed 1,497 frames for chunk 12 instead of 1,496. The corrected encoder limits each CFR chunk to its frame budget. The two reproductions returned 1,496 and 5,645 frames. The six streams were rebuilt from the original. No score was adjusted and no threshold was lowered.

The corrected package scored **95.96** and **96.70** at that same timestamp. All 228 expected chunk starts were sync frames. Separate hardware-decoded image comparisons tested the two joins and the failed excerpt on each of six streams. The lowest mean luma error occurred at zero offset in all 18 checks. QC now compares packaged counts against demuxed source access units for constant-frame-rate Matroska AVC/HEVC. An unexpected independent-sample miss fails QC. Titles that genuinely exhaust the rate cap can still receive a separate review status. No final stream hit that condition.

## Source, audio and navigation

- Input MKV is 5,401,058,984 bytes, averages 6.395 Mbps across all tracks and runs 1:52:36.427 including the audio tail. HEVC Main 10, 3840 × 2160, 24000/1001 fps, BT.709 SDR. The video runs 6,756.291 seconds. The original and the recovery clone matched SHA-256 `e75ba9ea78c088c92345696d79679e289944e1726bb63f14ea1cd41742816eee`.
- Scene detection found 320 scenes, previously 324. The encoder grouped them into 38 chunks per stream, previously 47.
- Original AAC 5.1 remains at 48 kHz and about 386 kbps. Stereo AAC rose from 149 to 250 kbps. The player can select either track. All 41 subtitle tracks and 82,015 cues validated.
- Scrub previews increased from 1,223 to 1,306 entries for the active thumbnail set. Both use 480 × 270 tiles. The atlas count rose from 25 to 27. Both versions have 676 trick-play segments at roughly ten-second intervals.
- The final package contains 9,000 CMAF media fragments, previously 5,625. Measured maximum intermediate track spread was 21 ms and tail spread was 14 ms. Each codec family has its own versioned master.
- Chrome 159 on macOS used VideoToolboxVideoDecoder at 3840 pixels wide for HEVC and 1920 for H.264. First frame, audio startup, subtitle access and manifest checks succeeded on both the staging and published trees. External bandwidth, battery transitions and Safari, Firefox, iPhone and Android were not tested in this run.

## Processing time on the M2 Air

| Interval | Elapsed |
|---|---:|
| Previous three-stream job, wall clock | 3:29:59 |
| First six-stream attempt, active worker | 3:15:55 |
| Wait from first publication hold to corrected restart, including diagnosis | 7:28:15 |
| Corrected run, worker time including packaging retry | 4:19:19 |
| Both attempts, total active worker time | 7:35:13 |
| Job creation through cleanup, including waits | 15:05:52 |
| Job creation through installation in the live catalog | 15:06:34 |

The job started at 00:05:39 UTC on 31 December. Its first publication hold began at 03:23:19. I left the worker waiting for review until the corrected restart at 10:51:34. The corrected encode finished processing at 15:11:31 and the live catalog switched at 15:12:13 UTC. The original release was removed at 00:10:11 UTC as requested. The movie was unavailable in the normal catalog during the rebuild. Storage sampling, the separate reproduction tests and post-install checks are outside active pipeline time.

The final stages took 4:19:22 including the initial integrity receipt reused from the first run. Admin shows 4:19:15 because it sums stage durations after truncating fractional seconds. It excludes the rejected pass and time waiting for review. The six-stream job took 23.5% more stage time and produced twice as many video streams. Measured throughput rose from 0.86 to 1.39 full-length streams per active stage hour. The mix of resolutions and quality policy changed. These figures describe the two complete workloads.

### Stage durations in seconds

| Stage | Previous | Rejected attempt | Published run |
|---|---:|---:|---:|
| Ingest | <0.1 | <0.1 | <0.1 |
| Probe | <0.1 | <0.1 | <0.1 |
| Integrity | 3.4 | 3.6 | 3.6 |
| Timeline | <0.1 | <0.1 | <0.1 |
| Color | <0.1 | <0.1 | <0.1 |
| Audio | <0.1 | <0.1 | <0.1 |
| Scenes | 563.3 | 450.9 | 467.5 |
| Complexity | 511.6 | 400.2 | 472.0 |
| Thumbnails | 99.9 | 437.3 | 453.4 |
| Subtitles | 196.2 | 203.3 | 211.5 |
| Encode Plan | <0.1 | <0.1 | <0.1 |
| Quality Search | 596.7 | 476.5 | 622.9 |
| Video | 10,079.1 | 9,441.5 | 12,920.5 |
| Audio Delivery | 95.0 | 132.8 | 136.2 |
| Package | 10.9 | 47.8 | 38.5 |
| Hls | 0.1 | 0.1 | 0.1 |
| Trickplay | 384.4 | 79.4 | 84.4 |
| Manifests | 6.0 | 10.9 | 11.2 |
| Qc | 6.0 | 65.9 | 52.3 |
| Browser Qualification | 2.8 | 4.4 | 5.7 |
| Publish | 42.0 | — | 80.7 |
| Cleanup | 0.5 | — | 1.7 |

The published run spent 3:35:21 on video alone. Thumbnail generation took 453 seconds versus 100 previously and remains an optimization candidate. Trick-play indexing fell from 384 to 84 seconds. Publication includes the six matched comparisons. The first attempt stopped before publishing. The worker estimate fluctuated as the number and size of active streams changed.

### Hardware, storage and recovery

Video encode and decode used VideoToolbox with software fallback disabled. The pipeline used up to two simultaneous HD encoders and exclusive 1440p and UHD work. Filtering, audio processing, metric calculations and packaging also use CPU resources. I did not set a custom thermal limit. Across 1,344 samples at approximately 20-second intervals, the busiest observed video-stage process tree reached 691.5% CPU, where 100% represents one CPU core. These readings exclude the dedicated media engine and do not establish its utilization.

- The initial free space was 19.70 GiB. Deleting the previous published tree released about 5.39 GiB. The rejected output was deleted before restarting.
- Six short clips per rung projected 7.49 GiB per copy. Actual package inputs required 10.38 GiB. The projection underestimated full-film storage. Packaging paused when space ran low and resumed from its checkpoint after clearing 8.09 GiB of obsolete, nested Turbopack caches in the prior frontend build.
- The lowest observed free space in the telemetry was 5.39 GiB. Final cleanup reclaimed roughly 10.61 GB of intermediate video files. Post-install free space measured 15.98 GiB. The original remains in the input folder. A separate APFS clone is retained for recovery.
- The previous catalog contained 1,780 thumbnail entries without a parent set. I left those existing records in place. The final installation added no foreign-key violations. Version 1 is retired. Its files are gone and its logs remain.
- The local server was switched from the isolated job database to the normal database. It is running on loopback with no public tunnel, remote metadata sync or queue worker. Temporary browser checks, telemetry, encoders and test processes have exited. The 44 encoder, motion, bandwidth and release checks and six studio-control tests passed. The TUI type check and smoke tests passed. The original startup attempt returned a permissions error after the build. The launcher now checks for live group members before handling that cleanup error. A fresh managed launch succeeded after installation.

## Evidence

The local evidence directory is `backend/cinema/reprocess-62f846a0-v002/`. Its data stays outside version control. The three snapshots are `before/`, `attempt1/` and `after/`. Each contains the stage summary, compressed job logs, QC and browser evidence, inventories and per-segment measurements. The before and after archives contain 3,933 and 9,611 log entries respectively. The final logs include the rejected attempt.

[Comparison data](../backend/cinema/reprocess-62f846a0-v002/comparison.json) · [Matched sample results](../backend/cinema/reprocess-62f846a0-v002/qualified/matched-4k.json) · [Published QC](../backend/cinema/reprocess-62f846a0-v002/after/qc_reports.json) · [Playback checks](../backend/cinema/reprocess-62f846a0-v002/after/playback.json) · [Frame checks](../backend/cinema/reprocess-62f846a0-v002/after/joins.json)
