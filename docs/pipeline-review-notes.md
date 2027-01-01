# Movie pipeline review · technical notes

> Historical snapshot. The [final report](pipeline-final-report.md) records subsequent fixes, current verification and remaining limits.

**1 January 2027 · The Social Reckoning · Apple M2 MacBook Air**

[Interactive report](pipeline-review.html) · [Full release measurements](the-social-reckoning-reprocessing.md) · [Packaging experiment](packaging-verification.md)

The current six-stream release is suitable for continued local playback. The record supports better sampled picture quality and corrected timing. The most important follow-up is to stop an earlier bitrate-limit exception from masking a new failure. Free space at the last check was about 9.1 GiB. Starting another full job of this size would risk another disk pause.

## Reading the comparison

| Evidence | What it establishes | Limit |
| --- | --- | --- |
| Previous and [published inventories](../backend/cinema/reprocess-62f846a0-v002/comparison.json) | Three HEVC streams grew to four HEVC plus two H.264. The published files grew from 5.36 to 10.41 GiB. | The original release was retired. The comparison uses its saved records. |
| [Matched samples](the-social-reckoning-reprocessing.md#direct-comparison-with-the-original) | All six 4K comparisons improved. Unrounded means were 92.72585 and 95.34130, a gain of 2.61545. The gain near 1:45:50 was 6.28. | Eighteen seconds per version, measured against the same compressed source. No subjective panel or full-movie VMAF pass. |
| [Published QC](../backend/cinema/reprocess-62f846a0-v002/after/qc_reports.json) and [joins](../backend/cinema/reprocess-62f846a0-v002/after/joins.json) | All six tracks have 161,989 frames. All ten independent sample checks met their targets. | Four lower renditions used the same window. Both top renditions used the same three windows. |
| [Processing trace](../backend/cinema/reprocess-62f846a0-v002/telemetry.jsonl) | The corrected attempt has 774 readings, 771 with ETA. The median absolute error was 51m 04s and the 90th percentile was about 2h 21m. | One replay with a packaging interruption. Estimates include the remaining delay experienced by the operator. |
| [Later packaging test](packaging-verification.md) | Eight tracks packaged separately on an isolated clip, with verified compressed payloads. Projected feature peak fell from 20.80 to 14.83 GiB. | The published full movie predates sequential packaging. Its file content remains 10.41 GiB. |
| January thumbnail update | The 1,306 active records now point to their actual 480 × 270 cells on 27 sheets, including row resets. A WebVTT note describes the visible 480 × 201 area. | Legacy database rows from unrelated, missing sets were left alone. None of the user's manual quality sessions count as viewer analytics. |

The old audit and initial verification notes describe earlier snapshots. Their statements about the old HEVC-only release and pending rebuild have been superseded by the full release record.

## Issues to reproduce and resolve

### 1. Quality decisions need two independent results

In [final QC](../backend/app/worker/dv_handlers.py#L434), an earlier saturated search or failed chunk causes the status to become `cap_miss` before the finished sample is evaluated for `holdout_miss`. The [pass condition](../backend/app/worker/dv_handlers.py#L465) excludes the latter. This can allow a new failure through with a review label. The [publication check](../backend/app/qc/publication.py#L143) relies on the persisted pass and matching evidence.

Keep the agreed bitrate-limit exception specific to the measured window. Store the search and final results separately. Verify a case with a capped search on shot A and an unrelated poor measurement on shot B. B must block release. A genuine cap miss on A with a good independent sample should retain review status under the current policy. None of the six current full-film tracks has a cap exception. The 28-second storage test did have one at 93.50 for H.264 1080p.

[The frame counter](../backend/app/qc/packaged_video.py#L17) covers CFR Matroska AVC and HEVC. Extend it with presentation timestamp checks for variable frame rate, edit lists and nonzero track starts. The initial excerpt used for packaging tests contained a 4.429-second audio lead and was correctly rejected. The corrected excerpt started both streams at zero.

### 2. Playback can be conservative, and its release test is short

The [startup selector](../frontend/core/playback/HlsAdapter.ts#L153) uses the greater of 1.15 times average and 0.80 times peak. For this release that is approximately 25 Mbps. The [promotion policy](../frontend/core/playback/HlsAdapter.ts#L510) adds throughput, jitter, decoder, latency and buffer checks. A 1.4 times peak fast path needs roughly 43.75 Mbps. The HLS engine can still protect against starvation. The [native path](../frontend/core/playback/HlsAdapter.ts#L1002) has advisory controls.

The interactive network calculator pairs the [4K](../backend/cinema/reprocess-62f846a0-v002/after/segments-hevc-2160.json) and [surround](../backend/cinema/reprocess-62f846a0-v002/after/segments-aac-6.json) fragments by ordinal. For each fragment, add the transfer time to any carried deficit and record the peak before subtracting the video duration. Carry only positive deficits forward. This describes a full-segment download budget. It omits network variability and browser-specific fetching. The busiest ten consecutive segments averaged 17.24 Mbps, starting around 1:19:42.

Test a controller using actual upcoming byte counts against today's behavior on the same shaped network traces. Require fewer unnecessary downshifts without extra rebuffering. Include cold starts, rapid seeks, second audio tracks, 2× playback and reconnects. Specifically reproduce the owner’s long seek to 49:56. The logged 312 ms recovery alone cannot identify the cause.

[Qualification](../frontend/core/playback/qualification.ts) uses the production adapter on a specified family with synthetic capabilities. It bypasses normal device discovery. The [browser runner](../backend/app/qc/browser_runner.py#L92) checks hardware, frames, audio and subtitles. A separate assertion of the actual top resolution and continued playback would catch a player that only ever reached HD. Run this on real devices before making broader claims. HDR and Dolby Vision require dedicated samples. The current worker supports compatible base layers for profiles 8.1 and 8.4 and rejects unsupported profiles such as profile 5. Dynamic Dolby Vision metadata is not retained.

### 3. Speed and progress need comparable workloads

[Video progress](../backend/app/worker/vmaf_handlers.py#L826) weights output pixel counts plus shared per-frame overhead. [Remaining time](../backend/app/worker/vmaf_handlers.py#L917) extrapolates speeds into work that has not started. [Stage estimates](../backend/app/worker/progress.py) smooth the result. A plausible cause of the large errors is applying early HD throughput to later exclusive work. The trace establishes the errors, but this causal explanation requires replay.

For the ETA chart, subtract each UTC timestamp from the corrected job's cleanup timestamp, 15:11:31 UTC on 31 December. Compare that remainder with the saved estimate. At 49.94% it predicted 28m 15s and 1h 59m 48s remained. A revised estimator should beat that trace on held-out titles. Record completed frames per second by codec, resolution and concurrency, and separate warm-up, encoding, concatenation, QC and waiting for space.

### 4. Storage, recovery and deployment

[Incremental packaging](../backend/app/package/incremental.py) hashes ordered media bytes before retiring a track. [Checkpoint identity](../backend/app/qc/identity.py) uses inode, size and modification time for large fragments. The first verifies content at packaging time. The second is a cheaper change detector, with no protection against same-size changes that preserve those stamps. The [retry policy](../backend/app/worker/recovery.py) bounds attempts. Unsupported hardware, lost originals and persistent storage exhaustion still need intervention.

[Studio supervision](../scripts/studio.py) checks owned processes and ports and stages a new public build before rotation. On this review, the public frontend rebuilt successfully and the supervisor reported all services ready. The running worker and tunnel were left alone. The many local working-tree changes and untracked dependencies should be captured in a reproducible release before moving machines.

### 5. Seek previews

[Tile analysis](../backend/app/analysis/preview_geometry.py) estimates repeated near-black symmetric borders. [Atlas construction](../backend/app/analysis/thumbnail_builder.py) writes optional WebVTT comments. [The player](../frontend/components/player/previewGeometry.ts) scales the visible rectangle relative to the actual video and clips the full sheet without stretching its neighbors. The old cue paths and timestamps remain usable. The saved per-title [metadata backup](../backend/cinema/reprocess-62f846a0-v002/preview-backup/) includes the previous index and active coordinates.

Future titles use even tile dimensions with a 480-pixel long side. A border needs repeated evidence across at least half the previews. A fuller scene can disable cropping. This avoids treating every dark frame as a new aspect ratio. Mixed-format content with no dominant framing can still retain borders.

The final read-only database check found 1,780 older thumbnail entries that reference missing thumbnail sets. Those entries are outside the published set. All 1,306 active entries link to the published set and have distinct timestamps. Before cleaning up the older entries, verify that retiring an asset also retires its thumbnail rows, then back up the database and check for remaining broken references.

Chrome checks used the actual component, the published index and local WebP sheets with the full video dimensions provided to the component. Viewports were 1280 × 800, 375 × 720, 320 × 600 and 667 × 280. The 320-pixel test used the last partially populated sheet. These isolated tests did not send any playback telemetry or encode movie content.
