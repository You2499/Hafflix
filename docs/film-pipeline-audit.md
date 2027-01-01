# Movie processing and playback audit

> Historical snapshot. The [final report](pipeline-final-report.md) records subsequent fixes, current verification and remaining limits.

[Implementation and movie test results](film-pipeline-verification.md) cover the changes made after this audit. The findings below describe the earlier state.

**29 December 2026 · Apple M2 MacBook Air, 8 GB · working tree based on `2978415`**

**Verdict — keep the main architecture. Withhold sign-off.** The existing movie has a measurable encoder defect. The working tree corrects its timing formula, but the published video still contains the old frames. Two current safeguards can give false confidence. The browser check can pass without playing anything, and a successful quality search does not measure the finished movie.

[Explore every segment and jump to the 46 affected intervals](film-segment-timeline.html) · [Quality and bitrate](#quality-and-bitrate) · [Playback and delivery](#playback-and-delivery) · [M2 performance](#m2-performance) · [Release checks](#release-checks)

| Question | Finding | Confidence |
|---|---|---|
| Is the motion complaint plausible? | Yes. Long runs of sync frames occupy **15.78%** of the video. Short demanding shots also shared coarse rate budgets. | Headers and saved job data confirm both mechanisms. Visual attribution needs the original. |
| Is VMAF broken? | The old job requested 92. The current highest rendition requests 94. Model choice, limited coverage and the absence of a final check remain weaknesses. | Logs, local FFmpeg defaults and production code |
| Do we have H.264 and H.265? | New default UHD plans include both. The one published movie has **HEVC only**. Keep AVC for compatibility. | Planner, manifests and init segments |
| Can the player guarantee 4K on all requested devices? | No. It probes support and adapts, but has no verified 4K device matrix. The production qualification is a false positive. | Reproduced on the worker. Device results unknown. |
| Is the Mac running at maximum useful speed? | Unknown. The old job spent 80% of stage time encoding three video renditions. Today's seven-rendition plan has no matching sustained benchmark. | Measured historical timings, projected work only |

### What to fix first

| Priority | Action | Evidence required to close |
|---|---|---|
| **P0** | Replace the playback check and prevent premature source cleanup. | Broken media fails. A real staged playback session passes. An active sibling job and a recoverable original survive publication. |
| **P0** | Bind resume and publication to the exact source, configuration and packaged outputs. | An old rendition with correct dimensions and duration fails reuse after a keyframe or rate-policy change. |
| **P1** | Validate the final encode, including difficult shots and chunk starts. | Per-window results and separate quality status show which windows passed, missed or could not be measured. |
| **P1** | Repair published metadata in a new version. Re-encode defective video from the best original available. | Codec fields, rates, segment boundaries and audio agree. No recurrence of the 46 bursts. Keep the old package for rollback. |
| **P1** | Fix player load cancellation, native quality reporting, and delivery across a version switch. | Out-of-order attachments, interrupted seeks, expiring tickets and two simultaneous versions behave correctly. |
| **P2** | Benchmark the M2 with playback active, then reduce redundant work. | Lower wall time with equivalent quality, stable memory and no new stalls. |

P0 means address before trusting the next automatic publication. P1 affects user-visible quality or reliability. P2 needs measurement before committing to a new default.

## The published movie

**The Social Reckoning, v001** was processed on 28 November. Its recorded source was 3840×2160 HEVC at 23.976 fps, 6,756.427 seconds long. The package has three SDR video tracks, stereo and 5.1 AAC, and 41 subtitle records. Both stored source paths are absent. The 5,401,058,984-byte upload averaged **6.40 Mbps across the entire file**, including audio and container overhead. This limits what we can infer about the source. A larger re-encode cannot restore detail missing at ingest.

### The strongest explanation for motion damage

I read the sample flags in **3,375 media fragments** without decoding the movie. All three resolutions have the same 1,125 segment frame counts and long-run timing. Each contains 161,989 frames, of which 28,408 are marked sync. I counted only runs longer than 20 consecutive sync samples as anomalous.

| Observation per rendition | Measured result |
|---|---:|
| Long runs | 46 |
| Frames inside them | 25,567 |
| Time inside them | 17m 46.36s |
| Segments consisting entirely of sync samples | 138 |
| Longest run | 44.42s starting at 01:45:45.34 |
| Fully sync segments among the 56 highest-rate 4K segments | 42 |

The saved scene allocations reconstruct 47 chunks. **All 46 restarts match a run within 76 ms. All 46 run lengths match the old formula exactly.** The old command added the entire elapsed film time to a fresh FFmpeg keyframe counter. At a late restart it tried to catch up on hundreds of past six-second boundaries, forcing a keyframe on every successive frame. The [current command](../backend/app/encode/ffmpeg.py#L15) carries only the remainder within six seconds. [Regression coverage](../backend/tests/test_encoder_planner.py#L261) exercises late offsets.

This wastes the encoder's ability to reuse information across frames. At **01:27:29**, the highest-rate 4K segment used 7.445 Mbps with all 144 samples marked sync. A high bitrate there says little about image quality. The pattern strongly implicates encoding inefficiency. It cannot establish which reported scenes contain natural film grain, source noise, compression damage or a player downshift. No reference comparison was possible.

### What was actually delivered

All rates below are decimal Mbps. The target is the worker's chosen rate. Actual average and peak come from encoded video bytes and durations. The old master advertised video alone.

| Resolution | Chosen target | Actual average | Actual HLS peak | Actual HEVC configuration |
|---|---:|---:|---:|---|
| 1920×1080 | 3.002 | 1.272 | 4.106 | `hvc1.2.4.L120.B0` |
| 2560×1440 | 5.045 | 1.987 | 6.786 | `hvc1.2.4.L150.B0` |
| 3840×2160 | 5.692 | **2.997** | **7.445** | `hvc1.2.4.L150.B0` |

The 4K median was 2.557 Mbps and the 95th percentile was 5.923 Mbps. A target is a rate-control request. Some shots naturally require fewer bits. A low-rate segment alone does not diagnose a bad encode.

All three entries in both masters say `hvc1.1.6.L123.B0`, and SQLite says `yuv420p`. The raw `hvcC` fields and independent ffprobe reads agree on Main 10. ffprobe also reports **yuv420p10le, BT.709**. An incorrectly declared profile can mislead a device about compatibility. **The current validator returned success with zero errors for both `master.m3u8` and `master-hevc-sdr.m3u8`** when tested against these files.

Including the highest selectable audio brings the 4K peak to **7.834 Mbps** and average to **3.383 Mbps**. The old declarations understate those values. HLS requires the largest playable combination for each rate. [RFC 8216 §4.3.4.2](https://www.rfc-editor.org/rfc/rfc8216.html#section-4.3.4.2)

**Recovery path.** A separately staged metadata repair can reuse the current fragments, rebuild both masters, reconcile database fields and retest playback. It cannot repair the pixels or create an AVC track. Preserve this version, locate the original or a higher-quality master, and only then make a fresh dual-codec version. Avoid another lossy generation from these fragments as a quality fix.

## Quality and bitrate

### The 45.67, 92.24 and 94 numbers refer to different tests

- **45.67** came from an earlier short synthetic stress test at a fixed low rate after correcting the keyframe bug. The prior timing produced 35.14 on that test. Neither value describes this movie.
- **92.24** was the old job's worst sampled score at 5.692 Mbps. Its log explicitly requested **92**. Each 4K trial covered seven windows and 667 frames.
- **94** is the current search target at the highest planned width for each codec. Lower rungs request 92. A separate earlier four-second synthetic 4K experiment reached about 94.90 at a requested 22.194 Mbps. This confirms that the search can reach 94 on a fixture. It does not set the correct rate for this movie.

| Archived 4K HEVC trial | 5.692 Mbps | 10.885 Mbps | 21.271 Mbps | 42.042 Mbps |
|---|---:|---:|---:|---:|
| Worst sampled VMAF | 92.24 | 93.46 | **94.01** | 95.38 |

Of those four trials, 21.271 Mbps was the cheapest that cleared 94. The old job stopped at 5.692 because it met the old target. It **did not run out of headroom**. Today's windows, scoring and keyframe behavior differ, so this table cannot predict a new encode.

### Current limits

The [planner](../backend/app/encode/planner.py#L104) scales the initial upper bound by output pixels, codec, frame rate and mean scene complexity. The [worker](../backend/app/worker/vmaf_handlers.py#L398) can reopen the upper interval once for widths of at least 3840 if the first search misses. The final [chunk rate control](../backend/app/encode/encoder.py#L311) separates the average request from peak room.

| Full 3840×2160 | Initial cap at this title's recorded complexity, 23.976 fps | Highest average request at 23.976 fps | Highest peak request at 23.976 fps | Highest average request at 60 fps |
|---|---:|---:|---:|---:|
| H.265 / HEVC | 42.04 | 59.68 | 119.36 | 89.52 |
| H.264 / AVC | 51.27 | 72.78 | 145.57 | 109.18 |

These are configuration ceilings in Mbps. Actual peaks, device limits and network requirements must be measured. The initial bound is pixels × 6.5 × codec factor (0.82 HEVC or 1 AVC) × fps factor (fps / 24 bounded to 1–1.5) × complexity factor (0.75 + 0.60 × mean). The extended bound uses the maximum complexity factor 1.35. Cropped 4K uses its actual pixel count. A separate action floor activates at 800 scenes or mean complexity of 0.40. This movie had 324 scenes and a mean of 0.335.

**Recommendation.** Keep bounded variable bitrate and allow a measured miss at the cap as requested. Carry that miss into the published quality status, with the achieved score, worst timestamp and cap. An unmeasurable result should fail verification. Raising every ceiling would spend storage and bandwidth without addressing the main failure here.

### What the algorithm gets right and where it can miss

1. **Sampling.** [Motion and detail analysis](../backend/app/analysis/complexity.py#L100) now retains peaks within long shots. [Window selection](../backend/app/worker/vmaf_handlers.py#L38) reserves motion and texture examples. [Scoring](../backend/app/worker/vmaf_handlers.py#L301) uses the smaller of the window mean and the weakest rolling second plus two. A passing top sample can therefore have a one-second dip to 92. Early rejection of an already failing rate saves work.
2. **Coverage.** A default 640-pixel-wide analysis stream at 2 fps is a useful screening tool. Brief motion and fine grain can escape it. At most seven four-second windows per candidate cover **0.414%** of this runtime before overlaps. The same windows guide rate selection. Hold out additional action, grain, dark-gradient, fade and chunk-boundary windows for final verification. Measure the final packaged rendition against the aligned original and retry only failing regions with adjacent boundaries checked.
3. **The metric.** [The filter](../backend/app/encode/vmaf.py#L63) leaves the model implicit. This Mac's FFmpeg 9.0.1 reports `vmaf_v0.6.1`. Netflix documents different viewing conditions for the default HDTV and 4K models. Pin and record the model, viewing geometry, color transform and version. Calibrate 94 against visual review before switching models. Use separately validated HDR assessment. Comparing against a reference given the same scaling and tone mapping can hide damage from the transform itself. [Netflix model documentation](https://github.com/Netflix/vmaf/blob/master/resource/doc/models_v0.md) [Netflix VMAF FAQ](https://github.com/Netflix/vmaf/blob/master/resource/doc/faq.md)
4. **Local allocation.** The [scene allocator](../backend/app/encode/scene_rate.py#L19) distributes a title budget using relative complexity. The [encoder](../backend/app/encode/encoder.py#L192) then groups scenes into chunks typically at least a minute long, capped at 80. Replaying the saved plan, 24 scenes shared a chunk request more than 10% below their own allocation. At **00:56:15**, a 3.17-second scene allocated 7.201 Mbps shared a 202.5-second chunk at 5.792 Mbps. These are budgets, not a measurement of that shot's quality.
5. **Current protection.** UHD now protects sampled shots and maintains extra peak room in mixed chunks. Replaying the old allocations at the old target without new peak hints left 4 chunks below target, 13 at target and 30 above. The weighted request rose 1.6%. The 56:15 example still averaged 5.792 with 14.402 Mbps peak room. This is an arithmetic simulation. Test the output before claiming the shot is fixed. Prefer splitting on sustained changes in difficulty, with a cost per encoder restart and a common grid across renditions.

### Hardware and output choices

- **Keep VideoToolbox.** The [encoder](../backend/app/encode/ffmpeg.py#L77) rejects software mode and requests `-allow_sw 0` for H.264 and HEVC. [Video input](../backend/app/media/videotoolbox.py#L1) requires VideoToolbox frames and explicit download for filters. I found no deliberate software video codec retry in the active production path. CPU work remains for filters, VMAF, audio and packaging. These flags alone cannot certify every OS decode session or a remote browser's hardware use.
- **Keep both codecs.** A standard UHD source produces HEVC at 720p, 1080p, 1440p and 2160p, plus AVC SDR at 720p, 1080p and 2160p. [Planning rules](../backend/app/encode/planner.py#L197) preserve the source aspect ratio and tone-map HDR for AVC. [Verified planning](../backend/app/encode/planner.py#L308) uses supported Dolby Vision profile 8 base layers and rejects unsupported cases. Full Dolby Vision preservation is outside this path. HEVC availability still varies by device and OS. [Mozilla playback support](https://support.mozilla.org/en-US/kb/audio-and-video-firefox) [Apple HLS video requirements](https://developer.apple.com/streaming/hls-authoring-specification-for-apple-devices.html)
- **Improve ladder selection.** The resolutions are fixed templates with content-dependent rates. On constrained links, the floor of 720p and AVC jump from 1080p to 2160p deserve testing. Compare adjacent resolutions at a common display size and equal budget. Keep a rung when it buys visible quality or prevents stalls. Add a lower rescue rung or AVC 1440p if trace results justify the cost. Preserve both 4K choices on capable clients.

## Publication and recovery

| Risk | Evidence | Corrective action |
|---|---|---|
| **False browser success, reproduced** | [The runner](../backend/app/qc/browser_runner.py#L52) requests a local master and sets first-frame and audio success from HTTP 200. With a master referencing a missing playlist and zero media files, it returned true for manifest, first frame, audio, subtitles and overall pass. It never played video. | Exercise the actual player and authenticated media path. Observe presented frames, advancing playback, decoded audio or a verified audio signal and requested subtitle cues. Record unsupported tests as unverified. Separate manifest validation still exists and may reject this deliberately broken package. |
| **Wrong family and stale evidence** | [The production handler](../backend/app/worker/dv_handlers.py#L486) defaults SDR to `h264-sdr` and can reuse any passing row for a version. This HEVC-only release has a passing Chromium H.264 row. [Publication](../backend/app/worker/handlers.py#L2209) accepts a passing qualification. | Associate evidence with the actual master, variant, content fingerprint, player build and engine. Exercise each offered family. Never count one browser as device certification. |
| **Loss of recovery material** | [After publishing](../backend/app/worker/handlers.py#L2269), the worker attempts to chmod and unlink staged source/upload files **before** checking for active sibling jobs. The later guard protects the remaining directory. The two recorded source paths are gone. This does not establish whether another copy exists. | Check all references before deletion, keep a recoverable original through real QC and rollback, and avoid world-writable permissions. On an 8 GB Air, use a separately managed source archive or a retention budget. |
| **Old encode accepted after a fix** | [Resume](../backend/app/worker/vmaf_handlers.py#L728) checks duration within 2.5 seconds, dimensions and transfer. A prior encode with the bad GOP pattern can satisfy those conditions. The search cache has a more specific key, which does not protect the finished file. | Fingerprint source, codec, bit depth, filters, rate map, keyframe policy, model and tool versions. Invalidate dependent stages. Verify sync cadence and exact stream identity before reuse. |
| **Packaging metadata can still drift** | [New masters](../backend/app/worker/dv_handlers.py#L220) use measured codec information and add selectable audio. [Codec extraction](../backend/app/package/hls.py#L30) still templates HEVC tier and constraints and falls back to a guess. [Peak ordering](../backend/app/worker/dv_handlers.py#L291) can increase declared rates to force a ladder. [Manifest QC](../backend/app/qc/manifests.py#L225) checks structure and families without proving all declarations against the media. | Read the full decoder configuration, retain raw measurements and handle overlapping rungs explicitly. Verify every family and combined master against the bytes. Apple's VOD tolerance is 10% for declared average and peak. The old 4K average misses it once 5.1 is included. [Apple HLS §§1.26–1.30](https://developer.apple.com/streaming/hls-authoring-specification-for-apple-devices.html) |

## Playback and delivery

### How the buffer “battery” works

The battery is **contiguous playable time ahead of the playhead**. [The controller](../frontend/core/playback/HlsAdapter.ts#L226) correctly ignores buffered islands beyond a gap. On nominal six-second segments the application asks for the following moves, subject to startup, seek, end-of-video and automatic-mode guards.

| Forward buffer | Application request |
|---|---|
| Below 3 seconds | Drop up to two levels |
| 3 to under 6 seconds | Drop one level |
| 6 to under 21 seconds | Hold |
| At least 21 seconds | Consider one level up |

[The hls.js integration](../frontend/core/playback/HlsAdapter.ts#L427) gates promotions on recent dropped frames, a two-second dwell and bandwidth adjusted for playback speed. The estimated rate must exceed the larger of 80% of the next peak or 115% of its average. It avoids undoing a deeper pending downshift. On the old 4K master the bandwidth threshold is about **5.96 Mbps**, versus **6.27 Mbps** including the largest audio option. These are thresholds for this one decision, not minimum internet speeds.

**What still needs work**

- **Two controllers.** The application requests a next load level while hls.js retains its own bandwidth and starvation logic. An application “hold” does not lock the next fragment. The [dynamic headroom helper](../frontend/core/playback/HlsAdapter.ts#L295) ignores jitter and its value appears in diagnostics. The promotion branch uses the fixed test above. Log the requested, fetched and displayed levels with a reason. Use hls.js as the base policy and make buffer risk a clear constraint. Check actual segment choices under bandwidth swings before tuning thresholds.
- **Native HLS.** [The native adapter](../frontend/core/playback/HlsAdapter.ts#L868) only applies its optional peak preference when the browser exposes it. [The snapshot](../frontend/core/playback/HlsAdapter.ts#L1017) can report a manually selected variant even when the preference did nothing. Label requested and observed resolution separately. Where control is unavailable, show Auto or indicate that a request is advisory.
- **Race reproduced.** In [PlaybackManager](../frontend/core/playback/PlaybackManager.ts#L23), detaching before attachment finishes can leave it active. Resolving two requests in reverse order on the same element cleared the newer `src` in an isolated test. Cancel pending work on detach and let only the current owner reset the element. Test fast title changes, manual codec switches, unmount and ticket renewal.
- **Capability limits.** [The probe](../frontend/core/playback/CapabilityProbe.ts#L87) checks representative 4K streams at 24 Mbps and 30 fps. [Family selection](../frontend/core/playback/MediaFamilySelector.ts#L77) can prefer 4K AVC when HEVC was only proven at HD. [Startup](../frontend/core/playback/HlsAdapter.ts#L154) can exclude an unqualified 4K rung initially. These checks cannot qualify arbitrary 60 fps, high-rate or HDR streams. Query the real profile, dimensions, transfer, frame rate and measured rate. Treat smoothness and power efficiency as hints, then watch presented and dropped frames. [Media Capabilities API](https://developer.mozilla.org/en-US/docs/Web/API/MediaCapabilities/decodingInfo)
- **Missing evidence.** The saved history contains 693 events from six sessions, including 686 seeking, six play and one pause, with empty payloads. It cannot identify stalls, bitrate changes or device decodes. [PlayerShell](../frontend/components/player/PlayerShell.tsx#L387) sends event and position. Aggregate seek events, record startup delay, stall time, buffer, transfer rate, selected family, displayed dimensions and dropped frames at transitions. Exclude tickets and personal identifiers.

### Network path

The normal [Next.js rewrite](../frontend/next.config.ts#L32) forwards media to [FastAPI](../backend/app/api/media.py#L125). The code checks playback access, serves files with range support, avoids storing masters and uses short private caching for segments. These are sensible defaults. I did not load-test the network or establish that the tunnel, disk or server caused the reported quality drop.

1. **Version consistency.** The [published-directory lookup](../backend/app/api/media.py#L78) can keep the old directory for 60 seconds while it still exists. A stable asset URL can switch versions mid-session. This is a race risk during republishing. Pin segment and init URLs to a version, retain old media for active sessions, invalidate the master mapping on publish and test rollback through the real proxy.
2. **Startup overhead.** The [title probe](../frontend/lib/network-probe.ts#L110) deduplicates its own in-flight work. [Attachment](../frontend/core/playback/HlsAdapter.ts#L1295) can fetch a master for selection, probe up to 512 KiB on an uncached remote start, then have the player fetch the master again. Measure duplicate requests, time to first byte, aborted bytes and time to first frame before sharing one cancellable result between these paths.
3. **Separate causes.** Compare the same timestamp at locked 4K locally, locked 4K through the production route, and Auto. If both locked runs show damage with healthy decoding, inspect source and encode. If only Auto looks soft, inspect the displayed level. If locked remote playback stalls, inspect transfer and buffer traces. Include stereo and 5.1, 206 ranges, seek retries, authentication renewal and a real external connection.

## M2 performance

The old job accumulated **3h 29m 58s** of stage time for a **1h 52m 36s** film. The machine's current working tree has changed since then.

| Old stage | Time | Share |
|---|---:|---:|
| Video | 2h 47m 59s | 80.0% |
| Scene detection and complexity | 17m 55s | 8.5% |
| Quality search | 9m 57s | 4.7% |
| Trick play | 6m 24s | 3.1% |
| All other stages | 7m 43s | 3.7% |

**Optimize video first.** The old job's three completion intervals were roughly 55 minutes for 1080p, 60 for 1440p and 53 for native 4K. Downscaling and repeated reads deserve measurement. The new default produces 26.27 million output pixels per source frame versus 14.05 million on the old job, about **1.87× the output pixels**. That is a workload comparison. It does not predict elapsed time or speedup.

1. Keep [one video encode slot](../backend/app/worker/vmaf_handlers.py#L656) as the baseline on this fanless machine. Benchmark fixed clips through both codecs, including a late restart, with and without a concurrent viewer. Measure sustained fps, elapsed time, resident memory, swap growth, thermal pressure and playback stalls. Warm the machine before comparing runs.
2. With the historical 47 chunks, seven rungs could start **329 chunk encodes** before quality samples. Compare fewer restarts and shared decoding for related renditions against the serial baseline. Retain full-quality scaling unless measured visual quality and throughput both justify a switch. Do not enable software video fallback to finish a job.
3. Test reusing analysis frames for scene detection and complexity, and reducing repeated sample probing. The [segment builder](../backend/app/encode/ffmpeg.py#L211) removes large probe limits that the [sample path](../backend/app/encode/encoder.py#L462) can retain. A configured probe limit does not equal bytes actually read. Measure reads and startup latency.
4. [VMAF](../backend/app/encode/vmaf.py#L63) defaults to all logical CPUs on this machine. Compare two, four and eight scoring threads under playback. Keep the fastest setting that preserves responsiveness and score consistency. Even eliminating all historical quality-search cost would save under 5% of the old job.

## Release checks

The following are proposed acceptance checks. Device and sustained-load results are still open.

| Test | Pass condition |
|---|---|
| Broken fixtures | Missing playlist, corrupt init, absent required audio and expired authorization cannot produce a successful playback record. Use the published Main 10 mismatch as a regression case. Both master validators must reject the incorrect profile and pass the corrected declarations. |
| Fresh and resumed encodes | Both codecs require hardware. Unsupported input fails clearly. A policy change forces the relevant re-encode. Compare frame counts, timestamp continuity, random access, sync runs and A/V alignment at every join. |
| Reference quality | Inspect motion, texture, fades, gradients and independent holdouts in the final package. Record model, achieved score, weakest second and timestamp. Distinguish target met, measured cap miss and invalid measurement. |
| Real clients | Test Safari on macOS and iPhone, Chrome and Firefox on desktop, and Chrome on Android. Include HEVC-capable and AVC-only configurations. Verify actual presented resolution and cadence, audio, subtitles, seeks and recovery. Record the highest smooth rendition on each device. |
| Adaptive playback | Replay steady fast, slow, sudden-drop, bursty and recovering connections. Include 1× and 2×, seeking and manual selection. Compare time to first frame, stalls, time at highest sustainable quality and switches per minute against stock hls.js. Check native HLS separately. |
| Publication | Run two versions concurrently. Old viewers finish their version, new viewers see the new master, rollback works and staging cleanup leaves all referenced sources intact. |
| Performance | Compare the same full ladder, source, quality policy and client workload. Report median and slow runs, thermal and memory measurements, and dropped frames. |

### Evidence and limits

- **This audit** used read-only SQLite queries, saved job checkpoints and logs, file sizes, playlists, ffprobe on initialization headers and sample flags from the three fragment sets. The [timeline](film-segment-timeline.html) uses the 24,000/1,001 frame clock. For a restart at time *t*, the old expression predicts `floor(t / (6 − 1001/24000)) + 1` consecutive forced samples. All 46 counts matched. This is a header-based diagnosis. There was no movie decode, re-encode or full visual comparison.
- **Negative controls** used the actual Chromium qualification runner on an isolated temporary master referencing `missing.m3u8`, and the actual transpiled playback manager with delayed mock adapters resolving in reverse order. The latter proves the lifecycle bug under controlled ordering, without establishing how often it occurs in production.
- **Fresh targeted tests** passed 16 backend cases covering motion, bandwidth, search and late keyframe offsets, plus 75 playback cases across nine files with one worker. The existing [backend pipeline fixture](../backend/tests/test_real_pipeline_e2e.py#L53) is 854×480. The [browser fixture](../frontend/tests/e2e/playback-qualification.spec.ts#L10) is AVC at 480p/720p. Neither constitutes 4K fleet validation. Earlier synthetic quality tests are historical context only.
- **Deployment scope** is the local working tree, including uncommitted changes. At audit time the imported [VideoToolbox helper](../backend/app/media/videotoolbox.py) and two new test files were untracked. Include them in the release and verify a clean checkout. No production code, movie, library records or server settings were changed by this audit.
