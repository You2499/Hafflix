/**
 * Player ABR build version — bump on ANY adaptive-bitrate logic change.
 * Surfaced in Stats-for-Nerds (local + admin pull) so a screenshot always
 * proves which battery is running. History:
 * - 3.0.0: pure-buffer 3.5-seg battery, guarded flush (memory + 20s floor),
 *   single-door LEVEL_SWITCHING guard, seek grace, single-bell 401.
 * - 3.0.1: hands-off holds — hold/dwell/seek paths write nothing, so pending
 *   upgrade pins survive until hls.js loads; door allows aligned climbs
 *   untouched (fixes the pin-wipe stall that froze climbs at fat buffers).
 */
export const PLAYER_ABR_VERSION = "3.0.1";
