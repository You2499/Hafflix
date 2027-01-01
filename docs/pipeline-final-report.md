# Movie pipeline and playback · Before and after

**The Social Reckoning · M2 MacBook Air, 8 GB · 29 December 2026 – 1 January 2027**

[Interactive charts and ETA replay](pipeline-review.html) · [Full release record](the-social-reckoning-reprocessing.md) · [Expanded measurements](expanded-qc.json) · [Chrome comparison](playback-comparison.json)

**The published movie improved at every matched 4K sample.** All six streams have the original frame count. The follow-up audit found a release rule that could hide a failed scene, an overly conservative quality selector, unreliable ETAs and broken thumbnail references. Those have been corrected. The current film passed the expanded checks without another encode.

Three periods matter here. **v001** is the retired three-stream release, compared using its saved logs and measurements. **v002** is the complete six-stream rebuild installed on 31 December. **Follow-up** covers changes tested since then, including new packaging, playback, QC, time estimates, catalog repairs and preview sizing. The follow-up retained v002's video and audio. A future full run will be the first to combine every change.

## Results at a glance

| Measure | Before | After | Evidence |
|---|---:|---:|---|
| Video choices | 3 HEVC | 4 HEVC + 2 AVC | Published files |
| Guarded 4K score, mean | 92.73 | **95.34** | Six matched excerpts, +2.62 using unrounded values |
| Lowest matched 4K score | 89.98 | **94.64** | All six improved |
| 4K segments made entirely of keyframes | 138 | **0** | Full playlists |
| Longest consecutive keyframe run | 1,065 | **2** | Full 4K track |
| 4K video rate, mean / p95 / peak | 2.997 / 5.923 / 7.445 | **5.614 / 13.739 / 30.862 Mbps** | Media fragments, video only |
| Distinct independent QC moments | 3 | **14** | 10 original checks compared with 14 new checks plus 6 repeats |
| Chrome, 5 seconds after a 49:56 seek | 720p | **2160p** | Same player, standard master vs segment sizes, one controlled comparison |
| Median ETA error in VIDEO | 47m 08s | **5m 02s** | Replay of the same 642 observations |
| Orphaned thumbnail rows | 1,780 | **0** | Live SQLite catalog |
| Successful stage time | 3h 29m 58s | **4h 19m 22s** | Twice the video choices, 23.5% more stage time |
| Final release | 5.36 GiB | **10.41 GiB** | Six video tracks, two audio tracks and supporting assets |
| Temporary media peak | 20.80 GiB | **14.83 GiB** | Projected from the complete inventory, verified separately on a clip |

## 1. What caused the picture loss

The original is a 5.03 GiB, 3840 × 2160, 10-bit HEVC SDR MKV at 24000/1001 fps. It runs 1h 52m 36.427s including its audio tail. The original averages 6.395 Mbps including audio and is already compressed. A new encode cannot restore texture missing from that input.

**Motion and keyframes.** The encoder restarted its six-second schedule at a chunk boundary but included elapsed boundaries from earlier in the movie. That could force hundreds of expensive keyframes together. The new command preserves only the phase within the six-second interval. Long runs exceeding 20 frames fell from 46 to zero. At 1:45:49, a controlled 72-frame comparison using the same 5.692 Mbps request went from 72 to 2 keyframes. The guarded score rose from 89.38 to 94.31 while actual bitrate fell from 5.261 to 4.562 Mbps.

**Measurement and timing.** Different MKV and MP4 timestamp rounding could compare adjacent frames. Correcting that alignment changed the score of the same test encode from 60.92 to 96.45. The earlier 45.67 came from a synthetic stress test. The previous movie's 4K search actually achieved 92.24 against 92. The new search achieved 94.33 against 94.

**The rejected rebuild.** All six tracks agreed with each other but had 161,991 frames against 161,989 in the source. Two chunk boundaries had duplicated a frame. At 1:45:43.837 the 4K and AVC 1080p scores fell to 32.97 and 41.07. The encoder now budgets each constant-rate chunk in frames and checks against the source. The rebuilt tracks scored 95.96 and 96.70 at that point. All 228 chunk starts were sync frames and all 18 join comparisons aligned at zero offset. Variable-rate, nonzero-start and edited timelines now get presentation-time checks with a rounding allowance where appropriate.

