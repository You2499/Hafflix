# Storage and video quality verification

> Historical snapshot. The [final report](pipeline-final-report.md) records subsequent fixes, current verification and remaining limits.

The M2 MacBook Air finished all 22 stages on an isolated 28.028-second 4K excerpt from *The Social Reckoning*. The existing full release and original source were left in place. The [storage planner](movie-storage-planner.html) uses the full release's recorded track sizes.

## Disk space

| Media files in staging | All tracks together | Largest first, one at a time | Reduction |
| --- | ---: | ---: | ---: |
| Excerpt, calculated from measured inputs and outputs | 105.61 MiB | 72.21 MiB | 33.40 MiB (31.6%) |
| Full movie, projected from the previous run's inventory | 20.80 GiB | 14.83 GiB | 5.97 GiB (28.7%) |

For the excerpt, the worker packaged eight tracks in descending input size. Before the next track started, the previous input was gone, its playlist was present and the temporary mux directory had been cleared. Packaging took 0.71 seconds and released 52.8 MiB of intermediates. Each track's ordered compressed media bytes matched the input before audio alignment.

The table counts file content. It excludes the original, any previous release, filesystem allocation overhead and other processes. An intermediate and its packaged output coexist during verification. The new peak includes all files still needed at that step. Final library size does not fall by the staging reduction.

The inactive dashboard build had 123 MiB of compiler cache removed. A second cleanup found no more eligible directories. The live build and rollback application files remained available.

## Picture and playback

The excerpt starts near 01:45:31 in the original. All six outputs contained 672 frames. Browser qualification reported VideoToolbox hardware decode at 3840 × 2160 for HEVC and 1920 × 1080 for H.264.

| Rendition | Target | Lowest search score | Packaged sample at 12.512 s |
| --- | ---: | ---: | ---: |
| HEVC 720p | 92 | 92.19 | 95.53 |
| HEVC 1080p | 92 | 92.56 | 95.28 |
| HEVC 1440p | 92 | 92.86 | 95.07 |
| HEVC 2160p | 94 | 94.61 | 96.18 |
| H.264 720p | 92 | 92.41 | 96.70 |
| H.264 1080p | 94 | 93.50 | 96.90 |

The search and packaged columns cover different windows. This short clip had no spare independent window. The H.264 1080p opening four seconds scored 93.501569 at the 11.05 Mbps search limit. Measuring the same 96 frames in the package reproduced 93.501569. The existing rate-limit policy retained a review flag. These measurements cannot establish a full-movie minimum.

An initial clip cut included 4.429 seconds of audio before the first picture. QC rejected it. The successful run used an excerpt trimmed to the first video keyframe with both streams starting at zero. The thresholds stayed unchanged.

## Scene trials and recovery

The short excerpt bypasses long-form allocation. In a separate 4K test on the original, the saved 320-scene analysis selected a 235.44-second stretch starting at 00:50:24.23. The normal encode averaged 4.79 Mbps. A 4.38 Mbps trial failed the frame comparison. The normal 141,073,944-byte file was retained byte for byte. This trial saved **zero bytes**. Packaging yielded 39 fragments and 5,645 frames, then resumed without invoking Shaka again.

The acceptance test used synthetic container padding on actual H.264 and HEVC media. The smaller versions passed when the timestamps and every decoded frame matched. A changed frame or timestamp, truncated output or increased size was rejected. Hardware failure stopped the attempt. Failure tests also covered cancellation, insufficient disk space, damaged fragments and an interrupted catalog commit.

The equality requirement compares a trial with the normal encode. The six delivery encodes still use lossy video compression. Apple VideoToolbox is required for video encoding and decoding. Audio, filtering, metrics, checksums and packaging also use CPU resources.