**Bit allocation.** The old 5.692 Mbps was a requested average. The new 4K request was 28 Mbps, with an initial search ceiling of 37.168 Mbps and a difficult-chunk allowance up to 59.682 Mbps for this title. The limits depend on dimensions, frame rate, codec and complexity. Actual output varied from a 4.531 Mbps median segment to a 30.862 Mbps peak. The master advertises about 6.00 Mbps average and 31.25 Mbps peak including the busiest selectable audio.

Scene analysis identified 320 scenes and grouped them into 38 chunks per rendition, previously 324 and 47. The search tests up to seven four-second windows, prioritizes motion and detail, and revisits the hardest failures first. Quiet portions can use fewer bits. The allocator protects sampled and difficult scenes and retains burst headroom. Risky UHD chunks can be retried individually. One deliberate under-allocation scored 90.88 at a 3 Mbps request and 96.19 at 13.38 Mbps, avoiding an immediate jump to 59.68 Mbps. That experiment compared requested rates.

[Original defect timeline](film-segment-timeline.html) · [Controlled hardware experiments](film-pipeline-verification.md) · [All six paired scores and original release data](the-social-reckoning-reprocessing.md#direct-comparison-with-the-original)

## 2. What passed quality control

The 4K score takes the lowest of the standard and UHD VMAF means and their weakest rolling one-second results plus two points. Lower resolutions use the applicable standard model. Six matched three-second excerpts cover 432 frames per version. The biggest gain was **+6.28** near 1:45:50. The new independent checks rotate across motion, texture, dark shots and joins. They measure the delivered fragments against the original.

| Codec and resolution | Requested Mbps | Actual mean | p95 | Peak | Target | Search | Lowest new independent | Hardest search shot rechecked |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| HEVC 720p | 2.314 | 0.643 | 1.552 | 2.478 | 92 | 92.43 | 94.33 | 92.98 |
| HEVC 1080p | 4.895 | 1.170 | 2.758 | 5.272 | 92 | 92.90 | 94.25 | 93.23 |
| HEVC 1440p | 8.509 | 1.806 | 4.249 | 9.404 | 92 | 93.05 | 94.88 | 93.47 |
| **HEVC 2160p** | **28.000** | **5.614** | **13.739** | **30.862** | **94** | **94.33** | **95.96** | **95.19** |
| AVC 720p | 2.200 | 1.014 | 2.152 | 2.515 | 92 | 92.37 | 94.82 | 93.50 |
| AVC 1080p | 7.269 | 2.323 | 5.826 | 8.324 | 94 | 94.09 | 94.95 | 94.56 |

**20/20 passed.** Fourteen distinct three-second holdouts and six four-second repeats of the same moment at 38:56.709 cover 46 seconds of unique timeline. The earlier ten independent release checks passed too, but used just three distinct moments. The two sets measure different scenes. Sampling cannot guarantee every shot clears the target or that every viewer will find the picture free of grain.

**The release rule changed.** An earlier bitrate limit or chunk miss could mask an unrelated failure. Search, chunk, repeated-window and independent results now remain separate. A genuine exhausted search can carry a review flag if that shot holds its score and the independent measurements pass. An independent failure, a regression below both the search result and target, or missing or invalid required evidence blocks publication. The publisher recomputes the verdict. All production entry points use measured VMAF. The obsolete synthetic scoring path was removed. This full release needed no cap exception.

[Quality decisions](../backend/app/qc/decisions.py) · [Packaged frame checks](../backend/app/qc/packaged_video.py) · [Expanded QC by timestamp](expanded-qc.json)

## 3. Playback, the buffer battery and network delivery

**The ladder stays at six.** HEVC supplies 720p, 1080p, 1440p and 2160p. H.264 supplies 720p and 1080p. The 4K H.264 option was removed from the plan. A client without usable HEVC therefore tops out at 1080p. Small displays have no resolution cap in Auto. Actual codec support, smooth decoding, transfer speed and playable buffer determine eligibility. Manual selections remain available. Native HLS on Apple devices retains final control of rendition selection.

The player uses contiguous playable time as its battery. At normal speed with roughly six-second fragments, under six seconds can trigger a drop, under three can trigger a larger drop, and about 21 seconds enables a normal promotion. Two fast transfers and a growing buffer can promote earlier. A seek or network change invalidates stale assumptions. Recent stalls, high jitter, a struggling decoder and higher playback speeds reduce the safe headroom.

**Player 3.4.0** can request the actual upcoming video sizes plus a reserve for peak audio. It checks up to ten download deadlines against the buffer, playback speed, latency and jitter. After a seek it accounts for the short tail of the first fragment. Standard HLS rates remain available when the metadata is missing or invalid. For this movie the standard startup threshold was about 25 Mbps, even when the opening was quiet. The optional forecast adds approximately 58 KB for HEVC and 29 KB for AVC before compression. The server caches it.

| Chrome on the M2, 360 × 620 viewport | 2 s | 7 s | Just after seeking to 49:56 | 5 s later |
|---|---:|---:|---:|---:|
| Standard playlist | 1440p | 1440p | 1440p | 720p |
| With upcoming segment sizes | **2160p** | **2160p** | **2160p** | **2160p** |

Both runs used the published movie, the same player, a seeded 20 Mbps estimate, a shared 20 Mbps limit and 40 ms delay per request. Measured rates were about 15–16 Mbps. Both used VideoToolbox. Waiting events occurred only at startup and the requested seek. The table records displayed resolution. In the standard run the player was already requesting higher quality at the last checkpoint. This short comparison isolates the value of the forecast. It cannot establish full-film stall rates, cold-start behavior or external tunnel throughput. Personal quality checks were excluded from audience analytics.

**Delivery and release checks.** The player reuses playlist requests, scopes bandwidth estimates to the connection and binds manifests, fragments, subtitles and thumbnails to one version. The server checks authorization on cache hits, supports ranges, HEAD and ETag revalidation, and corrects old bandwidth and codec declarations when serving compatible older masters. The browser gate checks actual top dimensions in each family, advancing frames for two seconds or 60% of a short clip, hardware decode, audio startup and subtitle access. Chrome on this Mac reached 3840 × 2160 HEVC and 1920 × 1080 AVC. Browser APIs cannot universally enforce hardware playback on other people's devices.

[Measured comparison](playback-comparison.json) · [Player decisions](../frontend/core/playback/HlsAdapter.ts) · [Download forecast](../frontend/core/playback/segmentBudget.ts)

## 4. Processing speed and progress

| Stage or interval | Previous release | Six-stream release |
|---|---:|---:|
| Scene detection | 563.3 s | 467.5 s |
| Complexity analysis | 511.6 s | 472.0 s |
| Thumbnails | 99.9 s | 453.4 s |
| Subtitles | 196.2 s | 211.5 s |
| Quality search | 596.7 s | 622.9 s |
| Video encoding | 10,079.1 s | 12,920.5 s |
| Audio delivery | 95.0 s | 136.2 s |
| Packaging | 10.9 s | 38.5 s |
| Trick-play index | 384.4 s | 84.4 s |
| Packaged QC | 6.0 s | 52.3 s |
| Publish | 42.0 s | 80.7 s |
| Successful stages, all 22 | 3:29:58 | 4:19:22 |
| Full-length video tracks per stage hour | 0.86 | 1.39 |

The earlier release was removed to free space as requested during the rebuild. It was unavailable until v002 was installed. The rejected pass used 3:15:55 of active worker time. The corrected pass used 4:19:19 including the packaging retry. The stage total includes the reused integrity receipt. Both attempts together took **7:35:13 of active worker time** and **15:06:34 from creation to installation** including diagnosis and the review hold. Totals differ slightly due to rounding. The workloads changed, so the higher track throughput cannot establish a same-workload speedup.

**M2 scheduling.** Two HD encoders can run together. 1440p and UHD run exclusively. Paired HD encoding cut mean elapsed time by 21% in a short hardware test. A 36-frame UHD benchmark measured 4.75, 3.46 and 4.14 seconds with four, six and eight VMAF threads at the same score. Six is the normal M2 limit. Elevated macOS memory pressure reduces UHD metric concurrency. The expanded QC run used one metric thread after a higher-concurrency run created memory pressure. No custom thermal throttle was added. Peak observed process-tree CPU was 691.5% during video processing, which does not measure media-engine saturation.

VideoToolbox is required for pipeline video decode and encode. Missing hardware support causes a visible failure. Filtering, audio, subtitles, scoring, hashing and packaging still use CPU resources. In the scaling experiment Lanczos retained better agreement with the chosen delivery reference at the same measured elapsed time. Hardware scaling remains useful for analysis and previews.

### Admin, terminal dashboard and ETA

Fast HD work used to distort estimates for the slow UHD pass. The estimator now separates codec, resolution and concurrency, learns from completed uninterrupted jobs and uses elapsed wall time. It accounts for cached chunks, paired work, exclusive work, verification and joining. Admin and TUI show the current step, warm-up and a heuristic range. Publish reports substeps and cleanup owns the final completion transition.

| Matched VIDEO-stage metric | Logged ETA | New replay |
|---|---:|---:|
| Median absolute error | 47m 08s | **5m 02s**, down 89.3% |
| 90th-percentile absolute error | 2h 06m 15s | **23m 24s**, down 81.5% |
| Prediction at 49.94% | 28m 15s | **2h 05m 18s** |
| Error at that point, with 1h 59m 48s actually left | 1h 31m 33s | **5m 30s** |

The replay uses 642 matched video-stage snapshots from this title. It starts without learned speeds from the completed job. The original all-stage median of 51m 04s uses a different set of 771 readings. The new estimator still needs an independent title, especially for resets, space waits and retries.

[All stage times and rejected attempt](the-social-reckoning-reprocessing.md#stage-durations-in-seconds) · [Interactive replay](pipeline-review.html#time) · [Replay script](../backend/scripts/replay_video_eta.py)

## 5. Audio, subtitles, timeline and previews

- The original AAC 5.1 track remains at approximately 386 kbps. Stereo rose from 149 to 250 kbps. Both are 48 kHz. Track mapping follows source order to distinguish languages with the same layout. All 41 subtitle tracks and 82,015 cues validated.
- Six video and two audio streams each have 1,125 media fragments. The package grew from 5,625 to 9,000 fragments. Maximum measured intermediate spread was 21 ms and tail spread was 14 ms. Alignment protects video and can adjust the audio tail.
- Seek previews grew from 1,223 to 1,306 cues and from 25 to 27 sheets. Both releases have 676 trick-play segments. Frame selection considers sharpness, brightness and motion. A failed seek can use a nearby frame. An unreadable sheet triggers recovery.
- The current 480 × 270 cells had persistent bars of 35 pixels above and 34 below. The player now renders the 480 × 201 visible area at its own aspect ratio. The index and five-column sheet coordinates were repaired without changing cue times or re-encoding imagery. Four viewport checks included a narrow phone and the last partial sheet. New titles use source-shaped previews and check for visible detail before trimming borders.

## 6. Storage, recovery and cleanup

The installed release uses about 9.89 GiB of video, 0.50 GiB of audio and 25 MiB of other assets. The original adds 5.03 GiB. A recovery clone is retained. The initial short-sample projection of 7.49 GiB per copy missed the actual 10.38 GiB of package inputs. The full run paused during packaging and resumed after 8.09 GiB of obsolete build caches were cleared.

**New jobs package one track at a time, largest first.** The worker verifies the playlist, fragment grid and ordered compressed bytes, commits the path, then removes that intermediate. A 28.028-second isolated run completed all 22 stages with all six streams and both audio tracks. Track-file peak dropped from 105.61 to 72.21 MiB. The full-title projection saves **5.97 GiB during processing**. The 10.41 GiB final movie stays the same size.

The new disk check includes the remaining ladder, audio, concurrent HD joins, the largest extra copy, existing chunks and reserve. It prefers a matching completed title, then search samples, then planned rates. An identical job projects **15.75 GiB additional space** against **8.1–9.1 GiB free** during the final checks. Free space varies. Another full run would need roughly 6.7–7.7 GiB more at those readings, with additional margin advisable.

A previous 235.44-second quiet-scene experiment reduced the request but changed decoded frames. The candidate was discarded and saved zero bytes. Extra compression trials are off by default. No further bitrate reduction or codec removal was applied.

**Recovery and operations**

- Valid work can resume by chunk or track. Receipts bind it to source, recipe, timing, file identity and verification evidence. Media change detection now includes change time. Packaging checks media bytes. Reuse checks on large fragments use metadata to avoid repeatedly reading the entire movie.
- Transient failures get bounded retries with cooldowns. Publication checks current evidence and uses a recoverable catalog switch. Missing originals, unsupported codecs or hardware, persistent space shortages and real QC failures still require intervention.
- The start, stop, restart, status, doctor, dashboard and rebuild commands use the managed studio supervisor. It checks port ownership, tracks readiness, restarts failed children with backoff and keeps a runnable rollback build. Builds remove inactive compiler caches. The latest production bundle passed readiness and all five managed services reported ready.
- The catalog was backed up and the repair tested on a copy. Exactly 1,780 unlinked thumbnail entries were removed. All 1,306 active cues and 1,223 linked historical cues remain. SQLite integrity passed with no foreign-key violations. Connections enforce foreign keys.
- Final cleanup removed about 95 MiB of temporary harnesses, duplicate staging data, obsolete one-off scripts and generated test caches. The temporary job database was retired after comparing 9,611 entries with the live log and confirming the compressed archive count. The original, published media, recovery files, protected database backup, comparison evidence and service builds were retained.

[Packaging measurements](packaging-verification.md) · [Storage calculator](movie-storage-planner.html) · [Studio controls](../scripts/studio.py) · [Comparison archive](../backend/cinema/reprocess-62f846a0-v002/comparison.json)

## 7. Verification and remaining limits

The final run passed **410 backend tests**, **172 frontend tests**, terminal smoke tests and TypeScript checks. Lint checks passed for the reviewed player files and Python unused-name and undefined-name checks passed on changed Python sources. The production rebuild, interactive report at 360 and 1280 pixels, and live database checks passed. Six backend warnings remain from dependency and date-adapter deprecations. Test browsers, temporary servers, measurements and encoders were closed. The managed application was left running.

| Remaining issue | What would establish an improvement |
|---|---|
| Space is the immediate constraint | Recheck free space before a new large job. The forecast can still miss unusual content or concurrent disk use. |
| Unknown device and network coverage | Exercise physical Safari, Firefox, iPhone and Android clients, the external tunnel, changing connections, repeated seeks and extended playback. No universal 4K guarantee is possible with HEVC-only UHD. |
| Long-run performance | Measure the new estimator and packaging on a different full-length title. Video used about 83% of successful stage time. Thumbnail generation rose from 100 to 453 seconds. Profiling nearby seek reuse is the next practical speed investigation. |
| HDR and unusual inputs | The measured title is SDR. Supported Dolby Vision profiles 8.1 and 8.4 use their compatible base layers. Dynamic metadata is lost and unsupported profiles such as profile 5 are rejected. More VFR and edited-container fixtures would broaden coverage. |
| Quality outside sampled windows | The movie passed frame and segment inspections throughout. Only selected windows were perceptually scored. Source grain, fades and changing aspect ratios warrant direct visual checks if a specific scene still looks poor. |

[Initial audit](film-pipeline-audit.md) · [Historical follow-up findings](pipeline-review-notes.md) · [Local player](http://localhost:3000/watch/62f846a096d14cef9d035f94a780e283) · [Processing dashboard](http://localhost:3000/admin?tab=processing&jobId=3185a07e667447ef8976580f3921eccc)
